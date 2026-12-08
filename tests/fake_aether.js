// A stand-in for Aether.exe, started by tests/test_start_stress.js in place of the real program. It does what the real
// one does at start: opens a server on a free port, writes run.json into the data folder it was given, and serves a
// page that names 24 style sheets and scripts. FAKE_MODE says how it misbehaves, and FAKE_HOME is a folder where it
// writes down what it was asked, what it saw and how many files were asked for at the same time.
//
//   ok         answers everything
//   stall-odd  on every second start one file never gets an answer (the start that stalls)
//   crash      ends with exit code 3 before it is ready
//   empty      one file is answered with nothing in it
//   missing    one file is answered 404
//   small      the page names only 3 files
//   page-error the page itself is answered 500, although it names all its files
'use strict';

const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');

const mode = process.env.FAKE_MODE || 'ok';
const home = process.env.FAKE_HOME;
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

const files = [];
for (let k = 1; k <= 24; k++) files.push('/static/s' + String(k).padStart(2, '0') + (k % 2 ? '.css' : '.js'));
const odd_one = files[6]; // the file that misbehaves in the modes above

const tag = (file) => (file.endsWith('.css')
  ? '<link rel="stylesheet" href="' + file + '">'
  : '<script src="' + file + '"></script>');

let in_flight = 0;
let most = 0;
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
  in_flight++;
  if (in_flight > most) {
    most = in_flight;
    fs.writeFileSync(path.join(home, 'most'), String(most));
  }
  setTimeout(() => { // a little time per file, so files asked for together are open together
    in_flight--;
    res.writeHead(200, { 'Content-Type': req.url.endsWith('.css') ? 'text/css' : 'text/javascript' });
    res.end('/* ' + req.url + ' */');
  }, 60);
});

server.listen(0, '127.0.0.1', () => {
  fs.writeFileSync(path.join(data, 'run.json'), JSON.stringify({ url: 'http://127.0.0.1:' + server.address().port + '/' }));
});
