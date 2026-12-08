// Starts Aether again and again and loads its page the way a browser does at start: the page, then its style sheets
// and scripts a few at a time, each on a connection of its own. It counts the starts that stalled (a file that never
// came) and the starts that failed (the program ended, answered badly, or never wrote run.json). Nothing leaves this PC:
// the Claude, Ollama and update addresses point at a port nobody listens on, and every start has a data folder of its
// own that is removed when the start is over.
//
//   node tests/start_stress.js [--rounds 60] [--exe path] [--limit 8000] [--parallel 6] [--wait 300] [--ready 40000]
//
//   --rounds     how many starts (default 60)
//   --exe        Aether.exe, or a wrapper script that starts it (for example through Wine); AETHER_EXE does the same.
//                A file that ends in .js is run by Node: that is how the test of this tool gives it a stand-in.
//                On Linux and macOS a start is stopped as a whole group of processes, so a wrapper that does not hand
//                over to the program (with exec) is stopped together with it
//   --limit      milliseconds a file may take before the start counts as stalled (default 8000, at least 500; a normal
//                start needs well under one second, so a longer wait means a connection nobody ever answered)
//   --parallel   files asked for at the same time (default 6, what a browser does for one site)
//   --wait       milliseconds to wait after run.json shows up before the first request (default 300)
//   --ready      milliseconds to wait for the program to write run.json (default 40000, at least 1000)
//
// A stall is a file (or the page) that was asked for and not answered within --limit. Anything else that goes wrong is a
// failure: the program ended, answered with an error or with nothing, cut a file off, or never wrote run.json.
// The last line says how many starts stalled and how many failed. The exit code is 0 when none did, 1 when any did, and
// 2 when the tool itself could not run (an option it does not know or a value it cannot use, no program at the path, a
// program that cannot be started at all). A Ctrl-C, a hang-up of the terminal or a kill stops the program that is running,
// removes its folder and ends with 130, 129 or 143.
// It does not belong in the normal test run: 240 starts take a few minutes, and it is meant for a build that has just
// changed how threads or the server start (the tests in tests/cpp/test_threads.cpp say what the code promises; this
// shows what a real start does).
'use strict';

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const USAGE = 'usage: node tests/start_stress.js [--rounds 60] [--exe path] [--limit 8000] [--parallel 6] [--wait 300] [--ready 40000]';
const OPTIONS = ['--rounds', '--exe', '--limit', '--parallel', '--wait', '--ready'];

function refuse(problem) {
  console.error(problem);
  console.error(USAGE);
  process.exit(2);
}

// Every option is a name and a value. A name it does not know, a missing value and a value that is not a whole number
// are refused: a typo must not quietly start 60 rounds with the defaults.
const given = new Map();
const words = process.argv.slice(2);
for (let at = 0; at < words.length; at += 2) {
  if (!OPTIONS.includes(words[at])) refuse('I do not know the option ' + words[at] + '.');
  if (at + 1 >= words.length) refuse(words[at] + ' needs a value.');
  given.set(words[at], words[at + 1]);
}

function whole(name, fallback, least) {
  if (!given.has(name)) return fallback;
  const text = given.get(name);
  const n = /^\d{1,9}$/.test(text) ? Number(text) : NaN;
  if (!(n >= least)) refuse(name + ' needs a whole number of at least ' + least + ', not "' + text + '".');
  return n;
}

const ROUNDS = whole('--rounds', 60, 1);
const LIMIT = whole('--limit', 8000, 500);
const PARALLEL = whole('--parallel', 6, 1);
const WAIT = whole('--wait', 300, 0);
const READY = whole('--ready', 40000, 1000);
const EXE = path.resolve(given.has('--exe') ? given.get('--exe')
  : (process.env.AETHER_EXE || path.join(ROOT, 'build', 'Release', 'Aether.exe')));

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const isFile = (file) => {
  try {
    return fs.statSync(file).isFile();
  } catch (err) {
    return false;
  }
};

// One GET on a connection of its own. Resolves with { status, bytes, ms, body } or { error, ms } (a limit that ran out
// is an error with timedOut set; a connection that was refused, reset or cut off is an error without it).
function get(url, limit) {
  return new Promise((resolve) => {
    const began = Date.now();
    let done = false;
    let timer = null;
    const finish = (value) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(Object.assign({ ms: Date.now() - began }, value));
    };
    const req = http.get(url, { agent: false, headers: { Connection: 'close' } }, (res) => {
      let bytes = 0;
      const chunks = [];
      res.on('data', (chunk) => { bytes += chunk.length; chunks.push(chunk); });
      res.on('end', () => finish({ status: res.statusCode, bytes, body: Buffer.concat(chunks).toString('utf8') }));
      res.on('error', (err) => finish({ error: String(err.message || err) }));
    });
    timer = setTimeout(() => {
      finish({ error: 'no answer after ' + limit + ' ms', timedOut: true });
      req.destroy();
    }, limit);
    req.on('error', (err) => finish({ error: String(err.message || err) }));
  });
}

