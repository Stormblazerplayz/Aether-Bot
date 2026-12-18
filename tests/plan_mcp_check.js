const http = require('http');
const PORT = Number(require('fs').readFileSync('/tmp/mcpdata/port.txt','utf8'));
function req(method, path, body, headers = {}) {
  return new Promise((res, rej) => { const r = http.request({ host: '127.0.0.1', port: PORT, method, path, headers: Object.assign({ 'content-type': 'application/json', 'content-length': Buffer.byteLength(body || '') }, headers) }, (x) => { let d = ''; x.on('data', c => d += c); x.on('end', () => res({ s: x.statusCode, d })); }); r.on('error', rej); if (body) r.write(body); r.end(); });
}
(async () => {
  const page = await req('GET', '/'); const token = /name="aether-token" content="([^"]+)"|token['"]?\s*[:=]\s*['"]([0-9a-f]{16,})/i.exec(page.d); 
  const m = /token" content="([^"]+)"/.exec(page.d); const T = m && m[1];
  console.log('page', page.s, 'token', T && T.length);
  const H = { 'x-aether-token': T };
  const rpc = async (o, h = H) => { const r = await req('POST', '/mcp', JSON.stringify(o), h); return r.s + ' ' + r.d.slice(0, 400); };
  console.log('no token:', await rpc({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, {}));
  console.log('init:', await rpc({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } }));
  console.log('initialized:', await rpc({ jsonrpc: '2.0', method: 'notifications/initialized' }));
  const l = await req('POST', '/mcp', JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }), H);
  console.log('list:', JSON.parse(l.d).result.tools.map(t => t.name).join(','));
  console.log('whats_new:', await rpc({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'whats_new', arguments: {} } }));
  console.log('calc:', await rpc({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'calculator', arguments: { expression: '6*7' } } }));
  console.log('threads list:', await rpc({ jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'threads', arguments: { action: 'list' } } }));
  console.log('native refused:', await rpc({ jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'read_file', arguments: {} } }));
  console.log('bad json:', (await req('POST', '/mcp', 'nope', H)).s);
})();
