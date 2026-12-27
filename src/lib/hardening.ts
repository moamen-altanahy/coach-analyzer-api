// Request plumbing for the API, in one place: the headers every answer carries, a
// request id that reaches the log and the client, a CORS answer scoped to the app
// itself, and a per-client request budget.
import crypto from 'node:crypto';
import fs from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';

// Express adds these to the request and the response. They are declared here so the
// middleware is typed without pulling the framework's types into every module.
export interface ApiRequest extends IncomingMessage {
  originalUrl?: string;
  url: string;
  method: string;
  headers: Record<string, string | string[] | undefined>;
  requestId?: string;
  query?: Record<string, unknown>;
  params?: Record<string, string>;
  path?: string;
}

export interface ApiResponse extends ServerResponse {
  setHeader(name: string, value: string | number): this;
  status(code: number): ApiResponse;
  set(name: string, value: string): ApiResponse;
  json(body: unknown): ApiResponse;
  sendFile(file: string): ApiResponse;
  end(cb?: () => void): this;
}

export type Next = (err?: unknown) => void;
export type Middleware = (req: ApiRequest, res: ApiResponse, next: Next) => void;

export const SECURITY_HEADERS: Record<string, string> = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Permissions-Policy': 'geolocation=(), camera=(), microphone=()',
  'Strict-Transport-Security': 'max-age=31536000; includeSubDomains',
};

// The page ships its own inline styles and scripts, so it gets a policy that allows
// those and nothing from another host. JSON answers get the strict one.
export const PAGE_CSP =
  "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";
export const API_CSP = "default-src 'none'; frame-ancestors 'none'; base-uri 'none'";

export function csp(policy: string): Middleware {
  return function contentSecurityPolicy(_req, res, next) {
    res.setHeader('Content-Security-Policy', policy);
    next();
  };
}

// The page and the docs are served from this same deployment, so the API only answers
// its own origin, a local development server and the portfolio host.
export const ALLOWED_ORIGIN =
  /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$|^https:\/\/coach-analyzer\.vercel\.app$|^https:\/\/moamen-altanahy\.github\.io$/;

export function requestId(req: ApiRequest, res: ApiResponse, next: Next): void {
  const given = req.headers['x-request-id'] || '';
  const rid = /^[A-Za-z0-9._-]{6,64}$/.test(String(given))
    ? String(given)
    : crypto.randomBytes(16).toString('hex');
  req.requestId = rid;
  res.setHeader('X-Request-ID', rid);
  next();
}

export function securityHeaders(_req: ApiRequest, res: ApiResponse, next: Next): void {
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) res.setHeader(k, v);
  next();
}

export function cors(req: ApiRequest, res: ApiResponse, next: Next): void {
  const origin = String(req.headers.origin || '');
  res.setHeader('Vary', 'Origin');
  if (ALLOWED_ORIGIN.test(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Request-ID');
    res.setHeader('Access-Control-Allow-Methods', 'GET,OPTIONS');
  }
  if (req.method === 'OPTIONS') {
    res.status(204).end();
    return;
  }
  next();
}

export function clientKey(req: ApiRequest): string {
  const fwd = req.headers['x-forwarded-for'];
  const first = typeof fwd === 'string' ? fwd.split(',')[0].trim() : '';
  return first || (req.socket && req.socket.remoteAddress) || 'unknown';
}

export interface Gate {
  ok: boolean;
  retryAfter: number;
}

interface Hit {
  start: number;
  count: number;
}

export class WindowLimiter {
  private readonly hits = new Map<string, Hit>();
  readonly limit: number;
  readonly windowMs: number;

  constructor(limit: number, windowMs: number) {
    this.limit = limit;
    this.windowMs = windowMs;
  }

  check(key: string): Gate {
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
  }
}

// ---------------------------------------------------------------------------
// Audit log for a read-only API
//
// Every route in this app is a GET, so there are no writes to record. What is worth recording is
// what the app refused and why: a rate-limited caller and a refused origin are the two events that
// say something happened without changing data. The log is a bounded ring plus a JSONL line, the
// same shape the other projects use, and it is readable at GET /api/audit behind AUDIT_KEY.
// ---------------------------------------------------------------------------
export const AUDIT_FILE = process.env.AUDIT_FILE || '/tmp/coach-audit.jsonl';
const AUDIT_MAX = 500;
const AUDIT_RING: AuditRow[] = [];

export interface AuditRow {
  ts: string;
  action: string;
  path: string;
  method: string;
  request_id: string | null;
  ip: string | null;
  reason: string;
}

export function recordRefusal(action: string, req: ApiRequest, reason: unknown): AuditRow {
  const fwd = req.headers && req.headers['x-forwarded-for'];
  const ip =
    (typeof fwd === 'string' && fwd.split(',')[0].trim()) ||
    (req.socket && req.socket.remoteAddress) ||
    null;
  const row: AuditRow = {
    ts: new Date().toISOString(),
    action,
    path: req.originalUrl || req.url || '',
    method: req.method || '',
    request_id: req.requestId || null,
    ip,
    reason: String(reason || '').slice(0, 200),
  };
  AUDIT_RING.push(row);
  if (AUDIT_RING.length > AUDIT_MAX) AUDIT_RING.shift();
  try {
    fs.appendFileSync(AUDIT_FILE, JSON.stringify(row) + '\n');
  } catch {
    // a log that fails must not fail the request
  }
  return row;
}

export function auditRows(limit?: unknown): AuditRow[] {
  const n = Math.max(1, Math.min(Number(limit) || 25, 100));
  return AUDIT_RING.slice(-n).reverse();
}

export function limiter(limit: number, windowMs: number): Middleware {
  const window = new WindowLimiter(limit, windowMs);
  return function limitRequests(req, res, next) {
    const gate = window.check(clientKey(req));
    if (gate.ok) {
      next();
      return;
    }
    recordRefusal(
      'RATE_LIMITED',
      req,
      'over ' + limit + ' requests per ' + Math.round(windowMs / 1000) + 's',
    );
    res.setHeader('Retry-After', String(gate.retryAfter));
    res
      .status(429)
      .json({ error: 'too many requests, retry in ' + gate.retryAfter + ' seconds' });
  };
}

// ?section= returns one part of a payload instead of the whole of it.
export function pickSection<T extends Record<string, unknown>>(
  data: T,
  section?: unknown,
): Record<string, unknown> {
  if (!section) return data;
  const key = String(section);
  if (!Object.prototype.hasOwnProperty.call(data, key)) {
    const err = new Error(
      'unknown section; available: ' + Object.keys(data).sort().join(', '),
    ) as Error & { status?: number };
    err.status = 400;
    throw err;
  }
  return { [key]: data[key] };
}
