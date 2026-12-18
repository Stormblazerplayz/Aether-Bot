// Hammers the static files of a running Aether over loopback and counts transfers that hang or end short.
// Written after a PC where a single send of more than 64 KB was lost about a third of the time.
//   node tests/static_hammer.js <Aether.exe> [rounds] [parallel]   (HAMMER_TIMEOUT sets the idle wait in ms)
'use strict';
const { spawn } = require('node:child_process');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), http = require('node:http');
const exe = process.argv[2], rounds = +(process.argv[3] || 100), par = +(process.argv[4] || 6);
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'aether-hammer-'));
const proc = spawn(exe, ['--serve', '--data', data], { env: { ...process.env, AETHER_API_BASE: 'http://127.0.0.1:9' }, windowsHide: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const files = ['/', '/static/styles.css', '/static/app.js', '/static/lib.js', '/static/orb.js', '/static/look.js'];
function get(port, p) {
  return new Promise((resolve0) => {
    const resolve = (r) => resolve0(Object.assign(r, { p }));
    const t0 = Date.now();
    const req = http.get({ host: '127.0.0.1', port, path: p, agent: false, headers: { Host: '127.0.0.1:' + port } }, (res) => {
      let n = 0;
      res.on('data', (c) => { n += c.length; });
      res.on('end', () => resolve({ ok: res.statusCode === 200 && n > 0 && (!res.headers['content-length'] || n === +res.headers['content-length']), n, ms: Date.now() - t0, why: 'short or bad status ' + res.statusCode + ' ' + n + '/' + res.headers['content-length'] }));
      res.on('error', (e) => resolve({ ok: false, why: 'res ' + e.code, ms: Date.now() - t0 }));
      res.on('aborted', () => resolve({ ok: false, why: 'aborted', ms: Date.now() - t0 }));
    });
    req.on('error', (e) => resolve({ ok: false, why: 'req ' + e.code, ms: Date.now() - t0 }));
    req.setTimeout(+(process.env.HAMMER_TIMEOUT || 10000), () => { req.destroy(); resolve({ ok: false, why: 'timeout', ms: 10000 }); });
  });
}
(async () => {
  let port = 0;
  for (let i = 0; i < 400 && !port; i++) {
    try { port = +/:(\d+)\//.exec(JSON.parse(fs.readFileSync(path.join(data, 'run.json'), 'utf8')).url)[1]; } catch (e) { await sleep(50); }
  }
  if (!port) { console.log('no port'); proc.kill(); process.exit(2); }
  const bad = {}; let total = 0, failed = 0, slow = 0;
  for (let r = 0; r < rounds; r++) {
    const batch = [];
    for (let k = 0; k < par; k++) batch.push(get(port, files[(r + k) % files.length]));
    for (const res of await Promise.all(batch)) { total++; if (!res.ok) { failed++; bad[res.why + ' ' + res.p] = (bad[res.why + ' ' + res.p] || 0) + 1; } else if (res.ms > 2000) slow++; }
  }
  console.log(JSON.stringify({ exe, rounds, par, total, failed, slow, bad }));
  proc.kill();
  process.exit(failed ? 1 : 0);
})();
