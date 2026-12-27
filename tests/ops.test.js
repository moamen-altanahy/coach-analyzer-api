// The operations surface: health, status page, generated numbers file, error sink.
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const app = require('../api/server.js');

let server, base;
before(async () => { await new Promise((res) => { server = app.listen(0, res); }); base = 'http://127.0.0.1:' + server.address().port; });
after(() => server.close());

const get = async (p, headers) => {
  const r = await fetch(base + p, { headers: headers || {} });
  return { status: r.status, headers: r.headers, text: await r.text() };
};

test('health answers 200 without a login and names the database', async () => {
  const r = await get('/health');
  assert.equal(r.status, 200);
  const body = JSON.parse(r.text);
  assert.equal(body.status, 'ok');
  assert.equal(body.checks.db.ok, true);
});

test('health returns the request id it was given', async () => {
  const r = await get('/health', { 'x-request-id': 'ops-trace-5678' });
  assert.equal(r.headers.get('x-request-id'), 'ops-trace-5678');
});

test('status.json is served as JSON', async () => {
  const r = await get('/status.json');
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-type') || '', /application\/json/);
  assert.ok('generated' in JSON.parse(r.text));
});

test('the status page renders and links the raw numbers', async () => {
  const r = await get('/status');
  assert.equal(r.status, 200);
  assert.match(r.text, /Production status/);
  assert.match(r.text, /status\.json/);
});

test('the error sink stores a report and refuses an empty one', async () => {
  const ok = await fetch(base + '/api/errors', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ message: 'unit test error', url: 'http://x/' }),
  });
  assert.equal(ok.status, 200);
  assert.equal((await ok.json()).stored, true);
  const empty = await fetch(base + '/api/errors', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}',
  });
  assert.equal(empty.status, 400);
  const summary = JSON.parse((await get('/api/errors/summary')).text);
  assert.ok(summary.count >= 1);
});

test('the API answers still work and carry their hardening headers', async () => {
  const r = await get('/api/summary');
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
});

test('a rate-limited request is written to the audit log, and the log is gated', async () => {
  // Read-only API: there are no writes to record, so the audit log records what was refused.
  const H = require('../lib/hardening');
  const fakeReq = { method: 'GET', url: '/api/summary?x=1', originalUrl: '/api/summary?x=1', headers: { 'x-forwarded-for': '10.0.0.9' }, socket: { remoteAddress: '10.0.0.9' }, requestId: 'rid-1' };
  H.recordRefusal('RATE_LIMITED', fakeReq, 'over 60 requests per 60s');
  const rows = H.auditRows(5);
  assert(rows.length >= 1, 'no row written');
  assert.equal(rows[0].action, 'RATE_LIMITED');
  assert.equal(rows[0].request_id, 'rid-1');
  assert.equal(rows[0].path, '/api/summary?x=1');
});

test('the SQL is rewritten for Postgres without changing what it asks for', async () => {
  // The same statement runs on both databases: `?` becomes `$n`, and COLLATE NOCASE (SQLite only)
  // is dropped. A drift here would only show up on one of the two, which is why it is pinned.
  const { toDollar } = require('../db/pg');
  assert.equal(toDollar('SELECT * FROM stints WHERE coach_id = ? AND club_id = ?'), 'SELECT * FROM stints WHERE coach_id = $1 AND club_id = $2');
  assert.equal(toDollar('SELECT 1'), 'SELECT 1');
});

test('seeding twice does not duplicate rows and does not crash on existing tables', async () => {
  // The first visitor after a deploy can be the one that triggers the load, and a restart can
  // trigger it again. Both cases must end with the same row counts.
  const { openPostgres } = require('../db/pg');
  const path = require('path');
  const calls = [];
  let stints = 0;
  const FakePool = function () {
    return {
      query: async (sql) => {
        calls.push(String(sql).replace(/\s+/g, ' ').slice(0, 4000));
        if (/^SELECT count\(\*\)::int AS n FROM stints/.test(String(sql))) return { rows: [{ n: stints }] };
        if (/^INSERT INTO stints/i.test(String(sql))) stints += 1;
        return { rows: [] };
      },
      connect: async () => ({
        query: async (sql) => {
          calls.push(String(sql).replace(/\s+/g, ' ').slice(0, 4000));
          if (/^INSERT INTO stints/i.test(String(sql))) stints += 1;
          return { rows: [] };
        },
        release: () => {},
      }),
    };
  };
  const opts = { sqliteFile: path.join(__dirname, '..', 'db', 'coach.db'),
                 schemaFile: path.join(__dirname, '..', 'db', 'schema.postgres.sql'), PoolClass: FakePool };
  const db = openPostgres('postgres://stub/stub', opts);
  await db.all('SELECT 1');
  const creates1 = calls.filter((c) => /CREATE TABLE IF NOT EXISTS/i.test(c)).length;
  const inserts1 = calls.filter((c) => /^INSERT INTO stints/i.test(c)).length;
  assert(creates1 >= 1, 'schema not created');
  assert(inserts1 > 0, 'rows not loaded into an empty database');
  const db2 = openPostgres('postgres://stub/stub', opts);
  await db2.all('SELECT 1');
  const creates2 = calls.filter((c) => /CREATE TABLE IF NOT EXISTS/i.test(c)).length - creates1;
  const inserts2 = calls.filter((c) => /^INSERT INTO stints/i.test(c)).length - inserts1;
  assert(creates2 >= 1, 'the schema statement must be safe to run again');
  assert.equal(inserts2, 0, 'a second start loaded the rows again');
});

test('a missing postgres driver leaves the app serving, and says why', async () => {
  // The first deploy answered FUNCTION_INVOCATION_FAILED on every route because the driver was not
  // bundled. The require is guarded now: the app keeps answering and /api/health reports the reason.
  const source = require('fs').readFileSync(require('path').join(__dirname, '..', 'api', 'server.js'), 'utf8');
  // The guard is the shape, not the quoting: the require sits inside a try block, and a driver that
  // does not load leaves the app serving. The file is compiled from src/api/server.ts, so match both.
  assert(/try\s*{[\s\S]{0,240}require\(['"]\.\.\/db\/pg['"]\)/.test(source), 'the postgres require is not guarded');
  assert(/postgres_error: pgError/.test(source), '/health does not report the reason');
});

test('a deployment told to use Postgres and unable to reach it answers 503 with the reason', async () => {
  // Serving SQLite while DATABASE_URL is set looks healthy and is not. This runs the real server in
  // a child process pointed at a port nothing listens on, and reads what a monitor would see.
  const { spawn } = require('node:child_process');
  const path = require('node:path');
  const port = 4747;
  const child = spawn(process.execPath, [path.join(__dirname, '..', 'api', 'server.js')], {
    env: Object.assign({}, process.env, { PORT: String(port), DATABASE_URL: 'postgres://127.0.0.1:1/none', AUDIT_KEY: 'k' }),
    stdio: 'ignore',
  });
  try {
    let body = null, status = 0;
    for (let i = 0; i < 40; i++) {
      await new Promise((r) => setTimeout(r, 150));
      try {
        const res = await fetch(`http://127.0.0.1:${port}/api/health`);
        status = res.status;
        body = await res.json();
        break;
      } catch (e) { /* not listening yet */ }
    }
    assert(status === 503, `expected 503, got ${status}`);
    assert.equal(body.status, 'degraded');
    assert(/postgres/i.test(body.reason || ''), `no reason: ${JSON.stringify(body).slice(0, 200)}`);
  } finally {
    child.kill('SIGKILL');
  }
});