// The addresses a page asks for after the page itself: its style sheets and scripts.
function filesOf(html) {
  const found = [];
  for (const m of html.matchAll(/<(?:link|script)\b[^>]*\b(?:href|src)="(\/static\/[^"]+)"/g)) found.push(m[1]);
  return found;
}

// Runs the jobs (functions that return promises) with at most `width` at a time, and answers when all are done.
async function inParallel(jobs, width) {
  const results = new Array(jobs.length);
  let next = 0;
  const worker = async () => {
    while (next < jobs.length) {
      const mine = next++;
      results[mine] = await jobs[mine]();
    }
  };
  await Promise.all(Array.from({ length: Math.min(width, jobs.length) }, worker));
  return results;
}

// On Linux and macOS the program is started as the head of a group of its own, and a signal goes to the whole group: a
// wrapper script that did not hand over to the program (with exec) would otherwise be stopped and the program left running.
const GROUPS = process.platform !== 'win32';

function signalProgram(proc, signal) {
  try {
    if (GROUPS && proc.pid) process.kill(-proc.pid, signal);
    else proc.kill(signal);
  } catch (err) {
    try {
      proc.kill(signal);
    } catch (again) {
      // it is gone already
    }
  }
}

const hasEnded = (proc) => proc.exitCode !== null || proc.signalCode !== null;
const endText = (proc) => (proc.signalCode ? 'was stopped by ' + proc.signalCode : 'ended with ' + proc.exitCode);

// True when the program has ended, or ends within `ms`.
function endsWithin(proc, ms) {
  return new Promise((resolve) => {
    if (hasEnded(proc)) return resolve(true);
    const timer = setTimeout(() => resolve(false), ms);
    proc.once('exit', () => {
      clearTimeout(timer);
      resolve(true);
    });
  });
}

// Asks the program to stop and kills it, with everything its wrapper started, if it has not stopped within 5 s.
function stopProcess(proc) {
  return new Promise((resolve) => {
    if (hasEnded(proc)) {
      signalProgram(proc, 'SIGKILL'); // whatever a wrapper left running
      return resolve();
    }
    const force = setTimeout(() => signalProgram(proc, 'SIGKILL'), 5000);
    const giveUp = setTimeout(resolve, 10000);
    proc.once('exit', () => {
      clearTimeout(force);
      clearTimeout(giveUp);
      signalProgram(proc, 'SIGKILL');
      resolve();
    });
    signalProgram(proc, 'SIGTERM');
  });
}

// Whatever ends the tool (a Ctrl-C, a hang-up of the terminal, a kill, an error nobody caught), the program of the start
// that is going is stopped and its folder removed. Only a kill -9, which nothing can catch, leaves them behind. The
// program has a session of its own on Linux and macOS, so a hang-up of the terminal does not reach it: the tool must stop it.
let running = null; // { proc, data }
process.on('exit', () => {
  if (!running) return;
  signalProgram(running.proc, 'SIGKILL');
  try {
    fs.rmSync(running.data, { recursive: true, force: true });
  } catch (err) {
    // it stays in the temp folder
  }
});
// The exit code is 128 plus the number of the signal, as a shell reports it. SIGBREAK is Ctrl-Break on Windows; a system
// that does not have a signal is told so when it is asked to listen for it, and that is all right.
for (const [signal, code] of [['SIGINT', 130], ['SIGTERM', 143], ['SIGHUP', 129], ['SIGQUIT', 131], ['SIGBREAK', 149]]) {
  try {
    process.on(signal, () => {
      console.log('stopped');
      process.exit(code);
    });
  } catch (err) {
    // this system has no such signal
  }
}

// A request that got no answer says more once it is known whether the program is still there. A timeout is a stall. A
// connection that was refused or cut is a failure, and if the program has ended by then it is the program that failed.
async function lost(proc, what, answer) {
  if (answer.timedOut) return { ok: false, stalled: true, why: what + ': ' + answer.error };
  const ended = await endsWithin(proc, 1000);
  const why = what + ': ' + answer.error;
  return { ok: false, why: ended ? 'the program ' + endText(proc) + ' while it was loading (' + why + ')' : why };
}

