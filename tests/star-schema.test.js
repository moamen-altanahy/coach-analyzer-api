// The star schema is exported from the database, and its keys hold.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');

const ROOT = path.resolve(__dirname, '..');
const OUT = fs.mkdtempSync(path.join(os.tmpdir(), 'star-'));

const read = (name) => {
  const text = fs.readFileSync(path.join(OUT, name + '.csv'), 'utf8').trim();
  const [header, ...rows] = text.split('\n');
  const cols = header.split(',');
  return rows.filter(Boolean).map((r) => {
    const cells = r.split(',');
    return Object.fromEntries(cols.map((c, i) => [c, cells[i]]));
  });
};

test('the export runs and writes one row per row in the database', () => {
  execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'export-star.js'), OUT], { stdio: 'pipe' });
  const db = new DatabaseSync(path.join(ROOT, 'db', 'coach.db'));
  const n = (sql) => db.prepare(sql).get().n;
  assert.equal(read('fact_stint').length, n('SELECT COUNT(*) AS n FROM stints'));
  assert.equal(read('dim_club').length, n('SELECT COUNT(DISTINCT club_id) AS n FROM stints'));
  assert.equal(read('dim_coach').length, n('SELECT COUNT(DISTINCT coach_id) AS n FROM stints'));
  db.close();
});

test('every fact key has its dimension row', () => {
  const clubs = new Set(read('dim_club').map((r) => r.club_id));
  const coaches = new Set(read('dim_coach').map((r) => r.coach_id));
  const dates = new Set(read('dim_date').map((r) => r.date_key));
  const facts = read('fact_stint');
  assert.ok(facts.length > 0, 'the stint fact is empty');
  for (const f of facts) {
    assert.ok(clubs.has(f.club_id), `stint ${f.stint_id} points at a missing club ${f.club_id}`);
    assert.ok(coaches.has(f.coach_id), `stint ${f.stint_id} points at a missing coach ${f.coach_id}`);
    assert.ok(dates.has(f.start_date_key), `stint ${f.stint_id} starts on a missing date ${f.start_date_key}`);
    if (f.end_date_key) assert.ok(dates.has(f.end_date_key), `stint ${f.stint_id} ends on a missing date ${f.end_date_key}`);
  }
});

test('an open stint has no end date and a closed one has', () => {
  for (const f of read('fact_stint')) {
    if (f.is_current === '1') assert.equal(f.end_date_key, '');
    else assert.notEqual(f.end_date_key, '');
  }
});
