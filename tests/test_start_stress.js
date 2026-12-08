// The start-up loop (tests/start_stress.js) run against a stand-in for Aether.exe (tests/fake_aether.js) that behaves in
// every way the loop has to tell apart. A start that stalls is rare and only this loop can see it, so what the loop
// counts must be right: a file that never comes is a stall, a program that ends or answers badly is a failure, and a
// good start is neither. The program is never the real one here, and nothing leaves this PC.
// Run with: node --test tests/test_start_stress.js
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const TOOL = path.join(__dirname, 'start_stress.js');
const FAKE = path.join(__dirname, 'fake_aether.js');
const POSIX = process.platform !== 'win32';

// A folder of its own for one run: the stand-in writes down what it saw there (FAKE_HOME), and the loop makes the data
// folders of its starts in a folder inside it (the temp folder it is given), so what a run leaves behind can be counted.
function room() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'aether-fake-home-'));
  const temp = path.join(home, 'tmp');
  fs.mkdirSync(temp);
  return { home, temp, remove: () => fs.rmSync(home, { recursive: true, force: true }) };
}

const envOf = (r, mode, more) => Object.assign({}, process.env,
  { FAKE_MODE: mode, FAKE_HOME: r.home, TMPDIR: r.temp, TEMP: r.temp, TMP: r.temp }, more);

// What the stand-in wrote down about each start it was given (its arguments, its data folder, its address settings, its
// pid), the most files it saw asked for at the same time, and the data folders that are still there.
function notes(r) {
  const read = (name) => (fs.existsSync(path.join(r.home, name)) ? fs.readFileSync(path.join(r.home, name), 'utf8') : '');
  return {
    asked: read('asked.log').split('\n').filter(Boolean).map((line) => JSON.parse(line)),
    most: parseInt(read('most') || '0', 10),
    left: fs.readdirSync(r.temp),
  };
}

// Runs the loop against the stand-in in the given mode. Gives back what the loop printed, its exit code and the notes.
function run(mode, extra, more) {
  const r = room();
  try {
    const args = [TOOL, '--exe', FAKE, '--wait', '0'].concat(extra || []);
    if (!args.includes('--limit')) args.push('--limit', '2000'); // long enough that a busy PC does not make a stall
    const done = spawnSync(process.execPath, args, { env: envOf(r, mode, more), encoding: 'utf8', timeout: 120000 });
    assert.ifError(done.error);
    return Object.assign({
      code: done.status, out: done.stdout, err: done.stderr, last: done.stdout.trim().split('\n').pop(),
    }, notes(r));
  } finally {
    r.remove();
  }
}

// Whether a program is still running. One that has ended but has not been collected by its parent yet (a zombie, which
// is what a program is when the tool that started it was stopped) is not running.
const alive = (pid) => {
  try {
    process.kill(pid, 0);
  } catch (err) {
    return err.code === 'EPERM';
  }
  try {
    const stat = fs.readFileSync('/proc/' + pid + '/stat', 'utf8');
    return stat[stat.lastIndexOf(')') + 2] !== 'Z';
  } catch (err) {
    return true;
  }
};

test('a start that goes well is neither a stall nor a failure, and leaves nothing behind', () => {
  const r = run('ok', ['--rounds', '3']);
  assert.equal(r.code, 0, r.out + r.err);
  assert.match(r.last, /^starts 3, stalled 0, failed 0; all files loaded in \d+ to \d+ ms \(median \d+ ms\)$/);
  assert.equal(r.asked.length, 3);
  assert.equal(new Set(r.asked.map((a) => a.data)).size, 3, 'every start has a data folder of its own');
  for (const a of r.asked) {
    assert.deepEqual(a.args, ['--serve', '--data', a.data]);
    assert.equal(alive(a.pid), false, 'the program of a start is stopped when it is over');
  }
  assert.deepEqual(r.left, [], 'the data folder of a start is removed when it is over');
});

test('nothing it starts can reach Claude, Ollama or GitHub, and the PC is taken to have 16 GB', () => {
  const r = run('ok', ['--rounds', '1']);
  assert.equal(r.asked.length, 1);
  assert.deepEqual(r.asked[0].env, {
    api: 'http://127.0.0.1:9', ollama: 'http://127.0.0.1:9', update: 'http://127.0.0.1:9', ram: '16',
  });
});

