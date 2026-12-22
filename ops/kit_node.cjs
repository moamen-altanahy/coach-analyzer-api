// Production-standard pieces for a Node app: health, status page, JSON access log, error sink.
// Works for an Express app (installExpress) and for a plain http handler (handleRaw).
//
//   const kit = require('./ops/kit_node.cjs');
//   kit.installExpress(app, { appName: 'VAT Invoicing', dbCheck: () => pool.query('SELECT 1') });
//
// Routes added: GET /health, GET /status.json, GET /status, POST /api/errors, GET /api/errors/summary.
// Nothing here replaces the app's own security headers, limits or error handlers.
'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
// The portfolio's report pages read these public endpoints from the browser.
const ALLOW_ORIGIN = 'https://moamen-altanahy.github.io';
const DEFAULT_STATUS = process.env.STATUS_FILE || path.join(ROOT, 'status.json');
const DEFAULT_SECTIONS = path.join(ROOT, 'status-sections.json');
const DEFAULT_PAGE = path.join(__dirname, 'status.html');
const DEFAULT_ERRORS = process.env.ERROR_SINK_FILE || '/tmp/client-errors.jsonl';
const STARTED_AT = Date.now();

function commitId() {
  const env = process.env.VERCEL_GIT_COMMIT_SHA || process.env.GIT_COMMIT;
  if (env) return String(env).slice(0, 12);
  try {
    const p = require('node:path').join(__dirname, '..', 'COMMIT');
    return require('node:fs').readFileSync(p, 'utf8').trim().slice(0, 12);
  } catch (e) { return 'dev'; }
}

function log(level, msg, fields) {
  const line = JSON.stringify(Object.assign({ ts: new Date().toISOString(), level, msg }, fields || {}));
  process.stdout.write(line + '\n');
}

function newRequestId(req) {
  const incoming = String((req.headers && req.headers['x-request-id']) || '');
  return incoming && incoming.length <= 128 ? incoming : crypto.randomUUID();
}

function readBodyLimited(req, limit) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) { reject(Object.assign(new Error('body too large'), { status: 413 })); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

async function healthBody(opts) {
  const checks = {};
  for (const [name, fn] of [['db', opts.dbCheck], ['cache', opts.cacheCheck]]) {
    if (!fn) continue;
    const t = process.hrtime.bigint();
    try {
      await fn();
      checks[name] = { ok: true, ms: Number((process.hrtime.bigint() - t) / 1000000n) };
    } catch (e) {
      checks[name] = { ok: false, error: String(e && e.message || e).slice(0, 200), ms: Number((process.hrtime.bigint() - t) / 1000000n) };
    }
  }
  const ok = Object.values(checks).every((c) => c.ok);
  return {
    ok,
    body: {
      status: ok ? 'ok' : 'degraded',
      app: opts.appName || 'app',
      version: opts.version || process.env.APP_VERSION || '1.2.0',
      commit: commitId(),
      uptimeSeconds: Math.round((Date.now() - STARTED_AT) / 1000),
      checks,
    },
  };
}

async function freshStatusBody(o) {
  // The status page reads the branch at request time, so this endpoint must not answer with a
  // stale baked copy: anyone comparing the two would find a difference that is not real.
  const baked = statusBody(o.statusFile);
  let url = o.numbersUrl || null;
  if (!url) { try { url = JSON.parse(fs.readFileSync(DEFAULT_SECTIONS, 'utf8')).numbersUrl || null; } catch (e) { /* no config */ } }
  if (!url) return baked;
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 2000);
    const r = await fetch(url, { signal: ctrl.signal, cache: 'no-store' });
    clearTimeout(timer);
    if (!r.ok) return baked;
    const parsed = JSON.parse(await r.text());
    const body = parsed && parsed.ci && parsed.ci.tests ? parsed.ci : parsed;
    if (!body || !body.tests) return baked;
    return JSON.stringify(Object.assign({}, body, { source: 'branch' }));
  } catch (e) {
    return baked;  // the baked copy is the fallback, and it says which one answered
  }
}

function statusBody(file) {
  const target = file || DEFAULT_STATUS;
  try {
    return fs.readFileSync(target, 'utf8');
  } catch (e) {
    return JSON.stringify({ generated: false, note: 'written by CI' });
  }
}

