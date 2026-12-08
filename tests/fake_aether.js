// A stand-in for Aether.exe, started by tests/test_start_stress.js in place of the real program. It does what the real
// one does at start: opens a server on a free port, writes run.json into the data folder it was given (all at once,
// as the real program does), and serves a page that names 24 style sheets and scripts. FAKE_MODE says how it
// misbehaves, and FAKE_HOME is a folder where it writes down what it was asked, what it saw and how many files were
// asked for at the same time.
//
//   ok          answers everything (each file after 60 ms, so files asked for together are open together)
//   stall-odd   on every second start one file never gets an answer (the start that stalls)
//   crash       ends with exit code 3 before it is ready
//   deaf        does not stop when it is asked to (SIGTERM), so it has to be killed
//   silent      is never ready: it does not write run.json
//   speeding-up each start answers faster than the one before (240, 160, 80, then 10 ms a file), so the times differ
//   end-ready   ends with exit code 4 as soon as it is ready, before it has answered anything
//   end-load    ends with exit code 5 while its files are being asked for
//   empty       one file is answered with nothing in it
//   missing     one file is answered 404
//   cut         one file is cut off in the middle of its answer
//   small       the page names only 3 files
//   page-error  the page itself is answered 500, although it names all its files
//
// FAKE_GATE=N holds the first files back until N of them are asked for at the same time (or 3 s have gone by), so a
// tool that asks for fewer at a time than it says shows in the number written to FAKE_HOME/most.
// A stand-in that nobody stops ends by itself after a minute.
'use strict';

const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');

const mode = process.env.FAKE_MODE || 'ok';
const home = process.env.FAKE_HOME;
const gate = parseInt(process.env.FAKE_GATE || '0', 10);
const data = process.argv[process.argv.indexOf('--data') + 1];

// Which start this is (the tool starts one at a time, so a plain counter in a file is enough).
const counter = path.join(home, 'starts');
const number = (fs.existsSync(counter) ? parseInt(fs.readFileSync(counter, 'utf8'), 10) : 0) + 1;
fs.writeFileSync(counter, String(number));
fs.appendFileSync(path.join(home, 'asked.log'), JSON.stringify({
  number,
  pid: process.pid,
  args: process.argv.slice(2),
  data,
  env: {
    api: process.env.AETHER_API_BASE,
    ollama: process.env.AETHER_OLLAMA_BASE,
    update: process.env.AETHER_UPDATE_BASE,
    ram: process.env.AETHER_RAM_GB,
  },
}) + '\n');

if (mode === 'crash') process.exit(3);
if (mode === 'deaf') process.on('SIGTERM', () => {});
setTimeout(() => process.exit(0), 60000).unref();

const files = [];
for (let k = 1; k <= 24; k++) files.push('/static/s' + String(k).padStart(2, '0') + (k % 2 ? '.css' : '.js'));
const odd_one = files[6]; // the file that misbehaves in the modes above

const tag = (file) => (file.endsWith('.css')
  ? '<link rel="stylesheet" href="' + file + '">'
  : '<script src="' + file + '"></script>');

let in_flight = 0;
let most = 0;
let asked_for = 0;
const held = []; // the answers the gate keeps back
let open = gate <= 1;
const let_go = () => {
  open = true;
  held.splice(0).forEach((answer) => answer());
};

const server = http.createServer((req, res) => {
  if (req.url === '/') {
    res.writeHead(mode === 'page-error' ? 500 : 200, { 'Content-Type': 'text/html' });
    res.end('<!doctype html><title>Stand-in</title>' + files.slice(0, mode === 'small' ? 3 : files.length).map(tag).join(''));
    return;
  }
  if (!files.includes(req.url)) {
    res.writeHead(404);
    res.end();
    return;
  }
  asked_for++;
  if (mode === 'end-load' && asked_for === 8) process.exit(5);
  if (req.url === odd_one && mode === 'stall-odd' && number % 2 === 1) return; // never answered
  if (req.url === odd_one && mode === 'missing') {
    res.writeHead(404);
    res.end('not here');
    return;
  }
  if (req.url === odd_one && mode === 'empty') {
    res.writeHead(200);
    res.end();
    return;
  }
  if (req.url === odd_one && mode === 'cut') {
    res.writeHead(200, { 'Content-Length': '200' });
    res.write('/* the first part of it');
    setTimeout(() => res.destroy(), 20);
    return;
  }
  in_flight++;
  if (in_flight > most) {
    most = in_flight;
    fs.writeFileSync(path.join(home, 'most'), String(most));
  }
  const answer = () => setTimeout(() => { // a little time per file, so files asked for together are open together
    in_flight--;
    res.writeHead(200, { 'Content-Type': req.url.endsWith('.css') ? 'text/css' : 'text/javascript' });
    res.end('/* ' + req.url + ' */');
  }, mode === 'speeding-up' ? [240, 160, 80, 10][Math.min(number, 4) - 1] : mode === 'ok' ? 60 : 5);
  if (open) {
    answer();
    return;
  }
  held.push(answer);
  if (in_flight >= gate) let_go();
  else if (held.length === 1) setTimeout(let_go, 3000).unref();
});

server.listen(0, '127.0.0.1', () => {
  if (mode === 'silent') return;
  const part = path.join(data, 'run.json.part');
  fs.writeFileSync(part, JSON.stringify({ url: 'http://127.0.0.1:' + server.address().port + '/' }));
  fs.renameSync(part, path.join(data, 'run.json'));
  if (mode === 'end-ready') process.exit(4);
});