test('the times it prints are the shortest, the middle and the longest of the starts', () => {
  // four starts that answer in 240, 160, 80 and 10 ms a file: 4 rounds of 6 files each, so at least 960, 640, 320 and 40 ms
  const r = run('speeding-up', ['--rounds', '4']);
  assert.equal(r.code, 0, r.out + r.err);
  const m = /^starts 4, stalled 0, failed 0; all files loaded in (\d+) to (\d+) ms \(median (\d+) ms\)$/.exec(r.last);
  assert.ok(m, r.last);
  const [least, most, median] = [Number(m[1]), Number(m[2]), Number(m[3])];
  assert.ok(least >= 40 && least < 300, 'the shortest is the start that answered fastest: ' + least);
  assert.ok(most >= 960, 'the longest is the start that answered slowest: ' + most);
  assert.ok(median >= 640 && median < most, 'the middle is neither end: ' + median);
});

test('AETHER_EXE names the program when --exe is not given', () => {
  const r = room();
  try {
    const done = spawnSync(process.execPath, [TOOL, '--rounds', '1', '--wait', '0', '--limit', '2000'],
      { env: envOf(r, 'ok', { AETHER_EXE: FAKE }), encoding: 'utf8', timeout: 60000 });
    assert.ifError(done.error);
    assert.equal(done.status, 0, done.stdout + done.stderr);
    assert.equal(notes(r).asked.length, 1);
  } finally {
    r.remove();
  }
});

test('a file that never comes is a stall, and only the start it happened in is counted', () => {
  const r = run('stall-odd', ['--rounds', '4', '--limit', '1000']);
  assert.equal(r.code, 1);
  assert.match(r.last, /^starts 4, stalled 2, failed 0; all files loaded in /);
  assert.match(r.out, /^start 1: STALLED - \/static\/s07\.css: no answer after 1000 ms$/m);
  assert.match(r.out, /^start 3: STALLED - \/static\/s07\.css: no answer after 1000 ms$/m);
  assert.doesNotMatch(r.out, /^start [24]:/m);
  for (const a of r.asked) assert.equal(alive(a.pid), false, 'a stalled program is stopped too');
  assert.deepEqual(r.left, []);
});

test('a program that ends before it is ready is a failure', () => {
  const r = run('crash', ['--rounds', '2']);
  assert.equal(r.code, 1);
  assert.equal(r.last, 'starts 2, stalled 0, failed 2');
  assert.match(r.out, /^start 1: FAILED - the program ended with 3 before it was ready$/m);
  assert.match(r.out, /^start 2: FAILED - the program ended with 3 before it was ready$/m);
  assert.equal(r.asked.length, 2);
  assert.deepEqual(r.left, []);
});

test('a program that ends once it is ready, or while its files are being loaded, is a failure and not a stall', () => {
  const ready = run('end-ready', ['--rounds', '2']);
  assert.equal(ready.code, 1);
  assert.equal(ready.last, 'starts 2, stalled 0, failed 2');
  for (const n of [1, 2]) {
    assert.match(ready.out, new RegExp('^start ' + n + ': FAILED - the program ended with 4 while it was loading \\(the page: .+\\)$', 'm'));
  }
  assert.deepEqual(ready.left, []);
  const load = run('end-load', ['--rounds', '2']);
  assert.equal(load.code, 1);
  assert.equal(load.last, 'starts 2, stalled 0, failed 2');
  for (const n of [1, 2]) {
    assert.match(load.out, new RegExp('^start ' + n + ': FAILED - the program ended with 5 while it was loading \\(\\/static\\/s\\d\\d\\.(css|js): .+\\)$', 'm'));
  }
  assert.deepEqual(load.left, []);
});

test('a program that is never ready is a failure once --ready has run out, and is stopped', () => {
  const began = Date.now();
  const r = run('silent', ['--rounds', '1', '--ready', '1000']);
  assert.ok(Date.now() - began < 20000, 'it gave up after --ready, not after the 40 s it waits by default');
  assert.equal(r.code, 1);
  assert.match(r.out, /^start 1: FAILED - no run\.json after 1000 ms$/m);
  assert.equal(r.last, 'starts 1, stalled 0, failed 1');
  assert.equal(alive(r.asked[0].pid), false);
  assert.deepEqual(r.left, []);
});