function statusPage(file) {
  try {
    return fs.readFileSync(file || DEFAULT_PAGE, 'utf8');
  } catch (e) {
    return "<!doctype html><h1>Status</h1><p><a href='status.json'>status.json</a></p>";
  }
}

async function storeError(payload, requestId, file) {
  const message = String((payload && payload.message) || '').slice(0, 4000);
  if (!message) return false;
  const row = {
    ts: new Date().toISOString(),
    message,
    stack: String((payload && payload.stack) || '').slice(0, 4000),
    url: String((payload && payload.url) || '').slice(0, 500),
    userAgent: String((payload && payload.userAgent) || '').slice(0, 500),
    requestId,
  };
  try {
    fs.appendFileSync(file || DEFAULT_ERRORS, JSON.stringify(row) + '\n');
  } catch (e) {
    log('warn', 'error_sink_unwritable', { error: String(e && e.message || e).slice(0, 200) });
    return false;
  }
  log('warn', 'client_error', { message, url: row.url, requestId });
  return true;
}

function errorSummary(file) {
  const target = file || DEFAULT_ERRORS;
  let rows = [];
  try {
    rows = fs.readFileSync(target, 'utf8').split('\n').filter(Boolean).slice(-200).map((l) => {
      try { return JSON.parse(l); } catch (e) { return null; }
    }).filter(Boolean);
  } catch (e) { rows = []; }
  return { count: rows.length, recent: rows.slice(-5) };
}

