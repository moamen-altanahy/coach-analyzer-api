"use strict";
// Request plumbing for the API, in one place: the headers every answer carries, a
// request id that reaches the log and the client, a CORS answer scoped to the app
// itself, and a per-client request budget.

const crypto = require("crypto");

const SECURITY_HEADERS = {
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "no-referrer",
  "Permissions-Policy": "geolocation=(), camera=(), microphone=()",
  "Strict-Transport-Security": "max-age=31536000; includeSubDomains",
};

// The page ships its own inline styles and scripts, so it gets a policy that allows
// those and nothing from another host. JSON answers get the strict one.
const PAGE_CSP = "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";
const API_CSP = "default-src 'none'; frame-ancestors 'none'; base-uri 'none'";

function csp(policy) {
  return function contentSecurityPolicy(req, res, next) {
    res.setHeader("Content-Security-Policy", policy);
    next();
  };
}

// The page and the docs are served from this same deployment, so the API only answers
// its own origin, a local development server and the portfolio host.
const ALLOWED_ORIGIN = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$|^https:\/\/coach-analyzer\.vercel\.app$|^https:\/\/moamen-altanahy\.github\.io$/;

function requestId(req, res, next) {
  const given = req.headers["x-request-id"] || "";
  const rid = /^[A-Za-z0-9._-]{6,64}$/.test(String(given)) ? String(given) : crypto.randomBytes(16).toString("hex");
  req.requestId = rid;
  res.setHeader("X-Request-ID", rid);
  next();
}

function securityHeaders(req, res, next) {
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) res.setHeader(k, v);
  next();
}

function cors(req, res, next) {
  const origin = String(req.headers.origin || "");
  res.setHeader("Vary", "Origin");
  if (ALLOWED_ORIGIN.test(origin)) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Access-Control-Allow-Headers", "Content-Type, X-Request-ID");
    res.setHeader("Access-Control-Allow-Methods", "GET,OPTIONS");
  }
  if (req.method === "OPTIONS") return res.status(204).end();
  next();
}

function clientKey(req) {
  const fwd = req.headers["x-forwarded-for"];
  const first = typeof fwd === "string" ? fwd.split(",")[0].trim() : "";
  return first || (req.socket && req.socket.remoteAddress) || "unknown";
}

function WindowLimiter(limit, windowMs) {
  this.limit = limit;
  this.windowMs = windowMs;
  this.hits = new Map();
}

WindowLimiter.prototype.check = function check(key) {
  const now = Date.now();
  const entry = this.hits.get(key);
  if (!entry || now - entry.start >= this.windowMs) {
    this.hits.set(key, { start: now, count: 1 });
    return { ok: true, retryAfter: 0 };
  }
  if (entry.count >= this.limit) {
    return { ok: false, retryAfter: Math.ceil((this.windowMs - (now - entry.start)) / 1000) };
  }
  entry.count += 1;
  return { ok: true, retryAfter: 0 };
};

// ---------------------------------------------------------------------------
// Audit log for a read-only API
//
// Every route in this app is a GET, so there are no writes to record. What is worth recording is
// what the app refused and why: a rate-limited caller and a refused origin are the two events that
// say something happened without changing data. The log is a bounded ring plus a JSONL line, the
// same shape the other projects use, and it is readable at GET /api/audit behind AUDIT_KEY.
// ---------------------------------------------------------------------------
const AUDIT_FILE = process.env.AUDIT_FILE || "/tmp/coach-audit.jsonl";
const AUDIT_RING = [];
const AUDIT_MAX = 500;

function recordRefusal(action, req, reason) {
  const row = {
    ts: new Date().toISOString(),
    action,
    path: req.originalUrl || req.url || "",
    method: req.method || "",
    request_id: req.requestId || null,
    ip: (req.headers && (req.headers["x-forwarded-for"] || "").split(",")[0].trim()) || req.socket && req.socket.remoteAddress || null,
    reason: String(reason || "").slice(0, 200),
  };
  AUDIT_RING.push(row);
  if (AUDIT_RING.length > AUDIT_MAX) AUDIT_RING.shift();
  try { require("fs").appendFileSync(AUDIT_FILE, JSON.stringify(row) + "\n"); } catch (e) { /* a log that fails must not fail the request */ }
  return row;
}

function auditRows(limit) {
  const n = Math.max(1, Math.min(Number(limit) || 25, 100));
  return AUDIT_RING.slice(-n).reverse();
}

function limiter(limit, windowMs) {
  const window = new WindowLimiter(limit, windowMs);
  return function limitRequests(req, res, next) {
    const gate = window.check(clientKey(req));
    if (gate.ok) return next();
    recordRefusal("RATE_LIMITED", req, "over " + limit + " requests per " + Math.round(windowMs / 1000) + "s");
    res.setHeader("Retry-After", String(gate.retryAfter));
    res.status(429).json({ error: "too many requests, retry in " + gate.retryAfter + " seconds" });
  };
}

// ?section= returns one part of a payload instead of the whole of it.
function pickSection(data, section) {
  if (!section) return data;
  if (!Object.prototype.hasOwnProperty.call(data, section)) {
    const err = new Error("unknown section; available: " + Object.keys(data).sort().join(", "));
    err.status = 400;
    throw err;
  }
  return { [section]: data[section] };
}

module.exports = {
  requestId, securityHeaders, cors, csp, limiter, WindowLimiter, clientKey, pickSection,
  recordRefusal, auditRows,
  SECURITY_HEADERS, ALLOWED_ORIGIN, PAGE_CSP, API_CSP,
};
