"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
// Coach Analyzer API.
// Every route runs its own SQL against db/coach.db on every request. Nothing is
// read from analysis/output/stats.json any more: the database is the only source.
//
// Driver: node:sqlite (built into Node >= 22.5). On older Node the same code runs
// on better-sqlite3 (`npm i better-sqlite3`), which has an identical prepare/all/get
// API. The connection is opened read-only.
//
// SQL rules kept in this file:
//   * every value from the request is bound as a `?` parameter, never concatenated;
//   * ORDER BY only ever comes from the fixed whitelists below;
//   * the WHERE fragments that get joined are constant strings from this file.
const node_path_1 = __importDefault(require("node:path"));
const node_fs_1 = __importDefault(require("node:fs"));
const node_crypto_1 = __importDefault(require("node:crypto"));
const H = __importStar(require("../lib/hardening"));
// eslint-disable-next-line @typescript-eslint/no-var-requires
const express = require('express');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const kit = require('../ops/kit_node.cjs');
const APP_DIR = process.env.APP_ROOT
    ? node_path_1.default.join(process.env.APP_ROOT, 'api')
    : __dirname;
const DB_PATH = process.env.DB_PATH || node_path_1.default.join(APP_DIR, '..', 'db', 'coach.db');
function openDatabase(file) {
    if (!node_fs_1.default.existsSync(file)) {
        throw new Error('database not found at ' + file + ' (run: python3 scraper/scrape.py)');
    }
    try {
        const { DatabaseSync } = require(['node', 'sqlite'].join(':'));
        return { db: new DatabaseSync(file, { readOnly: true }), driver: 'node:sqlite' };
    }
    catch (err) {
        if (err.code !== 'ERR_UNKNOWN_BUILTIN_MODULE')
            throw err;
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const Database = require('better-sqlite3');
        return {
            db: new Database(file, { readonly: true, fileMustExist: true }),
            driver: 'better-sqlite3',
        };
    }
}
// Postgres when the deployment has a connection string, SQLite otherwise. Both expose the same two
// async helpers, so a route never knows which one answered.
// If Postgres is asked for but its driver cannot load, the app still serves from SQLite and says why
// in /health: a missing module must not take every route down.
let pgError = null;
let pgdb = null;
if (process.env.DATABASE_URL) {
    try {
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const pg = require('../db/pg');
        pgdb = pg.openPostgres(process.env.DATABASE_URL, {
            sqliteFile: DB_PATH,
            schemaFile: node_path_1.default.join(APP_DIR, '..', 'db', 'schema.postgres.sql'),
        });
    }
    catch (err) {
        pgError = String(err?.message || err).slice(0, 200);
        console.error('postgres requested but the driver did not load:', pgError);
    }
}
const opened = pgdb ? { db: null, driver: 'node:sqlite' } : openDatabase(DB_PATH);
const sqlite = opened.db;
const driver = pgdb ? 'postgres' : opened.driver;
// ---------------------------------------------------------------------------
// small query helpers
// ---------------------------------------------------------------------------
const statements = new Map();
function statement(sql) {
    let s = statements.get(sql);
    if (!s) {
        if (!sqlite)
            throw new Error('no sqlite database is open');
        s = sqlite.prepare(sql);
        statements.set(sql, s);
    }
    return s;
}
// SQLite orders text case-insensitively only when told to; Postgres has no COLLATE NOCASE, so the
// same ordering whitelists are written once and stripped on the way to Postgres.
const dialectSql = (sql) => pgdb ? String(sql).replace(/\s*COLLATE\s+NOCASE/gi, '') : sql;
const plain = (row) => {
    const out = {};
    for (const k in row)
        out[k] = row[k];
    return out;
};
const all = async (sql, ...params) => pgdb
    ? pgdb.all(dialectSql(sql), params)
    : statement(sql).all(...params).map(plain);