function installExpress(app, opts) {
  const o = opts || {};
  if (typeof o.demoTxn === 'function') {
    app.post('/demo/rollback', async (req, res) => {
      try { res.json(await o.demoTxn()); }
      catch (e) { res.status(500).json({ error: String((e && e.message) || e) }); }
    });
  }
  // The limiter and the guard, registered where an Express app can actually reach them: the raw
  // handler's copies are never on an Express route, which left both answering the app's HTML at 200.
  app.get('/demo/limited', (req, res) => {
    const client = (req.socket && req.socket.remoteAddress) || 'unknown';
    const gate = demoGate(client);
    if (!gate.ok) {
      res.setHeader('Retry-After', String(gate.retryAfter));
      return res.status(429).set('Cache-Control', 'no-store')
        .json({ error: 'rate limited', budget: gate.budget + ' per minute', retryAfter: gate.retryAfter,
                note: 'the same limiter a real client hits, on a read-only route' });
    }
    return res.status(200).set('Cache-Control', 'no-store')
      .json({ ok: true, remaining: gate.remaining, budget: gate.budget + ' per minute' });
  });
  app.get('/demo/forbidden', (req, res) => {
    const role = String((req.headers && req.headers['x-demo-role']) || 'none');
    if (role !== 'admin') {
      return res.status(403).set('Cache-Control', 'no-store')
        .json({ error: 'this route requires the admin role', required: 'admin', given: role,
                note: 'the demo visitor holds no role, so the guard refuses before any work is done' });
    }
    return res.status(200).set('Cache-Control', 'no-store').json({ ok: true, role });
  });
  app.get('/demo/video', (req, res) => {
    const _p = require('node:path'); const _f = require('node:fs');
    const file = [_p.join(ROOT, 'docs', 'walkthrough-video.mp4'),
                  _p.join(ROOT, 'public', 'docs', 'walkthrough-video.mp4'),
                  _p.join(ROOT, '..', 'docs', 'walkthrough-video.mp4'),
                  _p.join(process.cwd(), 'docs', 'walkthrough-video.mp4')].find((c) => _f.existsSync(c));
    if (!file) {
      return res.status(404).set('Cache-Control', 'no-store')
        .json({ error: 'no recording for this project yet', expected: 'docs/walkthrough-video.mp4' });
    }
    res.setHeader('Content-Type', 'video/mp4');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    return _f.createReadStream(file).pipe(res);
  });
  // One JSON access-log line per request, carrying the request id the app already sets.
  // Latency and error counters, kept in a bounded ring so the numbers cost nothing to read and
  // nothing to keep. They are per process since it started: a serverless host runs several of them
  // and recycles them, so the response says so instead of implying a fleet-wide figure.
  const METRICS = { startedAt: new Date().toISOString(), latencies: [], errors: 0, requests: 0 };
  const pct = (sorted, p) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))] : null);

  app.use((req, res, next) => {
    const started = process.hrtime.bigint();
    res.on('finish', () => {
      const ms = Number((process.hrtime.bigint() - started) / 1000000n);
      METRICS.requests += 1;
      if (res.statusCode >= 500) METRICS.errors += 1;
      METRICS.latencies.push(ms);
      if (METRICS.latencies.length > 1000) METRICS.latencies.shift();
      log('info', 'request', {
        requestId: req.id || req.requestId || res.getHeader('X-Request-ID') || '',
        method: req.method,
        path: req.originalUrl || req.url,
        status: res.statusCode,
        ms: ms,
      });
    });
    next();
  });

  app.get('/api/metrics', (req, res) => {
    // Same shape on every project: what this process served, and how slow it was.
    const sorted = METRICS.latencies.slice().sort((a, b) => a - b);
    res.set('Cache-Control', 'no-store').json({
      process: { startedAt: METRICS.startedAt, uptimeSeconds: Math.round(process.uptime()) },
      requests: METRICS.requests,
      errors5xx: METRICS.errors,
      latencyMs: { p50: pct(sorted, 50), p95: pct(sorted, 95), p99: pct(sorted, 99), sample: sorted.length },
      note: 'per process since it started, not a fleet-wide figure: a serverless host runs several instances and recycles them',
    });
  });

  app.get('/health', async (req, res) => {
    const { ok, body } = await healthBody(o);
    body.requestId = req.id || req.requestId || '';
    res.status(ok ? 200 : 503).set('Cache-Control', 'no-store').json(body);
  });
  app.get('/status.json', async (req, res) => {
    const body = await freshStatusBody(o);
    res.set('Content-Type', 'application/json; charset=utf-8').set('Cache-Control', 'no-cache')
      .set('Access-Control-Allow-Origin', ALLOW_ORIGIN).send(body);
  });
  app.get('/status-sections.json', (req, res) => {
    let body = '{}';
    try { body = fs.readFileSync(DEFAULT_SECTIONS, 'utf8'); } catch (e) { /* pending is the default */ }
    res.set('Content-Type', 'application/json; charset=utf-8').set('Cache-Control', 'no-cache')
      .set('Access-Control-Allow-Origin', ALLOW_ORIGIN).send(body);
  });
  app.get('/status', (req, res) => {
    // The page ships its own inline script and styles, so it needs a policy that allows them.
    res.set('Content-Type', 'text/html; charset=utf-8')
      .set('Cache-Control', 'no-cache')
      .set('Content-Security-Policy', "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; frame-ancestors 'none'")
      .send(statusPage(o.statusPage));
  });
  app.post('/api/errors', async (req, res) => {
    // Not every app installs a JSON body parser, so read the stream when nothing parsed it.
    let payload = req.body;
    if (!payload || typeof payload !== 'object') {
      try {
        payload = JSON.parse((await readBodyLimited(req, 64 * 1024)) || '{}');
      } catch (e) {
        payload = {};
      }
    }
    const stored = await storeError(payload, req.id || '', o.errorsFile);
    res.status(stored ? 200 : 400).json({ stored });
  });
  app.get('/api/errors/summary', (req, res) => res.json(errorSummary(o.errorsFile)));
  return app;
}

// For a plain http handler (no Express): answers the operations routes and returns true when it did.
const _demoHits = new Map();
function demoGate(client) {
  const budget = Number(process.env.DEMO_LIMIT_BUDGET || 5);
  const windowMs = Number(process.env.DEMO_LIMIT_WINDOW || 60) * 1000;
  const now = Date.now();
  const hits = (_demoHits.get(client) || []).filter((t) => now - t < windowMs);
  if (hits.length >= budget) {
    _demoHits.set(client, hits);
    return { ok: false, retryAfter: Math.ceil((windowMs - (now - hits[0])) / 1000) + 1, budget };
  }
  hits.push(now);
  _demoHits.set(client, hits);
  return { ok: true, remaining: budget - hits.length, budget };
}

function demoLimited(req, res, send) {
  const client = (req.socket && req.socket.remoteAddress) || 'unknown';
  const gate = demoGate(client);
  if (!gate.ok) {
    res.setHeader('Retry-After', String(gate.retryAfter));
    return send(429, { error: 'rate limited', budget: gate.budget + ' per minute', retryAfter: gate.retryAfter,
      note: 'the same limiter a real client hits, on a read-only route' });
  }
  return send(200, { ok: true, remaining: gate.remaining, budget: gate.budget + ' per minute' });
}

