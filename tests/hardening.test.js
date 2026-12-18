// Tests for the request plumbing: the headers every answer carries, the request id,
// the scoped CORS answer and the per-client request budget.
const { test, before, after } = require("node:test");
const assert = require("node:assert");

// The budget comes from the environment now, so the test sets the one it is about instead of
// inheriting whatever CI exports (CI raises it so the load test measures the real path).
process.env.RATE_LIMIT = "120";
const app = require("../api/server.js");

let server, base;
before(async () => {
  await new Promise((res) => { server = app.listen(0, res); });
  base = "http://127.0.0.1:" + server.address().port;
});
after(() => { server.close(); });

const call = async (path, opts) => {
  const r = await fetch(base + path, opts);
  const text = await r.text();
  let body = null;
  try { body = text ? JSON.parse(text) : null; } catch (e) { body = text; }
  return { status: r.status, headers: r.headers, body };
};

test("every answer carries the security headers and a request id", async () => {
  const { status, headers, body } = await call("/api/health");
  assert.equal(status, 200);
  assert.equal(headers.get("x-content-type-options"), "nosniff");
  assert.equal(headers.get("x-frame-options"), "DENY");
  assert.equal(headers.get("referrer-policy"), "no-referrer");
  assert.match(headers.get("strict-transport-security"), /max-age=/);
  assert.match(headers.get("content-security-policy"), /frame-ancestors 'none'/);
  assert.match(headers.get("x-request-id"), /^[0-9a-f]{32}$/);
  assert.equal(body.request_id, headers.get("x-request-id"));
});

test("an incoming request id is echoed back and a malformed one is replaced", async () => {
  const echoed = await call("/api/health", { headers: { "x-request-id": "abc-123-XYZ" } });
  assert.equal(echoed.headers.get("x-request-id"), "abc-123-XYZ");

  const replaced = await call("/api/health", { headers: { "x-request-id": "no way!" } });
  assert.notEqual(replaced.headers.get("x-request-id"), "no way!");
  assert.match(replaced.headers.get("x-request-id"), /^[0-9a-f]{32}$/);
});

test("its own origin is allowed and a foreign origin is not", async () => {
  const own = await call("/api/health", { headers: { origin: "https://coach-analyzer.vercel.app" } });
  assert.equal(own.headers.get("access-control-allow-origin"), "https://coach-analyzer.vercel.app");
  assert.equal(own.headers.get("vary"), "Origin");

  const foreign = await call("/api/health", { headers: { origin: "https://evil.example" } });
  assert.equal(foreign.headers.get("access-control-allow-origin"), null);
});

test("a preflight answer carries no body", async () => {
  const { status } = await call("/api/health", { method: "OPTIONS", headers: { origin: "https://coach-analyzer.vercel.app" } });
  assert.equal(status, 204);
});

test("?section= returns one part of the payload and refuses an unknown one", async () => {
  const whole = await call("/api/meta");
  const keys = Object.keys(whole.body);
  assert.ok(keys.length > 1, "meta should carry more than one section");

  const one = await call("/api/meta?section=" + keys[0]);
  assert.deepEqual(Object.keys(one.body), [keys[0]]);

  const bad = await call("/api/meta?section=nope");
  assert.equal(bad.status, 400);
  assert.match(String(bad.body.error), /unknown section/);
});

test("the summary screens are cacheable for a minute", async () => {
  const { headers } = await call("/api/summary");
  assert.match(headers.get("cache-control"), /max-age=60/);
});

test("an unknown API path answers JSON, not the page", async () => {
  const { status, body } = await call("/api/nope");
  assert.equal(status, 404);
  assert.match(String(body.error), /unknown endpoint/);
});

test("one client cannot exceed 120 requests a minute", async () => {
  const opts = { headers: { "x-forwarded-for": "203.0.113.77" } };
  const codes = [];
  for (let i = 0; i < 122; i += 1) {
    const { status } = await call("/api/health", opts);
    codes.push(status);
    if (status === 429) break;
  }
  assert.equal(codes[codes.length - 1], 429);
  const limited = await call("/api/health", opts);
  assert.equal(limited.status, 429);
  assert.ok(Number(limited.headers.get("retry-after")) > 0);
});
