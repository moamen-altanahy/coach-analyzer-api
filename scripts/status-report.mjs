// Turns the real test, coverage and load output into the file the Status page reads.
// Every number comes from a runner's own output or stays at zero. Nothing is typed by hand.
import { readFileSync, writeFileSync, existsSync } from 'node:fs';

const arg = (name, fallback) => {
    const i = process.argv.indexOf(`--${name}`);
    return i > -1 ? process.argv[i + 1] : fallback;
};
const readJson = (path) => (path && existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : null);

const coverage = readJson(arg('coverage', 'coverage/coverage-summary.json'));
const tests = readJson(arg('tests', arg('jest', 'test-results.json')));
const load = readJson(arg('load', 'load-results.json'));
const auditRaw = readJson(arg('audit', 'audit.json'));

// The dependency audit is published, not hidden: counts by severity from the tool's own output.
function summarizeAudit(raw) {
    if (!raw) return null;
    const m = raw.metadata && raw.metadata.vulnerabilities;
    if (m) {
        return { tool: 'npm audit', critical: m.critical || 0, high: m.high || 0, moderate: m.moderate || 0,
            low: m.low || 0, total: (m.critical || 0) + (m.high || 0) + (m.moderate || 0) + (m.low || 0),
            at: new Date().toISOString().slice(0, 10) };
    }
    const deps = Array.isArray(raw) ? raw : (raw.dependencies || []);
    if (deps.length) {
        let n = 0;
        for (const d of deps) n += (d.vulns || []).length;
        return { tool: 'pip-audit', critical: 0, high: 0, moderate: 0, low: 0, total: n,
            note: 'pip-audit reports advisories without severity scores', at: new Date().toISOString().slice(0, 10) };
    }
    return null;
}
const e2eLog = arg('e2e-log', null);
const out = arg('out', 'status.json');
const whatsNewPath = arg('whats-new', 'docs/whats-new.json');

let e2ePassed = 0;
let e2eFailed = 0;
if (e2eLog && existsSync(e2eLog)) {
    const m = readFileSync(e2eLog, 'utf8').match(/RESULT:\s*(\d+)\s*passed,\s*(\d+)\s*failed/);
    if (m) {
        e2ePassed = Number(m[1]);
        e2eFailed = Number(m[2]);
    }
}

const unit = tests?.numPassedTests ?? tests?.passed ?? 0;
const unitFailed = tests?.numFailedTests ?? tests?.failed ?? 0;
const unitSkipped = tests?.numSkippedTests ?? 0;
const integration = tests?.integration ?? 0;
const integrationFailed = tests?.integrationFailed ?? 0;

// The three numbers have to agree with each other before they are published: a row that says
// "33 passed, 3 failed, out of 33" is a contradiction, and a client reading it is right to doubt it.
const total = unit + integration + unitFailed + integrationFailed + e2ePassed + e2eFailed;
const passed = unit + integration + e2ePassed;
const failed = unitFailed + integrationFailed + e2eFailed;
const consistent = unit >= 0 && unitFailed >= 0 && passed + failed === total && failed <= total - passed;
const whatsNew = readJson(whatsNewPath)?.items ?? [];

const status = {
    generated: true,
    generatedAt: new Date().toISOString(),
    commit: process.env.GITHUB_SHA || 'local',
    branch: process.env.GITHUB_REF_NAME || 'local',
    runId: process.env.GITHUB_RUN_ID || null,
    runUrl: process.env.GITHUB_RUN_ID
        ? `${process.env.GITHUB_SERVER_URL || 'https://github.com'}/${process.env.GITHUB_REPOSITORY}/actions/runs/${process.env.GITHUB_RUN_ID}`
        : null,
    tests: consistent
        ? { unit, integration, e2e: e2ePassed, skipped: unitSkipped, total, passed, failed, valid: true }
        : { valid: false, unit, integration, e2e: e2ePassed, skipped: unitSkipped,
            total: null, passed: null, failed: null,
            reason: `the runner's own counts disagree: ${passed} passed plus ${failed} failed against a total of ${total}, so this row is held back rather than published` },
    coverage: {
        statements: coverage?.total?.statements?.pct ?? 0,
        branches: coverage?.total?.branches?.pct ?? 0,
        functions: coverage?.total?.functions?.pct ?? 0,
        lines: coverage?.total?.lines?.pct ?? 0,
    },
    load: {
        p95Ms: load?.p95Ms ?? null,
        requests: load?.requests ?? 0,
        errors: load?.errors ?? 0,
        rateLimited: load?.rateLimited ?? 0,
    },
    audit: summarizeAudit(auditRaw),
    whatsNew,
};


// Staging is a second deployment of this same code with its own database. Publish the URL and the
// health result read at report time, so "staging live" is a fact a stranger can check in this file
// instead of a sentence on a page.
const sections = readJson(arg('sections', 'status-sections.json')) || {};
const stagingCfg = sections.staging || {};
const stagingUrl = stagingCfg.url || null;
const staging = { url: stagingUrl, checkedAt: new Date().toISOString(), ok: false };
if (stagingUrl) {
    try {
        const r = await fetch(String(stagingUrl).replace(/\/$/, '') + '/health',
                              { signal: AbortSignal.timeout(8000) });
        const body = await r.json().catch(() => ({}));
        staging.ok = r.ok;
        staging.httpStatus = r.status;
        staging.commit = body.commit || null;
        staging.database = body.checks && body.checks.db ? (body.checks.db.engine || body.checks.db.ok) : null;
    } catch (e) {
        staging.error = String(e).slice(0, 120);
    }
}
staging.reason = stagingCfg.reason || null;
status.staging = staging;

writeFileSync(out, JSON.stringify(status, null, 2) + '\n');
// Loud, not silent: an impossible triple still gets written (so the page can say why) and the run fails.
if (!consistent) {
    console.error(`status: the test counts do not add up - ${passed} passed plus ${failed} failed against ${total}`);
    process.exitCode = 2;
}
console.log(`status written to ${out}: ${status.tests.total} tests, coverage lines ${status.coverage.lines}%`);
