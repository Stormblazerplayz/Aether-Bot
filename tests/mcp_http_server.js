// A small MCP server over the Streamable HTTP transport, for the tests.
// Usage: node mcp_http_server.js [port]   (prints "listening <port>")
// Needs the header "Authorization: Bearer secret-token". /json answers with JSON, /sse with an event stream,
// /forbidden always answers 401. A session id is handed out at initialize and must come back after that.
const http = require('http');

const TOKEN = 'secret-token';
const sessions = new Set();

function result(id, value) { return { jsonrpc: '2.0', id, result: value }; }

function handle(msg, mode) {
  switch (msg.method) {
    case 'initialize':
      return result(msg.id, { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'HttpFake', version: '1' } });
    case 'tools/list':
      return result(msg.id, { tools: [
        { name: 'echo', description: 'Repeats the text.', inputSchema: { type: 'object', properties: { text: { type: 'string' } } }, annotations: { readOnlyHint: true } },
      ] });
    case 'tools/call':
      return result(msg.id, { content: [{ type: 'text', text: 'echo:' + ((msg.params.arguments || {}).text || '') + ' via ' + mode }] });
    default:
      return null;
  }
}

const server = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => { body += c; });
  req.on('end', () => {
    if (req.url === '/forbidden') { res.writeHead(401).end('nope'); return; }
    const mode = req.url === '/sse' ? 'sse' : 'json';
    if (req.method !== 'POST') { res.writeHead(405).end(); return; }
    if (req.headers.authorization !== 'Bearer ' + TOKEN) { res.writeHead(401).end('bad token'); return; }
    const accept = req.headers.accept || '';
    if (!accept.includes('application/json') || !accept.includes('text/event-stream')) { res.writeHead(406).end(); return; }
    let msg;
    try { msg = JSON.parse(body); } catch (e) { res.writeHead(400).end(); return; }
    const sid = req.headers['mcp-session-id'];
    if (msg.method !== 'initialize' && !sessions.has(sid)) { res.writeHead(404).end('no session'); return; }
    if (msg.method !== 'initialize' && !req.headers['mcp-protocol-version']) { res.writeHead(400).end('no version'); return; }
    const headers = {};
    if (msg.method === 'initialize') {
      const id = 'sess-' + Math.random().toString(16).slice(2);
      sessions.add(id);
      headers['Mcp-Session-Id'] = id;
    }
    if (msg.id === undefined) { res.writeHead(202, headers).end(); return; }  // a notification
    const reply = handle(msg, mode);
    if (!reply) { res.writeHead(400, headers).end(); return; }
    if (mode === 'sse') {
      res.writeHead(200, { ...headers, 'Content-Type': 'text/event-stream' });
      res.write('event: message\ndata: ' + JSON.stringify({ jsonrpc: '2.0', method: 'notifications/message', params: { level: 'info' } }) + '\n\n');
      res.end('event: message\ndata: ' + JSON.stringify(reply) + '\n\n');
    } else {
      res.writeHead(200, { ...headers, 'Content-Type': 'application/json' });
      res.end(JSON.stringify(reply));
    }
  });
});

server.listen(Number(process.argv[2] || 0), '127.0.0.1', () => {
  console.log('listening ' + server.address().port);
});
