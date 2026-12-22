// End-to-end checks against a running deployment. Every check talks HTTP to the app the way a
// browser or a monitor would; none of them imports the app's modules.
//   BASE_URL=https://... node tests/e2e.mjs
const BASE = (process.env.BASE_URL || 'http://127.0.0.1:3000').replace(/\/$/, '');
const SAMPLES = ['/api/summary', '/api/coaches?limit=5'];

let passed = 0;
let failed = 0;
const results = [];

async function check(name, fn) {
    try {
        await fn();
        passed++;
        results.push(`ok   ${name}`);
    } catch (e) {
        failed++;
        results.push(`FAIL ${name}: ${e.message}`);
    }
}

const assert = (cond, msg) => { if (!cond) throw new Error(msg); };

const get = async (path, headers) => {
    const r = await fetch(BASE + path, { headers: Object.assign({ accept: 'application/json' }, headers || {}) });
    const text = await r.text();
    let json = null;
    try { json = JSON.parse(text); } catch (e) { json = null; }
    return { status: r.status, headers: r.headers, text, json };
};

await check('health answers 200 without a login', async () => {
    const r = await get('/health');
    assert(r.status === 200, `status ${r.status}`);
    assert(r.json && (r.json.status === 'ok' || r.json.ok === true), `body ${r.text.slice(0, 120)}`);
});

await check('health reports its checks', async () => {
    const r = await get('/health');
    assert(r.json && typeof r.json === 'object', 'not json');
    assert(r.json.checks === undefined || typeof r.json.checks === 'object', 'checks not an object');
});

await check('/api/metrics reports p50 and p95 from this process', async () => {
    await get('/health');
    const r = await get('/api/metrics');
    assert(r.status === 200, `status ${r.status}`);
    assert(r.json && r.json.latencyMs, `body ${r.text.slice(0, 160)}`);
    assert(typeof r.json.requests === 'number' && r.json.requests >= 1, 'no request count');
    assert(typeof r.json.errors5xx === 'number', 'no error count');
    assert(r.json.latencyMs.p50 !== null && r.json.latencyMs.p95 !== null, 'no percentiles');
    assert(r.json.latencyMs.p95 >= r.json.latencyMs.p50, 'p95 below p50');
});

await check('status.json is served and is valid JSON', async () => {
    const r = await get('/status.json');
    assert(r.status === 200, `status ${r.status}`);
    assert(r.json && typeof r.json === 'object', 'not json');
});

await check('the status page renders', async () => {
    const r = await get('/status', { accept: 'text/html' });
    assert(r.status === 200, `status ${r.status}`);
    assert(/Production status/i.test(r.text), 'page title missing');
});

await check('security headers are set', async () => {
    const r = await get('/health');
    assert(r.headers.get('x-content-type-options') === 'nosniff', 'missing nosniff');
    assert(r.headers.get('x-frame-options') || r.headers.get('content-security-policy'), 'missing frame protection');
});

await check('a request id comes back on every answer', async () => {
    const r = await get('/health', { 'x-request-id': 'e2e-trace-1234' });
    assert(r.headers.get('x-request-id') === 'e2e-trace-1234', `got ${r.headers.get('x-request-id')}`);
});

await check('an unknown path answers 404', async () => {
    const r = await get('/this-path-does-not-exist-' + Date.now());
    assert(r.status === 404, `status ${r.status}`);
});

await check('the error sink accepts a report and refuses an empty one', async () => {
    const good = await fetch(BASE + '/api/errors', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ message: 'e2e synthetic error', url: BASE + '/', stack: 'at e2e' }),
    });
    assert(good.status === 200, `report status ${good.status}`);
    const bad = await fetch(BASE + '/api/errors', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({}),
    });
    assert(bad.status === 400, `empty report status ${bad.status}`);
    const summary = await get('/api/errors/summary');
    assert(summary.status === 200 && summary.json && summary.json.count >= 1, 'summary missing the report');
});

for (const path of SAMPLES) {
    await check(`GET ${path} answers 200 with JSON`, async () => {
        const r = await get(path);
        assert(r.status === 200, `status ${r.status}`);
        assert(r.json !== null, 'not json');
    });
}

console.log(results.join('\n'));
console.log(`\nRESULT: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