const get = async (sql, ...params) => {
    if (pgdb)
        return pgdb.get(dialectSql(sql), params);
    const r = statement(sql).get(...params);
    return r === undefined ? null : plain(r);
};
class HttpError extends Error {
    status;
    field;
    constructor(status, message, field) {
        super(message);
        this.status = status;
        this.field = field;
    }
}
function intParam(value, field, { def = null, min = null, max = null } = {}) {
    if (value === undefined || value === '')
        return def;
    if (typeof value !== 'string' || !/^-?\d+$/.test(value.trim())) {
        throw new HttpError(400, field + ' must be an integer', field);
    }
    const n = Number(value.trim());
    if (!Number.isSafeInteger(n))
        throw new HttpError(400, field + ' is out of range', field);
    if (min !== null && n < min)
        throw new HttpError(400, field + ' must be >= ' + min, field);
    if (max !== null && n > max)
        throw new HttpError(400, field + ' must be <= ' + max, field);
    return n;
}
function textParam(value, field, { max = 120, def = null } = {}) {
    if (value === undefined || value === '')
        return def;
    if (typeof value !== 'string') {
        throw new HttpError(400, field + ' must be a single string', field);
    }
    if (value.length > max) {
        throw new HttpError(400, field + ' must be at most ' + max + ' characters', field);
    }
    return value.trim();
}
// ORDER BY is never built from user input: the request only picks a key of this map.
function sortParam(value, field, whitelist) {
    const key = value === undefined || value === '' ? 'default' : value;
    if (typeof key !== 'string' || !Object.prototype.hasOwnProperty.call(whitelist, key)) {
        throw new HttpError(400, field + ' must be one of: ' + Object.keys(whitelist).join(', '), field);
    }
    return whitelist[key];
}
// LIKE metacharacters in a search term are treated as literal text.
const escapeLike = (s) => s.replace(/[\\%_]/g, (c) => '\\' + c);
// ---------------------------------------------------------------------------
// SQL shared by several routes (each still runs as its own query per request)
// ---------------------------------------------------------------------------
const MEDIAN_DAYS_ALL = `
  SELECT avg(duration_days) AS median_permanent_stint_days FROM (
    SELECT duration_days FROM stints WHERE is_caretaker = 0 ORDER BY duration_days
    LIMIT 2 - (SELECT count(*) FROM stints WHERE is_caretaker = 0) % 2
    OFFSET (SELECT (count(*) - 1) / 2 FROM stints WHERE is_caretaker = 0)
  )`;