test('a file answered with nothing in it, a file that is not there, a file cut off, a page that answers with an error and a page that is not Aether\'s are failures', () => {
  const cases = [
    ['empty', /^start 1: FAILED - \/static\/s07\.css answered 200 with 0 bytes$/m],
    ['missing', /^start 1: FAILED - \/static\/s07\.css answered 404 with 8 bytes$/m],
    ['cut', /^start 1: FAILED - \/static\/s07\.css: .+$/m],
    ['page-error', /^start 1: FAILED - the page answered 500$/m],
    ['small', /^start 1: FAILED - the page names only 3 files; is this the Aether page\?$/m],
  ];
  for (const [mode, line] of cases) {
    const r = run(mode, ['--rounds', '1']);
    assert.equal(r.code, 1, mode);
    assert.match(r.out, line, mode);
    assert.doesNotMatch(r.out, /STALLED|the program ended/, mode);
    assert.match(r.last, /^starts 1, stalled 0, failed 1$/, mode);
  }
});

test('the files are asked for exactly as many at a time as --parallel says', () => {
  for (const width of [1, 3, 4]) {
    const r = run('ok', ['--rounds', '1', '--parallel', String(width)], { FAKE_GATE: String(width) });
    assert.equal(r.code, 0, r.out + r.err);
    assert.equal(r.most, width, '--parallel ' + width);
  }
});

test('an option it does not know, a missing value and a value it cannot use are refused with a message and 2', () => {
  const cases = [
    [['--rounds', '0'], /^--rounds needs a whole number of at least 1, not "0"\.$/m],
    [['--rounds', 'many'], /^--rounds needs a whole number of at least 1, not "many"\.$/m],
    [['--rounds', '2.5'], /^--rounds needs a whole number of at least 1, not "2\.5"\.$/m],
    [['--rounds', '-3'], /^--rounds needs a whole number of at least 1, not "-3"\.$/m],
    [['--parallel', '0'], /^--parallel needs a whole number of at least 1, not "0"\.$/m],
    [['--limit', '100'], /^--limit needs a whole number of at least 500, not "100"\.$/m],
    [['--ready', '999'], /^--ready needs a whole number of at least 1000, not "999"\.$/m],
    [['--wait', 'abc'], /^--wait needs a whole number of at least 0, not "abc"\.$/m],
    [['--wait'], /^--wait needs a value\.$/m],
    [['--rounds', '2', '--exe'], /^--exe needs a value\.$/m],
    [['--round', '5'], /^I do not know the option --round\.$/m],
  ];
  for (const [args, message] of cases) {
    const done = spawnSync(process.execPath, [TOOL].concat(args), { encoding: 'utf8', timeout: 20000 });
    assert.ifError(done.error);
    assert.equal(done.status, 2, args.join(' '));
    assert.match(done.stderr, message, args.join(' '));
    assert.match(done.stderr, /^usage: node tests\/start_stress\.js \[--rounds 60\]/m, args.join(' '));
    assert.equal(done.stdout, '', 'nothing was started: ' + args.join(' '));
  }
});

test('with no program at the path it says so and ends with 2', () => {
  for (const exe of [path.join(os.tmpdir(), 'no-such-folder', 'Aether.exe'), __dirname]) {
    const done = spawnSync(process.execPath, [TOOL, '--exe', exe], { encoding: 'utf8', timeout: 20000 });
    assert.ifError(done.error);
    assert.equal(done.status, 2, exe);
    assert.match(done.stderr, /^Aether is not at .* \(give --exe or set AETHER_EXE\)$/m, exe);
  }
});

test('a program that cannot be started at all is said so, ends with 2 at the first start and leaves nothing behind', { skip: !POSIX }, () => {
  const r = room();
  try {
    const exe = path.join(r.home, 'Aether.exe');
    fs.writeFileSync(exe, 'not a program', { mode: 0o644 });
    const done = spawnSync(process.execPath, [TOOL, '--exe', exe, '--rounds', '3'],
      { env: envOf(r, 'ok'), encoding: 'utf8', timeout: 60000 });
    assert.ifError(done.error);
    assert.equal(done.status, 2, done.stdout + done.stderr);
    assert.match(done.stderr, /^Aether could not be started: spawn .*Aether\.exe EACCES$/m);
    assert.equal(done.stdout, '', 'it does not go on to count three failed starts');
    assert.deepEqual(notes(r).left, []);
  } finally {
    r.remove();
  }
});

test('a start that spawn itself refuses (as it does for a .cmd file on Windows) is said so, ends with 2 at the first start and leaves nothing behind', () => {
  const r = room();
  try {
    // spawn() throws at once for some starts, where for most it reports the problem a moment later: a preload makes it do so
    const preload = path.join(r.home, 'spawn-refuses.js');
    fs.writeFileSync(preload, "require('node:child_process').spawn = () => { throw Object.assign(new Error('spawn EINVAL'), { code: 'EINVAL' }); };\n");
    const done = spawnSync(process.execPath, ['--require', preload, TOOL, '--exe', FAKE, '--rounds', '3', '--wait', '0'],
      { env: envOf(r, 'ok'), encoding: 'utf8', timeout: 60000 });
    assert.ifError(done.error);
    assert.equal(done.status, 2, done.stdout + done.stderr);
    assert.match(done.stderr, /^Aether could not be started: spawn EINVAL$/m);
    assert.equal(done.stdout, '', 'it does not go on to count three failed starts');
    assert.deepEqual(notes(r).left, []);
  } finally {
    r.remove();
  }
});