// One start. Returns { ok, ms } when all went well, { ok: false, stalled, why } when not, and { ok: false, fatal, why }
// when the program cannot be started at all (the tool then stops). ms is the time from the request for the page to the
// last file.
async function oneStart() {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'aether-start-stress-'));
  const nowhere = 'http://127.0.0.1:9';
  const env = Object.assign({}, process.env, {
    AETHER_API_BASE: nowhere, AETHER_OLLAMA_BASE: nowhere, AETHER_UPDATE_BASE: nowhere, AETHER_RAM_GB: '16',
  });
  // A .js file stands in for the program (tests/test_start_stress.js uses one): Node runs it.
  const viaNode = /\.js$/i.test(EXE);
  let proc = null;
  let cannotStart = null;
  try {
    try {
      proc = spawn(viaNode ? process.execPath : EXE, (viaNode ? [EXE] : []).concat(['--serve', '--data', data]),
        { env, windowsHide: true, stdio: 'ignore', detached: GROUPS });
    } catch (err) {
      // spawn itself refuses some starts at once (a .cmd file on Windows, for one); it reports the others a moment later
      return { ok: false, fatal: true, why: 'Aether could not be started: ' + (err && err.message || err) };
    }
    proc.on('error', (err) => { cannotStart = err; });
    running = { proc, data };
    const runFile = path.join(data, 'run.json');
    const end = Date.now() + READY;
    while (!fs.existsSync(runFile)) {
      if (cannotStart) return { ok: false, fatal: true, why: 'Aether could not be started: ' + cannotStart.message };
      if (hasEnded(proc)) return { ok: false, why: 'the program ' + endText(proc) + ' before it was ready' };
      if (Date.now() > end) return { ok: false, why: 'no run.json after ' + READY + ' ms' };
      await sleep(100);
    }
    await sleep(WAIT); // run.json is written just before the server answers
    const url = JSON.parse(fs.readFileSync(runFile, 'utf8')).url;
    const began = Date.now();
    const page = await get(url, LIMIT);
    if (page.error) return await lost(proc, 'the page', page);
    if (page.status !== 200) return { ok: false, why: 'the page answered ' + page.status };
    const files = filesOf(page.body);
    if (files.length < 10) return { ok: false, why: 'the page names only ' + files.length + ' files; is this the Aether page?' };
    const answers = await inParallel(files.map((f) => () => get(new URL(f, url).href, LIMIT)), PARALLEL);
    for (let k = 0; k < answers.length; k++) { // the first file that went wrong is the one reported
      const a = answers[k];
      if (a.error) return await lost(proc, files[k], a);
      if (a.status !== 200 || a.bytes === 0) return { ok: false, why: files[k] + ' answered ' + a.status + ' with ' + a.bytes + ' bytes' };
    }
    return { ok: true, ms: Date.now() - began, files: files.length };
  } finally {
    if (proc) await stopProcess(proc);
    try {
      fs.rmSync(data, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch (err) {
      // a folder that cannot be removed yet (Windows keeps it while the program ends) is only left in the temp folder
    }
    running = null;
  }
}

(async () => {
  if (!isFile(EXE)) {
    console.error('Aether is not at ' + EXE + ' (give --exe or set AETHER_EXE)');
    process.exit(2);
  }
  let stalled = 0;
  let failed = 0;
  const times = [];
  for (let round = 1; round <= ROUNDS; round++) {
    let result;
    try {
      result = await oneStart();
    } catch (err) {
      result = { ok: false, why: String(err && err.message || err) };
    }
    if (result.fatal) {
      console.error(result.why);
      process.exit(2);
    }
    if (result.ok) {
      times.push(result.ms);
    } else {
      if (result.stalled) stalled++; else failed++;
      console.log('start ' + round + ': ' + (result.stalled ? 'STALLED' : 'FAILED') + ' - ' + result.why);
    }
    if (round % 20 === 0 && round < ROUNDS) console.log(round + ' of ' + ROUNDS + ' starts done (' + stalled + ' stalled, ' + failed + ' failed)');
  }
  times.sort((a, b) => a - b);
  const at = (p) => times.length ? times[Math.min(times.length - 1, Math.floor(times.length * p))] : 0;
  console.log('starts ' + ROUNDS + ', stalled ' + stalled + ', failed ' + failed + (times.length
    ? '; all files loaded in ' + times[0] + ' to ' + times[times.length - 1] + ' ms (median ' + at(0.5) + ' ms)' : ''));
  process.exit(stalled || failed ? 1 : 0);
})();
