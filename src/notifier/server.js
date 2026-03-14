/**
 * Notifier — WebSocket notification relay for IncidentOps.
 * Subscribes to Redis pub/sub and broadcasts to all connected WS clients.
 *
 * Reconnection strategy:
 * - Redis: exponential backoff (1s → 30s max) with automatic resubscribe
 * - WebSocket clients: ping/pong keepalive every 30s, stale clients terminated
 */

const http = require('http');
const { WebSocketServer } = require('ws');
const { createClient } = require('redis');

const PORT = parseInt(process.env.PORT || '8082', 10);
const REDIS_URL = process.env.REDIS_URL || `redis://${process.env.REDIS_ADDR || 'redis.data.svc.cluster.local'}:${process.env.REDIS_PORT || '6379'}`;
const PING_INTERVAL = 30000;
const REDIS_RETRY_BASE = 1000;
const REDIS_RETRY_MAX = 30000;

let clients = 0, relayed = 0, redisOk = false, redisRetries = 0, start = Date.now();

const server = http.createServer((req, res) => {
  if (req.url === '/health' || req.url === '/healthz') {
    const healthy = redisOk;
    res.writeHead(healthy ? 200 : 503, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      status: healthy ? 'ok' : 'degraded',
      service: 'notifier',
      version: '1.1.0',
      clients,
      relayed,
      redis: redisOk ? 'connected' : 'disconnected',
      uptime: Math.floor((Date.now() - start) / 1000),
    }));
  } else if (req.url === '/metrics') {
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end(
      `notifier_clients ${clients}\n` +
      `notifier_relayed_total ${relayed}\n` +
      `notifier_redis_connected ${redisOk ? 1 : 0}\n` +
      `notifier_redis_reconnects ${redisRetries}\n`
    );
  } else {
    res.writeHead(404);
    res.end('{"error":"not found"}');
  }
});

const wss = new WebSocketServer({ server, path: '/' });

wss.on('connection', (ws, req) => {
  clients++;
  const ip = req.headers['x-forwarded-for'] || req.socket.remoteAddress;
  console.log(`[WS] +${ip} (${clients} total)`);

  ws.isAlive = true;
  ws.send(JSON.stringify({ type: 'notification', message: 'Connected to IncidentOps live feed' }));

  ws.on('pong', () => { ws.isAlive = true; });

  ws.on('close', () => {
    clients--;
    console.log(`[WS] -${ip} (${clients} total)`);
  });

  ws.on('error', (err) => {
    console.error(`[WS] Error from ${ip}: ${err.message}`);
  });
});

// Ping/pong keepalive — terminate stale clients
const pingInterval = setInterval(() => {
  wss.clients.forEach(ws => {
    if (!ws.isAlive) return ws.terminate();
    ws.isAlive = false;
    ws.ping();
  });
}, PING_INTERVAL);

function broadcast(data) {
  const payload = typeof data === 'string' ? data : JSON.stringify(data);
  let n = 0;
  wss.clients.forEach(c => {
    if (c.readyState === 1) {
      c.send(payload);
      n++;
    }
  });
  relayed += n;
  return n;
}

async function connectRedis() {
  const sub = createClient({ url: REDIS_URL });

  sub.on('error', e => {
    console.error(`[Redis] Error: ${e.message}`);
    redisOk = false;
  });

  sub.on('connect', () => {
    console.log('[Redis] Connected');
    redisOk = true;
    redisRetries = 0;
  });

  try {
    await sub.connect();
    await sub.subscribe('incident_events', msg => {
      try {
        const evt = JSON.parse(msg);
        const n = broadcast({
          type: 'incident_update',
          action: evt.action,
          incident_id: evt.incident_id,
          message: `Incident ${evt.action}`,
          timestamp: new Date().toISOString(),
        });
        console.log(`[Broadcast] ${evt.action} → ${n} clients`);
      } catch (err) {
        console.error(`[Broadcast] Parse error: ${err.message}`);
      }
    });
  } catch (e) {
    redisOk = false;
    redisRetries++;
    const delay = Math.min(REDIS_RETRY_BASE * Math.pow(2, redisRetries), REDIS_RETRY_MAX);
    console.error(`[Redis] Failed: ${e.message}. Retry #${redisRetries} in ${delay}ms...`);

    // Clean up the failed client before retrying
    try { await sub.disconnect(); } catch {}

    setTimeout(connectRedis, delay);
  }
}

process.on('SIGTERM', () => {
  console.log('[Notifier] Shutting down...');
  clearInterval(pingInterval);
  wss.clients.forEach(c => {
    c.send(JSON.stringify({ type: 'notification', message: 'Server shutting down, please reconnect' }));
    c.close(1001, 'Server shutting down');
  });
  server.close(() => process.exit(0));
});

process.on('SIGINT', () => {
  clearInterval(pingInterval);
  server.close(() => process.exit(0));
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`[Notifier] :${PORT}`);
  connectRedis();
});
