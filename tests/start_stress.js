// Starts Aether again and again and loads its page the way a browser does at start: the page, then its style sheets
// and scripts a few at a time, each on a connection of its own. It counts the starts that stalled (a file that never
// came) and the starts that failed (the program ended, or never wrote run.json). Nothing leaves this PC: the Claude,
// Ollama and update addresses point at a port nobody listens on, and every start has a data folder of its own.
//
//   node tests/start_stress.js [--rounds 60] [--exe path] [--limit 8000] [--parallel 6] [--wait 300]
//
//   --rounds     how many starts (default 60)
//   --exe        Aether.exe, or a wrapper script that starts it (for example through Wine); AETHER_EXE does the same.
//                A file that ends in .js is run by Node: that is how the test of this tool gives it a stand-in
//   --limit      milliseconds a file may take before the start counts as stalled (default 8000; a normal start needs
//                well under one second, so a longer wait means a connection nobody ever answered)
//   --parallel   files asked for at the same time (default 6, what a browser does for one site)
//   --wait       milliseconds to wait after run.json shows up before the first request (default 300)
//
// The last line says how many starts stalled and how many failed. The exit code is 0 when none did and 1 when any did.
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
const arg = (name, fallback) => {
  const at = process.argv.indexOf(name);
  return at > 0 ? process.argv[at + 1] : fallback;
};
const EXE = path.resolve(arg('--exe', process.env.AETHER_EXE || path.join(ROOT, 'build', 'Release', 'Aether.exe')));
const ROUNDS = Math.max(1, parseInt(arg('--rounds', '60'), 10) || 60);
const LIMIT = Math.max(500, parseInt(arg('--limit', '8000'), 10) || 8000);
const PARALLEL = Math.max(1, parseInt(arg('--parallel', '6'), 10) || 6);
const WAIT = Math.max(0, parseInt(arg('--wait', '300'), 10) || 0);

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// One GET on a connection of its own. Resolves with { status, bytes, ms } or { error } (a limit that ran out is an error).
function get(url, limit) {
  return new Promise((resolve) => {
    const began = Date.now();
    let done = false;
    const finish = (value) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(value);
    };
    const req = http.get(url, { agent: false, headers: { Connection: 'close' } }, (res) => {
      let bytes = 0;
      const chunks = [];
      res.on('data', (chunk) => { bytes += chunk.length; chunks.push(chunk); });
      res.on('end', () => finish({ status: res.statusCode, bytes, ms: Date.now() - began, body: Buffer.concat(chunks).toString('utf8') }));
      res.on('error', (err) => finish({ error: String(err.message || err), ms: Date.now() - began }));
    });
    const timer = setTimeout(() => {
      finish({ error: 'no answer after ' + limit + ' ms', ms: Date.now() - began });
      req.destroy();
    }, limit);
    req.on('error', (err) => finish({ error: String(err.message || err), ms: Date.now() - began }));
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

function stopProcess(proc) {
  return new Promise((resolve) => {
    if (!proc || proc.exitCode !== null || proc.signalCode !== null) return resolve();
    const force = setTimeout(() => proc.kill('SIGKILL'), 5000);
    const giveUp = setTimeout(resolve, 10000);
    proc.once('exit', () => {
      clearTimeout(force);
      clearTimeout(giveUp);
      resolve();
    });
    proc.kill();
  });
}

// One start. Returns { ok, ms, why } where ms is the time from run.json to the last file.
async function oneStart(round) {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'aether-start-stress-'));
  const nowhere = 'http://127.0.0.1:9';
  const env = Object.assign({}, process.env, {
    AETHER_API_BASE: nowhere, AETHER_OLLAMA_BASE: nowhere, AETHER_UPDATE_BASE: nowhere, AETHER_RAM_GB: '16',
  });
  // A .js file stands in for the program (tests/test_start_stress.js uses one): Node runs it.
  const viaNode = /\.js$/i.test(EXE);
  const proc = spawn(viaNode ? process.execPath : EXE, (viaNode ? [EXE] : []).concat(['--serve', '--data', data]),
    { env, windowsHide: true, stdio: 'ignore' });
  try {
    const runFile = path.join(data, 'run.json');
    const end = Date.now() + 40000;
    while (!fs.existsSync(runFile)) {
      if (proc.exitCode !== null) return { ok: false, why: 'the program ended with ' + proc.exitCode + ' before it was ready' };
      if (Date.now() > end) return { ok: false, why: 'no run.json after 40 s' };
      await sleep(100);
    }
    await sleep(WAIT); // run.json is written just before the server answers
    const url = JSON.parse(fs.readFileSync(runFile, 'utf8')).url;
    const began = Date.now();
    const page = await get(url, LIMIT);
    if (page.error) return { ok: false, stalled: true, why: 'the page: ' + page.error };
    if (page.status !== 200) return { ok: false, why: 'the page answered ' + page.status };
    const files = filesOf(page.body);
    if (files.length < 10) return { ok: false, why: 'the page names only ' + files.length + ' files; is this the Aether page?' };
    const answers = await inParallel(files.map((f) => () => get(new URL(f, url).href, LIMIT)), PARALLEL);
    for (let k = 0; k < answers.length; k++) {
      const a = answers[k];
      if (a.error) return { ok: false, stalled: true, why: files[k] + ': ' + a.error };
      if (a.status !== 200 || a.bytes === 0) return { ok: false, why: files[k] + ' answered ' + a.status + ' with ' + a.bytes + ' bytes' };
    }
    return { ok: true, ms: Date.now() - began, files: files.length };
  } finally {
    await stopProcess(proc);
    try {
      fs.rmSync(data, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch (err) {
      // a folder that cannot be removed yet (Windows keeps it while the program ends) is only left in the temp folder
    }
  }
}

(async () => {
  if (!fs.existsSync(EXE)) {
    console.error('Aether is not at ' + EXE + ' (give --exe or set AETHER_EXE)');
    process.exit(2);
  }
  let stalled = 0;
  let failed = 0;
  const times = [];
  for (let round = 1; round <= ROUNDS; round++) {
    let result;
    try {
      result = await oneStart(round);
    } catch (err) {
      result = { ok: false, why: String(err && err.message || err) };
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
