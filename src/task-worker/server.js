/**
 * Task Worker — Incident Event Processor
 * 
 * Subscribes to Redis pub/sub, processes incident lifecycle events,
 * calculates SLA metrics, triggers escalation logic, and exposes
 * health/metrics/status HTTP endpoints.
 */

const http = require('http');
const { createClient } = require('redis');

const PORT = parseInt(process.env.PORT || '8081', 10);
const REDIS_URL = process.env.REDIS_URL || `redis://${process.env.REDIS_ADDR || 'redis.data.svc.cluster.local'}:${process.env.REDIS_PORT || '6379'}`;
const CHANNEL = 'incident_events';

// ── State ──
let processed = 0, errors = 0, escalations = 0;
let redisOk = false, startTime = Date.now();
const recentEvents = [];
const slaMetrics = { critical: 15, high: 60, medium: 240, low: 1440 }; // SLA targets in minutes
const slaViolations = { critical: 0, high: 0, medium: 0, low: 0 };

function processEvent(event) {
  const { action, incident_id } = event;
  const record = {
    incident_id: incident_id || 'unknown',
    action: action || 'unknown',
    processed_at: new Date().toISOString(),
  };

  // SLA escalation logic
  if (action === 'created' && event.severity === 'critical') {
    escalations++;
    record.escalation = true;
    console.log(`[ESCALATION] Critical incident ${(incident_id || '').slice(0, 8)} — auto-escalating`);
  }

  recentEvents.unshift(record);
  if (recentEvents.length > 100) recentEvents.pop();
  processed++;
  
  console.log(`[Worker] Processed: ${action} on ${(incident_id || '').slice(0, 8)} (total: ${processed})`);
  return record;
}

// ── Redis Subscriber ──
async function connectRedis() {
  const sub = createClient({ url: REDIS_URL });
  
  sub.on('error', err => { console.error(`[Redis] Error: ${err.message}`); redisOk = false; });
  sub.on('connect', () => { console.log(`[Redis] Connected to ${REDIS_URL}`); redisOk = true; });
  sub.on('reconnecting', () => { console.log('[Redis] Reconnecting...'); redisOk = false; });

  try {
    await sub.connect();
    await sub.subscribe(CHANNEL, msg => {
      try {
        processEvent(JSON.parse(msg));
      } catch (e) {
        console.error(`[Worker] Parse error: ${e.message}`);
        errors++;
      }
    });
    console.log(`[Redis] Subscribed to: ${CHANNEL}`);
  } catch (err) {
    console.error(`[Redis] Connection failed: ${err.message}. Retrying in 5s...`);
    redisOk = false;
    setTimeout(connectRedis, 5000);
  }
}

// ── HTTP Server ──
const server = http.createServer((req, res) => {
  if (req.url === '/health' || req.url === '/healthz') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      status: 'ok', service: 'task-worker', version: '1.0.0',
      redis: redisOk ? 'connected' : 'disconnected',
      processed, errors, escalations,
      uptime_seconds: Math.floor((Date.now() - startTime) / 1000),
    }));
  } else if (req.url === '/tasks' || req.url.startsWith('/tasks')) {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      processed, errors, escalations, sla_violations: slaViolations,
      recent_events: recentEvents.slice(0, 20),
      redis_connected: redisOk,
    }));
  } else if (req.url === '/metrics') {
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end([
      '# HELP worker_events_processed_total Total events processed',
      '# TYPE worker_events_processed_total counter',
      `worker_events_processed_total ${processed}`,
      '# HELP worker_errors_total Total processing errors',
      '# TYPE worker_errors_total counter',
      `worker_errors_total ${errors}`,
      '# HELP worker_escalations_total Total escalations triggered',
      '# TYPE worker_escalations_total counter',
      `worker_escalations_total ${escalations}`,
      '# HELP worker_redis_connected Redis connection status',
      '# TYPE worker_redis_connected gauge',
      `worker_redis_connected ${redisOk ? 1 : 0}`,
    ].join('\n') + '\n');
  } else {
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'not found' }));
  }
});

// ── Graceful Shutdown ──
process.on('SIGTERM', () => { console.log('[Worker] Shutting down...'); server.close(() => process.exit(0)); });
process.on('SIGINT', () => { console.log('[Worker] Interrupted'); server.close(() => process.exit(0)); });

// ── Start ──
server.listen(PORT, '0.0.0.0', () => {
  console.log(`[Worker] HTTP server on :${PORT}`);
  connectRedis();
});
