// Runs the web transport tests: starts tests/mcp_http_server.js and runs aether_mcp_tests --http against it.
// Usage: node tests/mcp_http_check.js <path to aether_mcp_tests(.exe)>   (Windows: the transport is Windows-only)
const { spawn, spawnSync } = require('child_process');
const path = require('path');

const exe = process.argv[2];
if (!exe) { console.error('Give the path of aether_mcp_tests'); process.exit(2); }
const server = spawn(process.execPath, [path.join(__dirname, 'mcp_http_server.js')], { stdio: ['ignore', 'pipe', 'inherit'] });
let out = '';
server.stdout.on('data', (d) => {
  out += d;
  const m = /listening (\d+)/.exec(out);
  if (!m || server.started) return;
  server.started = true;
  const wine = process.env.AETHER_WINE;  // optional: run a Windows exe under wine
  const cmd = wine ? wine : exe;
  const args = wine ? [exe, '--http', 'http://127.0.0.1:' + m[1]] : ['--http', 'http://127.0.0.1:' + m[1]];
  const r = spawnSync(cmd, args, { stdio: 'inherit' });
  server.kill();
  process.exit(r.status === 0 ? 0 : 1);
});
setTimeout(() => { console.error('timed out'); server.kill(); process.exit(1); }, 120000);
