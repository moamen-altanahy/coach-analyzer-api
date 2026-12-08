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

function limiter(limit, windowMs) {
  const window = new WindowLimiter(limit, windowMs);
  return function limitRequests(req, res, next) {
    const gate = window.check(clientKey(req));
    if (gate.ok) return next();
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
  SECURITY_HEADERS, ALLOWED_ORIGIN, PAGE_CSP, API_CSP,
};
