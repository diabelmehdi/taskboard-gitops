'use strict';

const API = '/api';
const WS_URL = (location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/ws';

let incidents = [];
let dragId = null;
let ws = null;
let wsRetry = 0;
let timeline = [];

// ── API ──

async function api(method, path, body) {
  const opts = { method, headers: { 'Content-Type': 'application/json' } };
  if (body) opts.body = JSON.stringify(body);
  const res = await fetch(API + path, opts);
  if (!res.ok) throw new Error('API ' + res.status);
  return res.json();
}

// ── Load ──

async function refreshBoard() {
  try {
    const data = await api('GET', '/incidents');
    incidents = data.incidents || [];
    render();
    stats();
    toast('Board synced', 'ok');
  } catch (e) {
    toast('Load failed', 'err');
  }
}

async function checkAPI() {
  try {
    const data = await api('GET', '/healthz');
    document.getElementById('apiPill').textContent = 'API: ' + (data.status || 'ok');
  } catch {
    document.getElementById('apiPill').textContent = 'API: offline';
  }
}

// ── Render ──

function render() {
  const cols = { open: [], acknowledged: [], investigating: [], resolved: [] };
  incidents.forEach(function (i) {
    if (cols[i.status]) cols[i.status].push(i);
  });

  for (const [status, items] of Object.entries(cols)) {
    const el = document.getElementById('col-' + status);
    document.getElementById('cnt-' + status).textContent = items.length;

    if (!items.length) {
      el.innerHTML = '<div class="empty"><div class="ico">&#x1f50d;</div>No incidents</div>';
      continue;
    }

    el.innerHTML = items
      .sort(function (a, b) {
        const p = { critical: 0, high: 1, medium: 2, low: 3 };
        return (p[a.severity] || 9) - (p[b.severity] || 9);
      })
      .map(cardHTML)
      .join('');
  }
}

function cardHTML(i) {
  const tags = (i.tags || []).map(function (t) {
    return '<span class="tag">' + esc(t) + '</span>';
  }).join('');
  const ago = timeAgo(i.created_at);

  return '<div class="card sev-' + i.severity + '" draggable="true" data-id="' + i.id + '" ondragstart="dStart(event,\'' + i.id + '\')" ondragend="dEnd(event)">' +
    '<div class="card-top"><span class="card-id">INC-' + i.id.slice(0, 6).toUpperCase() + '</span><span class="sev-badge">' + esc(i.severity) + '</span></div>' +
    '<div class="card-title">' + esc(i.title) + '</div>' +
    (i.description ? '<div class="card-desc">' + esc(i.description) + '</div>' : '') +
    '<div class="card-meta">' + (i.service ? '<span class="tag" style="background:rgba(168,85,247,.08);color:var(--purple);border-color:rgba(168,85,247,.12)">' + esc(i.service) + '</span>' : '') + ' ' + tags + '</div>' +
    '<div class="card-foot">' +
    '<span class="card-time">' + ago + '</span>' +
    '<div class="card-actions">' +
    (i.status !== 'resolved' ? '<button class="card-btn ack" onclick="event.stopPropagation();ackIncident(\'' + i.id + '\')" title="Acknowledge">&#x2713;</button>' : '') +
    '<button class="card-btn" onclick="event.stopPropagation();deleteIncident(\'' + i.id + '\')" title="Delete">&#x2715;</button>' +
    '</div></div></div>';
}

function stats() {
  var open = 0, ack = 0, inv = 0, res = 0, crit = 0, high = 0;
  incidents.forEach(function (i) {
    if (i.status === 'open') open++;
    if (i.status === 'acknowledged') ack++;
    if (i.status === 'investigating') inv++;
    if (i.status === 'resolved') res++;
    if (i.severity === 'critical' && i.status !== 'resolved') crit++;
    if (i.severity === 'high' && i.status !== 'resolved') high++;
  });

  document.getElementById('sTotal').textContent = incidents.length;
  document.getElementById('sCrit').textContent = crit;
  document.getElementById('sHigh').textContent = high;
  document.getElementById('stOpen').textContent = open;
  document.getElementById('stAck').textContent = ack;
  document.getElementById('stInv').textContent = inv;
  document.getElementById('stRes').textContent = res;

  // MTTR calc
  var resolved = incidents.filter(function (i) {
    return i.status === 'resolved' && i.resolved_at && i.created_at;
  });
  if (resolved.length) {
    var avg = resolved.reduce(function (s, i) {
      return s + (new Date(i.resolved_at) - new Date(i.created_at));
    }, 0) / resolved.length;
    var mins = Math.round(avg / 60000);
    document.getElementById('sMttr').textContent = mins < 60 ? mins + 'm' : Math.round(mins / 60) + 'h';
  }
}

// ── Drag & Drop ──

function dStart(e, id) {
  dragId = id;
  e.target.classList.add('dragging');
  e.dataTransfer.effectAllowed = 'move';
}

function dEnd(e) {
  e.target.classList.remove('dragging');
  document.querySelectorAll('.col').forEach(function (c) {
    c.classList.remove('drag-over');
  });
}

function dOver(e) {
  e.preventDefault();
  e.currentTarget.classList.add('drag-over');
}

function dLeave(e) {
  e.currentTarget.classList.remove('drag-over');
}

async function dDrop(e, status) {
  e.preventDefault();
  e.currentTarget.classList.remove('drag-over');
  if (!dragId) return;

  try {
    var body = { status: status };
    if (status === 'resolved') body.resolved_at = new Date().toISOString();
    await api('PATCH', '/incidents/' + dragId, body);

    var inc = incidents.find(function (i) { return i.id === dragId; });
    if (inc) {
      inc.status = status;
      if (status === 'resolved') inc.resolved_at = body.resolved_at;
    }
    render();
    stats();
    addTimeline('status_change', 'Incident moved to ' + status, dragId);
  } catch {
    toast('Move failed', 'err');
  }
  dragId = null;
}

// ── Actions ──

async function createIncident() {
  var title = document.getElementById('iTitle').value.trim();
  if (!title) return toast('Title required', 'err');

  var data = {
    title: title,
    description: document.getElementById('iDesc').value.trim(),
    severity: document.getElementById('iSev').value,
    service: document.getElementById('iSvc').value,
    tags: document.getElementById('iTags').value.split(',').map(function (s) { return s.trim(); }).filter(Boolean),
    status: 'open'
  };

  try {
    var r = await api('POST', '/incidents', data);
    incidents.push(r.incident || Object.assign({}, data, { id: r.id || crypto.randomUUID(), created_at: new Date().toISOString() }));
    render();
    stats();
    closeModal();
    toast('Incident created', 'ok');
    addTimeline('created', data.severity.toUpperCase() + ': ' + title, r.id);
  } catch {
    toast('Create failed', 'err');
  }
}

async function ackIncident(id) {
  try {
    await api('PATCH', '/incidents/' + id, { status: 'acknowledged' });
    var inc = incidents.find(function (i) { return i.id === id; });
    if (inc) inc.status = 'acknowledged';
    render();
    stats();
    toast('Acknowledged', 'ok');
    addTimeline('ack', 'Incident acknowledged', id);
  } catch {
    toast('Ack failed', 'err');
  }
}

async function deleteIncident(id) {
  try {
    await api('DELETE', '/incidents/' + id);
    incidents = incidents.filter(function (i) { return i.id !== id; });
    render();
    stats();
    toast('Deleted', 'info');
  } catch {
    toast('Delete failed', 'err');
  }
}

// ── Timeline ──

function addTimeline(type, msg, incId) {
  timeline.unshift({ type: type, message: msg, incident_id: incId, time: new Date().toISOString() });
  if (timeline.length > 50) timeline.pop();
  renderTimeline();
}

function renderTimeline() {
  var el = document.getElementById('tlBody');
  el.innerHTML = timeline.map(function (t, i) {
    return '<div class="tl-item" style="animation-delay:' + (i * 0.03) + 's">' +
      '<div class="tl-dot ' + t.type + '"></div>' +
      '<div class="tl-body"><div class="tl-msg">' + esc(t.message) + '</div><div class="tl-time">' + timeAgo(t.time) + '</div></div>' +
      '</div>';
  }).join('') || '<div class="empty">No activity yet</div>';
}

function toggleTimeline() {
  document.getElementById('timeline').classList.toggle('open');
}

// ── Modal ──

function openModal() {
  document.getElementById('modalBg').classList.add('open');
  ['iTitle', 'iDesc', 'iTags'].forEach(function (id) {
    document.getElementById(id).value = '';
  });
  document.getElementById('iSev').value = 'medium';
  setTimeout(function () { document.getElementById('iTitle').focus(); }, 100);
}

function closeModal() {
  document.getElementById('modalBg').classList.remove('open');
}

function closeModalOut(e) {
  if (e.target === e.currentTarget) closeModal();
}

// ── WebSocket ──

function connectWS() {
  try {
    ws = new WebSocket(WS_URL);

    ws.onopen = function () {
      wsRetry = 0;
      document.getElementById('wsDot').classList.add('on');
      document.getElementById('wsLbl').textContent = 'live';
    };

    ws.onmessage = function (e) {
      try {
        var m = JSON.parse(e.data);
        if (m.type === 'incident_update') {
          refreshBoard();
          addTimeline(m.action || 'update', m.message || 'Incident updated', m.incident_id);
        }
        if (m.type === 'notification') {
          toast(m.message, 'info');
        }
      } catch (err) { /* ignore malformed messages */ }
    };

    ws.onclose = function () {
      document.getElementById('wsDot').classList.remove('on');
      document.getElementById('wsLbl').textContent = 'reconnecting...';
      var delay = Math.min(1000 * Math.pow(2, wsRetry++), 30000);
      setTimeout(connectWS, delay);
    };

    ws.onerror = function () { ws.close(); };
  } catch {
    setTimeout(connectWS, 5000);
  }
}

// ── Utils ──

function toast(msg, type) {
  type = type || 'info';
  var container = document.getElementById('toasts');
  var el = document.createElement('div');
  el.className = 'toast ' + type;
  el.textContent = msg;
  container.appendChild(el);
  setTimeout(function () {
    el.style.opacity = '0';
    setTimeout(function () { el.remove(); }, 300);
  }, 3500);
}

function esc(s) {
  var d = document.createElement('div');
  d.textContent = s;
  return d.innerHTML;
}

function timeAgo(t) {
  if (!t) return '--';
  var d = Date.now() - new Date(t).getTime();
  var m = Math.floor(d / 60000);
  if (m < 1) return 'just now';
  if (m < 60) return m + 'm ago';
  var h = Math.floor(m / 60);
  if (h < 24) return h + 'h ago';
  return Math.floor(h / 24) + 'd ago';
}

// ── Init ──

document.addEventListener('DOMContentLoaded', function () {
  refreshBoard();
  checkAPI();
  connectWS();
  setInterval(checkAPI, 30000);
});

document.addEventListener('keydown', function (e) {
  if (e.key === 'Escape') closeModal();
  if (e.key === 'Enter' && document.getElementById('modalBg').classList.contains('open')) createIncident();
});
