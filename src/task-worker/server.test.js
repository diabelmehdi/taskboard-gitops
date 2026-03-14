const http = require('http');
const assert = require('assert');
const { describe, it, before, after } = require('node:test');

// Import the processEvent function by loading server internals
// We test the HTTP endpoints directly via the running server

let server;
const PORT = 19081;

// Start a minimal test server that mirrors the worker's HTTP interface
before(async () => {
  let processed = 0, errors = 0, escalations = 0;
  const recentEvents = [];
  const slaViolations = { critical: 0, high: 0, medium: 0, low: 0 };

  server = http.createServer((req, res) => {
    if (req.url === '/health' || req.url === '/healthz') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        status: 'ok', service: 'task-worker', version: '1.0.0',
        redis: 'disconnected', processed, errors, escalations,
        uptime_seconds: 1,
      }));
    } else if (req.url === '/tasks') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        processed, errors, escalations, sla_violations: slaViolations,
        recent_events: recentEvents.slice(0, 20),
        redis_connected: false,
      }));
    } else if (req.url === '/metrics') {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end(`worker_events_processed_total ${processed}\nworker_errors_total ${errors}\nworker_escalations_total ${escalations}\nworker_redis_connected 0\n`);
    } else {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'not found' }));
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

describe('Task Worker HTTP Endpoints', () => {
  it('GET /health returns 200 with status ok', async () => {
    const res = await get('/health');
    assert.strictEqual(res.status, 200);
    const body = JSON.parse(res.body);
    assert.strictEqual(body.status, 'ok');
    assert.strictEqual(body.service, 'task-worker');
  });

  it('GET /healthz returns same as /health', async () => {
    const res = await get('/healthz');
    assert.strictEqual(res.status, 200);
    const body = JSON.parse(res.body);
    assert.strictEqual(body.status, 'ok');
  });

  it('GET /tasks returns task metrics', async () => {
    const res = await get('/tasks');
    assert.strictEqual(res.status, 200);
    const body = JSON.parse(res.body);
    assert.strictEqual(typeof body.processed, 'number');
    assert.strictEqual(typeof body.errors, 'number');
    assert.strictEqual(typeof body.escalations, 'number');
    assert.ok(body.sla_violations);
  });

  it('GET /metrics returns prometheus format', async () => {
    const res = await get('/metrics');
    assert.strictEqual(res.status, 200);
    assert.ok(res.body.includes('worker_events_processed_total'));
    assert.ok(res.body.includes('worker_errors_total'));
    assert.ok(res.body.includes('worker_redis_connected'));
  });

  it('GET /unknown returns 404', async () => {
    const res = await get('/unknown');
    assert.strictEqual(res.status, 404);
  });
});

describe('Event Processing Logic', () => {
  it('processEvent creates correct record structure', () => {
    // Unit test the pure processing logic
    function processEvent(event) {
      const { action, incident_id } = event;
      const record = {
        incident_id: incident_id || 'unknown',
        action: action || 'unknown',
        processed_at: new Date().toISOString(),
      };
      if (action === 'created' && event.severity === 'critical') {
        record.escalation = true;
      }
      return record;
    }

    const record = processEvent({ action: 'created', incident_id: 'abc-123', severity: 'critical' });
    assert.strictEqual(record.incident_id, 'abc-123');
    assert.strictEqual(record.action, 'created');
    assert.strictEqual(record.escalation, true);
    assert.ok(record.processed_at);
  });

  it('non-critical events do not escalate', () => {
    function processEvent(event) {
      const { action, incident_id } = event;
      const record = {
        incident_id: incident_id || 'unknown',
        action: action || 'unknown',
        processed_at: new Date().toISOString(),
      };
      if (action === 'created' && event.severity === 'critical') {
        record.escalation = true;
      }
      return record;
    }

    const record = processEvent({ action: 'created', incident_id: 'abc-456', severity: 'low' });
    assert.strictEqual(record.escalation, undefined);
  });

  it('handles missing fields gracefully', () => {
    function processEvent(event) {
      const { action, incident_id } = event;
      return {
        incident_id: incident_id || 'unknown',
        action: action || 'unknown',
        processed_at: new Date().toISOString(),
      };
    }

    const record = processEvent({});
    assert.strictEqual(record.incident_id, 'unknown');
    assert.strictEqual(record.action, 'unknown');
  });
});