test('a wrapper that does not hand over to the program is stopped together with it', { skip: !POSIX }, () => {
  const r = room();
  try {
    const wrapper = path.join(r.home, 'wrapper.sh');
    // no exec: the wrapper waits for the program, as a script that starts Aether.exe through Wine may
    fs.writeFileSync(wrapper, '#!/bin/sh\n"' + process.execPath + '" "' + FAKE + '" "$@"\ncode=$?\nexit $code\n', { mode: 0o755 });
    const done = spawnSync(process.execPath, [TOOL, '--exe', wrapper, '--wait', '0', '--limit', '2000', '--rounds', '2'],
      { env: envOf(r, 'ok'), encoding: 'utf8', timeout: 120000 });
    assert.ifError(done.error);
    assert.equal(done.status, 0, done.stdout + done.stderr);
    const { asked, left } = notes(r);
    assert.equal(asked.length, 2);
    for (const a of asked) assert.equal(alive(a.pid), false, 'the program the wrapper started is stopped too');
    assert.deepEqual(left, []);
  } finally {
    r.remove();
  }
});

test('a program that does not stop when it is asked to is killed', () => {
  const r = run('deaf', ['--rounds', '1']);
  assert.equal(r.code, 0, r.out + r.err);
  assert.equal(r.asked.length, 1);
  assert.equal(alive(r.asked[0].pid), false);
  assert.deepEqual(r.left, []);
});

test('a program its wrapper leaves running when the wrapper ends is killed too', { skip: !POSIX }, () => {
  const r = room();
  try {
    const wrapper = path.join(r.home, 'wrapper.sh');
    // the wrapper ends as soon as it is asked to, and the program (which does not stop when asked) stays
    fs.writeFileSync(wrapper, '#!/bin/sh\ntrap \'exit 0\' TERM\n"' + process.execPath + '" "' + FAKE + '" "$@" &\nwait $!\n', { mode: 0o755 });
    const done = spawnSync(process.execPath, [TOOL, '--exe', wrapper, '--wait', '0', '--limit', '2000', '--rounds', '1'],
      { env: envOf(r, 'deaf'), encoding: 'utf8', timeout: 120000 });
    assert.ifError(done.error);
    assert.equal(done.status, 0, done.stdout + done.stderr);
    const { asked, left } = notes(r);
    assert.equal(asked.length, 1);
    assert.equal(alive(asked[0].pid), false, 'the program the wrapper left behind is killed');
    assert.deepEqual(left, []);
  } finally {
    r.remove();
  }
});

for (const [signal, code] of [['SIGINT', 130], ['SIGTERM', 143], ['SIGHUP', 129], ['SIGQUIT', 131]]) {
  test('a ' + signal + ' stops the program that is running, removes its folder and ends with ' + code, { skip: !POSIX }, async () => {
    const r = room();
    try {
      const tool = spawn(process.execPath, [TOOL, '--exe', FAKE, '--rounds', '5', '--ready', '30000', '--limit', '2000'],
        { env: envOf(r, 'silent'), stdio: ['ignore', 'pipe', 'pipe'] });
      let printed = '';
      tool.stdout.on('data', (chunk) => { printed += chunk; });
      tool.stderr.on('data', (chunk) => { printed += chunk; });
      const ended = new Promise((resolve) => tool.on('exit', (exitCode) => resolve(exitCode)));
      // the stand-in writes down that it was started before it does anything else
      for (let k = 0; k < 200 && !fs.existsSync(path.join(r.home, 'asked.log')); k++) await new Promise((go) => setTimeout(go, 50));
      assert.ok(fs.existsSync(path.join(r.home, 'asked.log')), 'the first program was started');
      tool.kill(signal);
      assert.equal(await ended, code, printed);
      const { asked, left } = notes(r);
      assert.equal(asked.length, 1, 'no second start after the signal');
      assert.equal(alive(asked[0].pid), false, 'the program that was running is stopped');
      assert.deepEqual(left, [], 'its folder is removed');
    } finally {
      r.remove();
    }
  });
}
