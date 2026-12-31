#!/usr/bin/env node
// Export the dashboard's star schema from the database, as CSV a BI tool can load.
//
// The project's own database is db/coach.db (the API loads it into Postgres on first use), so this
// reads that file and writes the star: a fact per stint, and the dimensions you filter by. Nothing
// here is typed by hand.
//
//   node scripts/export-star.js [outDir]
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const ROOT = path.resolve(__dirname, '..');
const OUT = process.argv[2] || path.join(ROOT, 'data', 'star');
const DB = path.join(ROOT, 'db', 'coach.db');

// Dimensions first, then the fact that points at them. Each dimension is written from what the
// fact references, so the model never carries a key with no row behind it.
const FILES = [
  ['dim_club', 'SELECT id AS club_id, name FROM clubs WHERE id IN (SELECT club_id FROM stints) ORDER BY id'],
  ['dim_coach', 'SELECT id AS coach_id, name, nationality FROM coaches WHERE id IN (SELECT coach_id FROM stints) ORDER BY id'],
  ['dim_date', `SELECT d AS date_key, CAST(SUBSTR(d, 1, 4) AS INTEGER) AS year,
                       CAST(SUBSTR(d, 6, 2) AS INTEGER) AS month_num
                FROM (SELECT start_date AS d FROM stints UNION SELECT end_date FROM stints WHERE end_date IS NOT NULL)
                ORDER BY 1`],
  ['fact_stint', `SELECT s.id AS stint_id, s.coach_id, s.club_id, s.start_date AS start_date_key,
                         s.end_date AS end_date_key, s.duration_days, s.is_caretaker, s.is_current,
                         CAST(ROUND(s.duration_days / 365.25, 2) AS REAL) AS duration_years
                  FROM stints s ORDER BY s.start_date, s.id`],
];

const quote = (v) => {
  if (v === null || v === undefined) return '';
  const s = String(v);
  return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
};

fs.mkdirSync(OUT, { recursive: true });
const db = new DatabaseSync(DB);
const counts = {};
for (const [name, sql] of FILES) {
  const rows = db.prepare(sql).all();
  const header = rows.length ? Object.keys(rows[0]).join(',') : '';
  const body = rows.map((r) => Object.values(r).map(quote).join(',')).join('\n');
  fs.writeFileSync(path.join(OUT, name + '.csv'), header + '\n' + (body ? body + '\n' : ''), 'utf8');
  counts[name] = rows.length;
}
db.close();
for (const [name, n] of Object.entries(counts)) console.log(`${name}: ${n} rows`);
if (!counts.fact_stint) {
  console.error('no stints: the export is only headers');
  process.exit(1);
}