const COACH_SORTS = {
    default: 'c.name COLLATE NOCASE ASC',
    name: 'c.name COLLATE NOCASE ASC',
    name_desc: 'c.name COLLATE NOCASE DESC',
    stints: 'stints DESC, clubs DESC, c.name COLLATE NOCASE',
    clubs: 'clubs DESC, stints DESC, c.name COLLATE NOCASE',
    total_days: 'total_days DESC, c.name COLLATE NOCASE',
    debut: 'first_start ASC, c.name COLLATE NOCASE',
    latest: 'last_start DESC, c.name COLLATE NOCASE',
};
const CLUB_SORTS = {
    default: 'coaches DESC, stints DESC, cl.name COLLATE NOCASE',
    coaches: 'coaches DESC, stints DESC, cl.name COLLATE NOCASE',
    stints: 'stints DESC, coaches DESC, cl.name COLLATE NOCASE',
    name: 'cl.name COLLATE NOCASE ASC',
    caretaker_share: 'caretaker_share_pct DESC, cl.name COLLATE NOCASE',
};
const STINT_SORTS = {
    default: 's.duration_days DESC, s.start_date DESC',
    duration: 's.duration_days DESC, s.id DESC',
    duration_asc: 's.duration_days ASC, s.id ASC',
    start_date: 's.start_date DESC, s.id DESC',
    start_date_asc: 's.start_date ASC, s.id ASC',
    coach: 'c.name COLLATE NOCASE ASC, s.start_date DESC',
    club: 'cl.name COLLATE NOCASE ASC, s.start_date DESC',
};
// ---------------------------------------------------------------------------
// /api/stats: the whole document, rebuilt from SQL (the page calls this one)
// ---------------------------------------------------------------------------
const statsQueries = {
    meta: async () => {
        const rows = await all('SELECT key, value FROM meta');
        const out = {};
        for (const r of rows)
            out[String(r.key)] = r.value;
        return out;
    },
    summary: async () => await get(`
    SELECT
      (SELECT count(*) FROM stints) AS stints,
      (SELECT count(*) FROM coaches) AS coaches,
      (SELECT count(*) FROM clubs) AS clubs,
      (SELECT count(*) FROM stints WHERE is_caretaker = 1) AS caretaker_stints,
      (SELECT count(*) FROM stints WHERE is_current = 1) AS current_stints,
      (SELECT count(*) FROM stints WHERE is_caretaker = 0) AS permanent_stints,
      (SELECT round(avg(duration_days), 1) FROM stints WHERE is_caretaker = 0) AS mean_permanent_stint_days,
      (${MEDIAN_DAYS_ALL}) AS median_permanent_stint_days,
      (SELECT min(start_date) FROM stints) AS earliest_stint_start,
      (SELECT max(start_date) FROM stints) AS latest_stint_start`),
    perCoach: async () => await all(`
    SELECT c.id AS coach_id, c.name AS coach,
           count(*) AS stints, count(DISTINCT s.club_id) AS clubs, sum(s.duration_days) AS total_days
    FROM stints s JOIN coaches c ON c.id = s.coach_id
    GROUP BY c.id`),
    clubsAll: async () => await all(`
    SELECT cl.id AS club_id, cl.name AS club, count(*) AS stints,
           count(DISTINCT s.coach_id) AS coaches, sum(s.is_caretaker) AS caretaker_stints,
           round(avg(CASE WHEN s.is_caretaker = 0 THEN s.duration_days END), 0) AS avg_permanent_stint_days
    FROM stints s JOIN clubs cl ON cl.id = s.club_id
    GROUP BY cl.id`),
    longest: async (n) => await all(`
    SELECT c.name AS coach, cl.name AS club, s.start_date, s.end_date, s.duration_days, s.is_current
    FROM stints s JOIN coaches c ON c.id = s.coach_id JOIN clubs cl ON cl.id = s.club_id
    WHERE s.is_caretaker = 0
    ORDER BY s.duration_days DESC, s.id DESC LIMIT ?`, n),
    shortest: async (n) => await all(`
    SELECT c.name AS coach, cl.name AS club, s.start_date, s.end_date, s.duration_days
    FROM stints s JOIN coaches c ON c.id = s.coach_id JOIN clubs cl ON cl.id = s.club_id
    WHERE s.is_caretaker = 0
    ORDER BY s.duration_days ASC, s.id ASC LIMIT ?`, n),
    byDecade: async () => await all(`
    WITH perm AS (
      SELECT (CAST(strftime('%Y', start_date) AS INTEGER) / 10) * 10 AS decade, duration_days,
             ROW_NUMBER() OVER (PARTITION BY (CAST(strftime('%Y', start_date) AS INTEGER) / 10) * 10
                                ORDER BY duration_days) AS rn,
             COUNT(*)     OVER (PARTITION BY (CAST(strftime('%Y', start_date) AS INTEGER) / 10) * 10) AS n
      FROM stints WHERE is_caretaker = 0
    ), med AS (
      SELECT decade, avg(duration_days) AS median_permanent_days
      FROM perm WHERE rn IN ((n + 1) / 2, (n + 2) / 2) GROUP BY decade
    ), started AS (
      SELECT (CAST(strftime('%Y', start_date) AS INTEGER) / 10) * 10 AS decade, count(*) AS stints_started
      FROM stints GROUP BY decade
    )
    SELECT started.decade, started.stints_started, med.median_permanent_days
    FROM started LEFT JOIN med ON med.decade = started.decade
    ORDER BY started.decade`),
    nationalities: async () => await all(`
    SELECT nationality, count(*) AS coaches FROM coaches
    WHERE nationality IS NOT NULL GROUP BY nationality
    ORDER BY coaches DESC, nationality LIMIT 10`),
    clubStability: async () => await all(`
    WITH agg AS (
      SELECT club_id, count(*) AS stints, count(DISTINCT coach_id) AS coaches, sum(is_caretaker) AS caretaker_stints,
             CAST(strftime('%Y', min(start_date)) AS INTEGER) AS first_season,
             CAST(strftime('%Y', max(start_date)) AS INTEGER) AS last_season
      FROM stints GROUP BY club_id
    ), perm AS (
      SELECT club_id, duration_days,
             ROW_NUMBER() OVER (PARTITION BY club_id ORDER BY duration_days) AS rn,
             COUNT(*)     OVER (PARTITION BY club_id) AS n
      FROM stints WHERE is_caretaker = 0
    ), med AS (
      SELECT club_id, avg(duration_days) AS median_permanent_stint_days
      FROM perm WHERE rn IN ((n + 1) / 2, (n + 2) / 2) GROUP BY club_id
    )
    SELECT cl.name AS club, agg.coaches,
           agg.last_season - agg.first_season + 1 AS seasons,
           round(CAST(agg.coaches AS REAL) / (agg.last_season - agg.first_season + 1), 2) AS coaches_per_season,
           med.median_permanent_stint_days,
           round(100.0 * agg.caretaker_stints / agg.stints, 1) AS caretaker_share_pct
    FROM agg JOIN clubs cl ON cl.id = agg.club_id LEFT JOIN med ON med.club_id = agg.club_id
    ORDER BY coaches_per_season DESC, club`),
    cohorts: async () => await all(`
    WITH firsts AS (
      SELECT coach_id, min(start_date) AS first_start FROM stints GROUP BY coach_id
    ), co AS (
      SELECT f.coach_id, (CAST(strftime('%Y', f.first_start) AS INTEGER) / 10) * 10 AS cohort,
             (SELECT sum(duration_days) FROM stints s WHERE s.coach_id = f.coach_id) AS total_days,
             (SELECT count(*)          FROM stints s WHERE s.coach_id = f.coach_id) AS n_stints,
             (SELECT max(is_current)   FROM stints s WHERE s.coach_id = f.coach_id) AS active
      FROM firsts f
    ), ranked AS (
      SELECT co.*, ROW_NUMBER() OVER (PARTITION BY cohort ORDER BY total_days) AS rn,
             COUNT(*)     OVER (PARTITION BY cohort) AS n FROM co
    ), med AS (
      SELECT cohort, avg(total_days) AS median_total_days
      FROM ranked WHERE rn IN ((n + 1) / 2, (n + 2) / 2) GROUP BY cohort
    )
    SELECT co.cohort, count(*) AS coaches, med.median_total_days,
           round(100.0 * sum(CASE WHEN co.n_stints = 1 THEN 1 ELSE 0 END) / count(*), 1) AS one_stint_share_pct,
           round(100.0 * sum(co.active) / count(*), 1) AS still_active_share_pct
    FROM co JOIN med ON med.cohort = co.cohort
    GROUP BY co.cohort ORDER BY co.cohort`),
    perYear: async () => await all(`
    SELECT CAST(strftime('%Y', start_date) AS INTEGER) AS year, count(*) AS appointments, sum(is_caretaker) AS caretakers
    FROM stints GROUP BY year ORDER BY year`),
};
async function statsDocument() {
    const perCoach = await statsQueries.perCoach();
    const clubs = await statsQueries.clubsAll();
    const byStints = [...perCoach].sort((a, b) => Number(b.stints) - Number(a.stints) || Number(b.clubs) - Number(a.clubs));
    const byClubs = [...perCoach].sort((a, b) => Number(b.clubs) - Number(a.clubs) || Number(b.stints) - Number(a.stints));
    const clubsByCoaches = [...clubs].sort((a, b) => Number(b.coaches) - Number(a.coaches) || Number(b.stints) - Number(a.stints));
    return {
        meta: await statsQueries.meta(),
        summary: await statsQueries.summary(),
        most_stints_per_coach: byStints.slice(0, 10),
        most_clubs_per_coach: byClubs.slice(0, 10),
        longest_stints: await statsQueries.longest(10),
        shortest_permanent_stints: await statsQueries.shortest(10),
        clubs_most_coaches: clubsByCoaches.slice(0, 10),
        clubs_all: clubsByCoaches,
        by_decade: await statsQueries.byDecade(),
        coach_nationalities: await statsQueries.nationalities(),
        club_stability: await statsQueries.clubStability(),
        coach_cohorts: await statsQueries.cohorts(),
        appointments_per_year: await statsQueries.perYear(),
    };
}
// ---------------------------------------------------------------------------
// routes
// ---------------------------------------------------------------------------
const app = express();
app.disable('x-powered-by');
app.use(H.requestId);
app.use(H.securityHeaders);
app.use(H.csp(H.PAGE_CSP));
app.use('/api', H.csp(H.API_CSP));
app.use(H.cors);
// One client cannot hammer the database: 120 requests a minute, then a Retry-After.
app.use('/api', H.limiter(Number(process.env.RATE_LIMIT || 120), 60 * 1000));
// A deployment that was told to use Postgres and cannot must say so with a failing status: serving
// SQLite while DATABASE_URL is set looks healthy on the page and is not. SQLite alone (no
// DATABASE_URL) is the honest local case and stays 200.
function postgresTrouble() {
    if (!process.env.DATABASE_URL)
        return null;
    if (pgError)
        return 'DATABASE_URL is set but the driver did not load: ' + pgError;
    if (!pgdb)
        return 'DATABASE_URL is set but no Postgres connection was opened';
    return null;
}
// Operations surface (ops/kit_node.cjs): /health, /status, /status.json and the error sink.
// Mounted before the /api 404 so /api/errors is answered here.
kit.installExpress(app, {
    appName: 'Coach Analyzer',
    dbCheck: async () => {
        const trouble = postgresTrouble();
        if (trouble)
            throw new Error(trouble);
        await get('SELECT 1 AS x');
    },
    statusFile: node_path_1.default.join(APP_DIR, '..', 'status.json'),
});
const route = (handler) => async (req, res) => {
    try {
        await handler(req, res);
    }
    catch (err) {
        const e = err;
        if (err instanceof HttpError || (e && e.status !== undefined && e.status >= 400 && e.status < 500)) {
            res.status(Number(e.status)).json({ error: e.message, field: e.field });
            return;
        }
        console.error('[' + req.requestId + '] 500 on ' + req.method + ' ' + req.originalUrl, err);
        res.status(500).json({ error: 'internal error (request ' + req.requestId + ')' });
    }
};
// The audit log for a read-only API: the requests that were refused, and why. Gated by AUDIT_KEY
// like the other projects; with no key configured it answers 503 rather than going public.
app.get('/api/audit', route(async (req, res) => {
    const key = process.env.AUDIT_KEY;
    if (!key) {
        res.status(503).json({
            error: 'the audit log is not exposed: AUDIT_KEY is not configured on this deployment',
        });
        return;
    }
    const sent = String(req.headers['x-audit-key'] || '');
    const a = Buffer.from(sent);
    const b = Buffer.from(key);
    if (a.length !== b.length || !node_crypto_1.default.timingSafeEqual(a, b)) {
        res.status(401).json({ error: 'audit log requires the x-audit-key header' });
        return;
    }
    const rows = H.auditRows((req.query || {}).limit);
    res.set('Cache-Control', 'no-store').json({
        count: rows.length,
        rows,
        note: 'every route is a GET, so this records refusals (rate limit, refused origin) rather than changes',
    });
}));
app.get('/api/health', route(async (req, res) => {
    const trouble = postgresTrouble();
    if (trouble) {
        res.status(503).json({
            status: 'degraded',
            commit: String(process.env.VERCEL_GIT_COMMIT_SHA || process.env.GIT_COMMIT || 'dev').slice(0, 12),
            request_id: req.requestId,
            driver,
            database: 'sqlite fallback',
            reason: trouble,
            counts: null,
        });
        return;
    }
    let counts;
    try {
        counts = await get(`SELECT (SELECT count(*) FROM stints) AS stints,
                             (SELECT count(*) FROM coaches) AS coaches,
                             (SELECT count(*) FROM clubs)  AS clubs`);
    }
    catch (err) {
        // Postgres is configured but did not answer: that is a failing health check with a reason, not a
        // generic 500 and not a quiet fallback.
        res.status(503).json({
            status: 'degraded',
            commit: String(process.env.VERCEL_GIT_COMMIT_SHA || process.env.GIT_COMMIT || 'dev').slice(0, 12),
            request_id: req.requestId,
            driver,
            reason: 'postgres did not answer: ' + String(err?.message || err).slice(0, 160),
            counts: null,
        });
        return;
    }
    res.json({
        status: 'ok',
        // Which build answered, so a deployed page can be tied to a commit.
        commit: String(process.env.VERCEL_GIT_COMMIT_SHA || process.env.GIT_COMMIT || 'dev').slice(0, 12),
        request_id: req.requestId,
        driver,
        database: pgdb ? 'postgres' : node_path_1.default.relative(node_path_1.default.join(APP_DIR, '..'), DB_PATH),
        sqlite_version: pgdb ? null : (await get('SELECT sqlite_version() AS v'))?.v,
        counts,
        postgres_error: pgError,
    });
}));
const cacheable = 'public, max-age=60, stale-while-revalidate=300';
app.get('/api/meta', route(async (req, res) => {
    res.set('Cache-Control', cacheable);
    res.json(H.pickSection(await statsQueries.meta(), (req.query || {}).section));
}));
app.get('/api/summary', route(async (req, res) => {
    res.set('Cache-Control', cacheable);
    res.json(H.pickSection((await statsQueries.summary()) || {}, (req.query || {}).section));
}));
// GET /api/coaches?q=&limit=&offset=&sort=
app.get('/api/coaches', route(async (req, res) => {
    const query = req.query || {};
    const q = textParam(query.q, 'q', { max: 80 });
    const limit = intParam(query.limit, 'limit', { def: 25, min: 1, max: 200 });
    const offset = intParam(query.offset, 'offset', { def: 0, min: 0 });
    const orderBy = sortParam(query.sort, 'sort', COACH_SORTS);
    const where = q === null ? '' : "WHERE c.name LIKE ? ESCAPE '\\'";
    const filter = q === null ? [] : ['%' + escapeLike(q) + '%'];
    const totalRow = await get('SELECT count(*) AS total FROM coaches c ' + where, ...filter);
    const coaches = await all(`
    SELECT c.id, c.name, c.nationality,
           count(s.id) AS stints, count(DISTINCT s.club_id) AS clubs, sum(s.duration_days) AS total_days,
           min(s.start_date) AS first_start, max(s.start_date) AS last_start
    FROM coaches c JOIN stints s ON s.coach_id = c.id
    ${where}
    GROUP BY c.id
    ORDER BY ${orderBy}
    LIMIT ? OFFSET ?`, ...filter, limit, offset);
    res.json({ total: totalRow?.total, limit, offset, count: coaches.length, coaches });
}));
// GET /api/coaches/:id  -> coach + his stints joined with clubs
app.get('/api/coaches/:id', route(async (req, res) => {
    const id = intParam((req.params || {}).id, 'id', { min: 1 });
    const coach = await get('SELECT id, name, nationality, wiki_url FROM coaches WHERE id = ?', id);
    if (!coach)
        throw new HttpError(404, 'coach ' + id + ' not found');
    const totals = await get(`
    SELECT count(*) AS stints, count(DISTINCT club_id) AS clubs, sum(duration_days) AS total_days,
           sum(is_caretaker) AS caretaker_stints, sum(1 - is_caretaker) AS permanent_stints,
           max(duration_days) AS longest_stint_days
    FROM stints WHERE coach_id = ?`, id);
    const stints = await all(`
    SELECT s.id, cl.id AS club_id, cl.name AS club, s.start_date, s.end_date,
           s.duration_days, s.is_caretaker, s.is_current
    FROM stints s JOIN clubs cl ON cl.id = s.club_id
    WHERE s.coach_id = ?
    ORDER BY s.start_date ASC, s.id ASC`, id);
    res.json({ ...coach, totals, stints });
}));
// GET /api/clubs?sort=coaches&limit=&offset=
app.get('/api/clubs', route(async (req, res) => {
    const query = req.query || {};
    const limit = intParam(query.limit, 'limit', { def: 25, min: 1, max: 200 });
    const offset = intParam(query.offset, 'offset', { def: 0, min: 0 });
    const orderBy = sortParam(query.sort, 'sort', CLUB_SORTS);
    const totalRow = await get('SELECT count(*) AS total FROM clubs');
    const clubs = await all(`
    SELECT cl.id, cl.name, count(*) AS stints, count(DISTINCT s.coach_id) AS coaches,
           sum(s.is_caretaker) AS caretaker_stints,
           round(avg(CASE WHEN s.is_caretaker = 0 THEN s.duration_days END), 0) AS avg_permanent_stint_days,
           round(100.0 * sum(s.is_caretaker) / count(*), 1) AS caretaker_share_pct
    FROM clubs cl JOIN stints s ON s.club_id = cl.id
    GROUP BY cl.id
    ORDER BY ${orderBy}
    LIMIT ? OFFSET ?`, limit, offset);
    res.json({ total: totalRow?.total, limit, offset, count: clubs.length, clubs });
}));
// GET /api/clubs/:name -> club + the coaches who managed it
app.get('/api/clubs/:name', route(async (req, res) => {
    const name = textParam((req.params || {}).name, 'name', { max: 80 });
    if (name === null)
        throw new HttpError(400, 'name is required', 'name');
    const club = await get('SELECT id, name, wiki_url FROM clubs WHERE name = ? COLLATE NOCASE', name);
    if (!club)
        throw new HttpError(404, 'club ' + JSON.stringify(name) + ' not found');
    const totals = await get(`
    SELECT count(*) AS stints, count(DISTINCT coach_id) AS coaches, sum(is_caretaker) AS caretaker_stints,
           round(avg(CASE WHEN is_caretaker = 0 THEN duration_days END), 0) AS avg_permanent_stint_days,
           min(start_date) AS first_stint_start, max(start_date) AS latest_stint_start,
           CAST(strftime('%Y', min(start_date)) AS INTEGER) AS first_season,
           CAST(strftime('%Y', max(start_date)) AS INTEGER) AS last_season
    FROM stints WHERE club_id = ?`, club.id);
    const median = await get(`
    SELECT avg(duration_days) AS median_permanent_stint_days FROM (
      SELECT duration_days FROM stints WHERE club_id = ? AND is_caretaker = 0 ORDER BY duration_days
      LIMIT 2 - (SELECT count(*) FROM stints WHERE club_id = ? AND is_caretaker = 0) % 2
      OFFSET (SELECT (count(*) - 1) / 2 FROM stints WHERE club_id = ? AND is_caretaker = 0)
    )`, club.id, club.id, club.id);
    const coaches = await all(`
    SELECT c.id, c.name, c.nationality, count(*) AS stints, sum(s.duration_days) AS total_days,
           sum(s.is_caretaker) AS caretaker_stints,
           min(s.start_date) AS first_start, max(s.start_date) AS last_start
    FROM stints s JOIN coaches c ON c.id = s.coach_id
    WHERE s.club_id = ?
    GROUP BY c.id
    ORDER BY first_start ASC, c.name COLLATE NOCASE`, club.id);
    res.json({ ...club, ...totals, ...median, coach_count: coaches.length, coaches });
}));
// GET /api/stints?club=&min_days=&caretaker=&limit=&offset=&sort=
app.get('/api/stints', route(async (req, res) => {
    const query = req.query || {};
    const club = textParam(query.club, 'club', { max: 80 });
    const minDays = intParam(query.min_days, 'min_days', { min: 0 });
    const caretaker = intParam(query.caretaker, 'caretaker', { min: 0, max: 1 });
    const limit = intParam(query.limit, 'limit', { def: 25, min: 1, max: 200 });
    const offset = intParam(query.offset, 'offset', { def: 0, min: 0 });
    const orderBy = sortParam(query.sort, 'sort', STINT_SORTS);
    // Constant WHERE fragments; the values themselves are always bound.
    const where = [];
    const params = [];
    if (club !== null) {
        where.push('cl.name = ? COLLATE NOCASE');
        params.push(club);
    }
    if (minDays !== null) {
        where.push('s.duration_days >= ?');
        params.push(minDays);
    }
    if (caretaker !== null) {
        where.push('s.is_caretaker = ?');
        params.push(caretaker);
    }
    const whereSql = where.length ? 'WHERE ' + where.join(' AND ') : '';
    const totalRow = await get(`
    SELECT count(*) AS total FROM stints s
    JOIN coaches c ON c.id = s.coach_id JOIN clubs cl ON cl.id = s.club_id
    ${whereSql}`, ...params);
    const stints = await all(`
    SELECT s.id, c.id AS coach_id, c.name AS coach, cl.id AS club_id, cl.name AS club,
           s.start_date, s.end_date, s.duration_days, s.is_caretaker, s.is_current
    FROM stints s JOIN coaches c ON c.id = s.coach_id JOIN clubs cl ON cl.id = s.club_id
    ${whereSql}
    ORDER BY ${orderBy}
    LIMIT ? OFFSET ?`, ...params, limit, offset);
    res.json({
        total: totalRow?.total,
        limit,
        offset,
        count: stints.length,
        filters: { club, min_days: minDays, caretaker },
        stints,
    });
}));
// whole document, computed by the queries above (keeps web/index.html working)
app.get('/api/stats', route(async (req, res) => {
    res.set('Cache-Control', cacheable);
    res.json(H.pickSection(await statsDocument(), (req.query || {}).section));
}));
// ---------------------------------------------------------------------------
// /docs: Swagger UI generated from api/openapi.json (build: node scripts/build-openapi.js)
// ---------------------------------------------------------------------------
const swaggerDist = node_path_1.default.dirname(require.resolve('swagger-ui-dist/package.json'));
app.get('/openapi.json', (_req, res) => res.sendFile(node_path_1.default.join(APP_DIR, 'openapi.json')));
app.get(['/docs', '/docs/'], (_req, res) => res.sendFile(node_path_1.default.join(APP_DIR, 'docs.html')));
app.use('/docs', express.static(swaggerDist, { index: false }));
app.use('/api', (req, res) => res.status(404).json({ error: 'unknown endpoint: ' + req.method + ' ' + req.path }));
app.use(express.static(node_path_1.default.join(APP_DIR, '..', 'web')));
const port = process.env.PORT || 3000;
if (require.main === module) {
    app.listen(port, () => {
        console.log('API on http://localhost:' + port + '  (driver ' + driver + ', db ' + DB_PATH + ')');
    });
}
module.exports = app;
