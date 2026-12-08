// The start-up loop (tests/start_stress.js) run against a stand-in for Aether.exe (tests/fake_aether.js) that behaves in
// every way the loop has to tell apart. A start that stalls is rare and only this loop can see it, so what the loop
// counts must be right: a file that never comes is a stall, a program that ends or answers badly is a failure, and a
// good start is neither. The real program is never started here, and nothing leaves this PC.
// Run with: node --test tests/test_start_stress.js
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const TOOL = path.join(__dirname, 'start_stress.js');
const FAKE = path.join(__dirname, 'fake_aether.js');

// Runs the loop against the stand-in in the given mode. Gives back what the loop printed and its exit code, and what the
// stand-in wrote down about each start it was given (its arguments, its data folder, its address settings, its pid).
function run(mode, extra) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'aether-fake-home-'));
  try {
    const args = [TOOL, '--exe', FAKE, '--wait', '0'].concat(extra || []);
    if (!args.includes('--limit')) args.push('--limit', '2000'); // long enough that a busy PC does not make a stall
    const done = spawnSync(process.execPath, args, {
      env: Object.assign({}, process.env, { FAKE_MODE: mode, FAKE_HOME: home }),
      encoding: 'utf8',
      timeout: 120000,
    });
    const note = (name) => (fs.existsSync(path.join(home, name)) ? fs.readFileSync(path.join(home, name), 'utf8') : '');
    return {
      code: done.status,
      out: done.stdout,
      err: done.stderr,
      last: done.stdout.trim().split('\n').pop(),
      asked: note('asked.log').split('\n').filter(Boolean).map((line) => JSON.parse(line)),
      most: parseInt(note('most') || '0', 10),
    };
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
}

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === 'EPERM';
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
    assert.equal(fs.existsSync(a.data), false, 'the data folder of a start is removed when it is over');
    assert.equal(alive(a.pid), false, 'the program of a start is stopped when it is over');
  }
});

test('nothing it starts can reach Claude, Ollama or GitHub, and the PC is taken to have 16 GB', () => {
  const r = run('ok', ['--rounds', '1']);
  assert.equal(r.asked.length, 1);
  assert.deepEqual(r.asked[0].env, {
    api: 'http://127.0.0.1:9', ollama: 'http://127.0.0.1:9', update: 'http://127.0.0.1:9', ram: '16',
  });
});

test('a file that never comes is a stall, and only the start it happened in is counted', () => {
  const r = run('stall-odd', ['--rounds', '4', '--limit', '500']);
  assert.equal(r.code, 1);
  assert.match(r.last, /^starts 4, stalled 2, failed 0; all files loaded in /);
  assert.match(r.out, /^start 1: STALLED - \/static\/s07\.css: no answer after 500 ms$/m);
  assert.match(r.out, /^start 3: STALLED - \/static\/s07\.css: no answer after 500 ms$/m);
  assert.doesNotMatch(r.out, /^start [24]:/m);
  for (const a of r.asked) assert.equal(alive(a.pid), false, 'a stalled program is stopped too');
});

test('a program that ends before it is ready is a failure', () => {
  const r = run('crash', ['--rounds', '2']);
  assert.equal(r.code, 1);
  assert.equal(r.last, 'starts 2, stalled 0, failed 2');
  assert.match(r.out, /^start 1: FAILED - the program ended with 3 before it was ready$/m);
  assert.match(r.out, /^start 2: FAILED - the program ended with 3 before it was ready$/m);
  assert.equal(r.asked.length, 2);
});

test('a file answered with nothing in it, a file that is not there, a page that answers with an error and a page that is not Aether\'s are failures', () => {
  const cases = [
    ['empty', /^start 1: FAILED - \/static\/s07\.css answered 200 with 0 bytes$/m],
    ['missing', /^start 1: FAILED - \/static\/s07\.css answered 404 with 8 bytes$/m],
    ['page-error', /^start 1: FAILED - the page answered 500$/m],
    ['small', /^start 1: FAILED - the page names only 3 files; is this the Aether page\?$/m],
  ];
  for (const [mode, line] of cases) {
    const r = run(mode, ['--rounds', '1']);
    assert.equal(r.code, 1, mode);
    assert.match(r.out, line, mode);
    assert.match(r.last, /^starts 1, stalled 0, failed 1$/, mode);
  }
});

test('the files are asked for as many at a time as --parallel says', () => {
  const one = run('ok', ['--rounds', '1', '--parallel', '1']);
  assert.equal(one.code, 0, one.out + one.err);
  assert.equal(one.most, 1);
  const four = run('ok', ['--rounds', '1', '--parallel', '4']);
  assert.equal(four.code, 0, four.out + four.err);
  assert.ok(four.most >= 2 && four.most <= 4, 'at most 4 at a time, and more than one: ' + four.most);
});

test('with no program at the path it says so and ends with 2', () => {
  const done = spawnSync(process.execPath, [TOOL, '--exe', path.join(os.tmpdir(), 'no-such-folder', 'Aether.exe')], { encoding: 'utf8' });
  assert.equal(done.status, 2);
  assert.match(done.stderr, /^Aether is not at .*Aether\.exe \(give --exe or set AETHER_EXE\)$/m);
});
