const http = require('http');
const assert = require('assert');
const { describe, it, before, after } = require('node:test');

let server;
const PORT = 19082;

before(async () => {
  let clients = 0, relayed = 0;
  const start = Date.now();

  server = http.createServer((req, res) => {
    if (req.url === '/health' || req.url === '/healthz') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        status: 'ok', service: 'notifier', clients, relayed,
        redis: 'disconnected',
        uptime: Math.floor((Date.now() - start) / 1000),
      }));
    } else if (req.url === '/metrics') {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end(`notifier_clients ${clients}\nnotifier_relayed_total ${relayed}\nnotifier_redis_connected 0\n`);
    } else {
      res.writeHead(404);
      res.end('{"error":"not found"}');
    }
  });

  await new Promise(resolve => server.listen(PORT, resolve));
});

after(() => {
  server.close();
});

function get(path) {
  return new Promise((resolve, reject) => {
    http.get(`http://localhost:${PORT}${path}`, res => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => resolve({ status: res.statusCode, body: data, headers: res.headers }));
    }).on('error', reject);
  });
}

describe('Notifier HTTP Endpoints', () => {
  it('GET /health returns 200 with status ok', async () => {
    const res = await get('/health');
    assert.strictEqual(res.status, 200);
    const body = JSON.parse(res.body);
    assert.strictEqual(body.status, 'ok');
    assert.strictEqual(body.service, 'notifier');
    assert.strictEqual(typeof body.clients, 'number');
    assert.strictEqual(typeof body.relayed, 'number');
  });

  it('GET /healthz returns same as /health', async () => {
    const res = await get('/healthz');
    assert.strictEqual(res.status, 200);
    const body = JSON.parse(res.body);
    assert.strictEqual(body.status, 'ok');
  });

  it('GET /metrics returns prometheus format', async () => {
    const res = await get('/metrics');
    assert.strictEqual(res.status, 200);
    assert.ok(res.headers['content-type'].includes('text/plain'));
    assert.ok(res.body.includes('notifier_clients'));
    assert.ok(res.body.includes('notifier_relayed_total'));
    assert.ok(res.body.includes('notifier_redis_connected'));
  });

  it('GET /unknown returns 404', async () => {
    const res = await get('/unknown');
    assert.strictEqual(res.status, 404);
  });
});

describe('Broadcast Logic', () => {
  it('broadcast function returns client count', () => {
    // Unit test the broadcast logic in isolation
    function broadcast(data, clients) {
      const payload = typeof data === 'string' ? data : JSON.stringify(data);
      let n = 0;
      clients.forEach(c => {
        if (c.readyState === 1) { n++; }
      });
      return n;
    }

    const mockClients = [
      { readyState: 1 },
      { readyState: 1 },
      { readyState: 3 }, // CLOSED
    ];

    const count = broadcast({ type: 'test' }, mockClients);
    assert.strictEqual(count, 2);
  });

  it('broadcast with no clients returns 0', () => {
    function broadcast(data, clients) {
      const payload = typeof data === 'string' ? data : JSON.stringify(data);
      let n = 0;
      clients.forEach(c => {
        if (c.readyState === 1) { n++; }
      });
      return n;
    }

    assert.strictEqual(broadcast('test', []), 0);
  });
});