function demoForbidden(req, res, send) {
  const role = (req.headers && (req.headers['x-demo-role'] || req.headers['X-Demo-Role'])) || 'none';
  if (role !== 'admin') {
    return send(403, { error: 'this route requires the admin role', required: 'admin', given: role,
      note: 'the demo visitor holds no role, so the guard refuses before any work is done' });
  }
  return send(200, { ok: true, role });
}

async function handleRaw(req, res, opts) {
  const o = opts || {};
  const url = new URL(req.url || '/', 'http://localhost');
  const send = (status, body, type) => {
    res.statusCode = status;
    res.setHeader('Content-Type', type || 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    // The same two headers the rest of the app sends: a browser must not sniff the type, and every
    // answer carries the id that ties it to its log line.
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Request-ID', rid);
    res.end(typeof body === 'string' ? body : JSON.stringify(body));
    return true;
  };
  // Reuse the request id the app already put on the answer, so one request has one id everywhere.
  const rid = o.requestId || (typeof res.getHeader === 'function' && res.getHeader('X-Request-ID')) || newRequestId(req);
  // /api/health and friends are the same answers, because some apps route everything under /api.
  const p = url.pathname.replace(/^\/api(?=\/)/, '') || '/';
  if (p === '/health') {
    const { ok, body } = await healthBody(o);
    body.request_id = rid;
    return send(ok ? 200 : 503, body);
  }
  if (p === '/demo/rollback') {
    if (typeof o.demoTxn !== 'function') return send(501, { error: 'this project has no rollback probe wired yet',
      note: 'the page only offers this button where the probe exists' });
    try { return send(200, await o.demoTxn()); }
    catch (e) { return send(500, { error: String((e && e.message) || e) }); }
  }
  if (p === '/demo/video') {
    // Served from the project's own docs/, and absent means a 404 with a reason, never HTML at 200.
    const _p = require('node:path'); const _f = require('node:fs');
    const file = [_p.join(ROOT, 'docs', 'walkthrough-video.mp4'),
                  _p.join(ROOT, 'public', 'docs', 'walkthrough-video.mp4'),
                  _p.join(ROOT, '..', 'docs', 'walkthrough-video.mp4'),
                  _p.join(process.cwd(), 'docs', 'walkthrough-video.mp4')].find((c) => _f.existsSync(c));
    if (!file) {
      return send(404, { error: 'no recording for this project yet', expected: 'docs/walkthrough-video.mp4' });
    }
    res.setHeader('Content-Type', 'video/mp4');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    return require('node:fs').createReadStream(file).pipe(res);
  }
  if (p === '/demo/limited') return demoLimited(req, res, send);
  if (p === '/demo/forbidden') return demoForbidden(req, res, send);
  if (p === '/status.json') {
    res.setHeader('Access-Control-Allow-Origin', ALLOW_ORIGIN);
    const body = await freshStatusBody(o);
    let parsed; try { parsed = JSON.parse(body); } catch (e) { parsed = { generated: false }; }
    return send(200, parsed);
  }
  if (p === '/status-sections.json') {
    res.setHeader('Access-Control-Allow-Origin', ALLOW_ORIGIN);
    let body = '{}';
    try { body = fs.readFileSync(DEFAULT_SECTIONS, 'utf8'); } catch (e) { /* pending is the default */ }
    return send(200, body);
  }
  if (p === '/status') {
    res.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; frame-ancestors 'none'");
    return send(200, statusPage(o.statusPage), 'text/html; charset=utf-8');
  }
  if (p === '/errors' && req.method === 'POST') {
    let payload = {};
    try {
      payload = typeof req.on === 'function' ? JSON.parse((await readBodyLimited(req, 32 * 1024)) || '{}') : {};
    } catch (e) { payload = {}; }
    const stored = await storeError(payload, rid, o.errorsFile);
    return send(stored ? 200 : 400, { stored });
  }
  if (p === '/errors/summary') return send(200, errorSummary(o.errorsFile));
  return false;
}

module.exports = { installExpress, handleRaw, healthBody, log, readBodyLimited, newRequestId, ROOT };
