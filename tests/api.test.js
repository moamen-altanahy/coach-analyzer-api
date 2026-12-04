// API integration tests: node --test tests/api.test.js (or: cd api && npm test).
// They run against the real db/coach.db: expected values are computed here with
// node:sqlite and compared with what the HTTP routes return, so a route that
// stopped querying the database (or returned a canned document) fails.
const { test, before, after } = require("node:test");
const assert = require("node:assert");
const path = require("path");
const { DatabaseSync } = require("node:sqlite");
const app = require("../api/server.js");

const DB_PATH = path.join(__dirname, "..", "db", "coach.db");
const db = new DatabaseSync(DB_PATH, { readOnly: true });
const scalar = (sql, ...p) => Object.values(db.prepare(sql).get(...p))[0];

let server, base;
before(async () => {
  await new Promise(res => { server = app.listen(0, res); });
  base = "http://127.0.0.1:" + server.address().port;
});
after(() => { server.close(); db.close(); });

const get = async p => {
  const r = await fetch(base + p);
  return { status: r.status, body: await r.json() };
};

test("health reports the live database and its row counts", async () => {
  const { status, body } = await get("/api/health");
  assert.equal(status, 200);
  assert.equal(body.status, "ok");
  assert.match(body.driver, /node:sqlite|better-sqlite3/);
  assert.equal(body.counts.stints, scalar("SELECT count(*) FROM stints"));
  assert.equal(body.counts.coaches, scalar("SELECT count(*) FROM coaches"));
  assert.equal(body.counts.clubs, scalar("SELECT count(*) FROM clubs"));
});

test("summary aggregates match SQL run directly on the database", async () => {
  const { status, body } = await get("/api/summary");
  assert.equal(status, 200);
  assert.equal(body.stints, scalar("SELECT count(*) FROM stints"));
  assert.equal(body.coaches, scalar("SELECT count(*) FROM coaches"));
  assert.equal(body.clubs, scalar("SELECT count(*) FROM clubs"));
  assert.equal(body.caretaker_stints, scalar("SELECT count(*) FROM stints WHERE is_caretaker = 1"));
  assert.equal(body.current_stints, scalar("SELECT count(*) FROM stints WHERE is_current = 1"));

  const days = db.prepare("SELECT duration_days FROM stints WHERE is_caretaker = 0 ORDER BY duration_days")
    .all().map(r => r.duration_days);
  const median = days.length % 2
    ? days[(days.length - 1) / 2]
    : (days[days.length / 2 - 1] + days[days.length / 2]) / 2;
  assert.equal(body.median_permanent_stint_days, median);
  assert.equal(body.earliest_stint_start, scalar("SELECT min(start_date) FROM stints"));
  assert.equal(body.latest_stint_start, scalar("SELECT max(start_date) FROM stints"));
});

test("coach list pages through the table with a total count", async () => {
  const total = scalar("SELECT count(*) FROM coaches");
  const page1 = (await get("/api/coaches?limit=10&offset=0")).body;
  assert.equal(page1.total, total);
  assert.equal(page1.count, 10);
  assert.equal(page1.coaches.length, 10);

  const page2 = (await get("/api/coaches?limit=10&offset=10")).body;
  assert.equal(page2.offset, 10);
  const ids1 = new Set(page1.coaches.map(c => c.id));
  assert.ok(page2.coaches.every(c => !ids1.has(c.id)), "pages overlap");

  const all = (await get("/api/coaches?limit=200")).body;
  assert.equal(all.count, Math.min(200, total));
});

test("coach list name search filters in SQL", async () => {
  const { status, body } = await get("/api/coaches?q=ferguson");
  assert.equal(status, 200);
  const expected = scalar("SELECT count(*) FROM coaches WHERE name LIKE '%ferguson%'");
  assert.equal(body.total, expected);
  assert.ok(body.total >= 1);
  assert.ok(body.coaches.every(c => /ferguson/i.test(c.name)));

  const none = (await get("/api/coaches?q=zzzzzz")).body;
  assert.equal(none.total, 0);
  assert.deepEqual(none.coaches, []);
});

test("coach list sorting is applied (sort=stints)", async () => {
  const { body } = await get("/api/coaches?sort=stints&limit=3");
  const top = scalar(`
    SELECT max(stints) FROM (
      SELECT count(*) AS stints FROM stints GROUP BY coach_id)`);
  assert.equal(body.coaches[0].stints, top);
  assert.ok(body.coaches[0].stints >= body.coaches[1].stints);
  assert.ok(body.coaches[1].stints >= body.coaches[2].stints);
});

test("coach detail joins his stints with clubs", async () => {
  const id = scalar("SELECT coach_id FROM stints GROUP BY coach_id ORDER BY count(*) DESC LIMIT 1");
  const { status, body } = await get("/api/coaches/" + id);
  assert.equal(status, 200);
  assert.equal(body.id, id);
  assert.equal(body.stints.length, scalar("SELECT count(*) FROM stints WHERE coach_id = ?", id));
  assert.equal(body.totals.stints, body.stints.length);
  for (const s of body.stints) {
    assert.ok(s.club && typeof s.club === "string", "stint is missing its club name");
    assert.equal(typeof s.duration_days, "number");
  }
  const first = body.stints[0];
  assert.equal(first.duration_days,
    scalar("SELECT duration_days FROM stints WHERE id = ?", first.id));
});

test("club detail joins the coaches who managed it", async () => {
  const { status, body } = await get("/api/clubs/Arsenal");
  assert.equal(status, 200);
  assert.equal(body.name, "Arsenal");
  assert.equal(body.stints, scalar("SELECT count(*) FROM stints WHERE club_id = ?", body.id));
  assert.equal(body.coach_count, scalar("SELECT count(DISTINCT coach_id) FROM stints WHERE club_id = ?", body.id));
  assert.equal(body.coaches.length, body.coach_count);
  assert.ok(body.coaches.every(c => c.stints >= 1));
  // case-insensitive lookup goes through the same query
  const lower = await get("/api/clubs/arsenal");
  assert.equal(lower.status, 200);
  assert.equal(lower.body.id, body.id);
});

test("club list sorting and paging", async () => {
  const total = scalar("SELECT count(*) FROM clubs");
  const { body } = await get("/api/clubs?sort=coaches&limit=5");
  assert.equal(body.total, total);
  assert.equal(body.count, 5);
  const top = scalar(`
    SELECT max(n) FROM (SELECT count(DISTINCT coach_id) AS n FROM stints GROUP BY club_id)`);
  assert.equal(body.clubs[0].coaches, top);
  assert.ok(body.clubs[0].coaches >= body.clubs[4].coaches);

  const byName = (await get("/api/clubs?sort=name&limit=5")).body;
  const names = byName.clubs.map(c => c.name);
  assert.deepEqual(names, [...names].sort((a, b) => a.localeCompare(b)));
});

test("stint filters combine in SQL", async () => {
  const { status, body } = await get("/api/stints?club=Arsenal&caretaker=1&limit=100");
  assert.equal(status, 200);
  const expected = scalar(`
    SELECT count(*) FROM stints s JOIN clubs cl ON cl.id = s.club_id
    WHERE cl.name = 'Arsenal' AND s.is_caretaker = 1`);
  assert.equal(body.total, expected);
  assert.ok(body.stints.every(s => s.club === "Arsenal" && s.is_caretaker === 1));

  const longOnes = (await get("/api/stints?min_days=2000&limit=200")).body;
  const expectedLong = scalar("SELECT count(*) FROM stints WHERE duration_days >= 2000");
  assert.equal(longOnes.total, expectedLong);
  assert.ok(longOnes.stints.every(s => s.duration_days >= 2000));

  const paged = (await get("/api/stints?limit=5&offset=5")).body;
  assert.equal(paged.count, 5);
  assert.equal(paged.offset, 5);
});

test("bad parameters are 400 with a JSON error", async () => {
  const cases = [
    "/api/coaches?limit=abc",
    "/api/coaches?limit=0",
    "/api/coaches?limit=5000",
    "/api/coaches?offset=-1",
    "/api/coaches?sort=id;DROP",
    "/api/stints?min_days=abc",
    "/api/stints?caretaker=2",
    "/api/coaches/notanid",
    "/api/coaches/0",
  ];
  for (const url of cases) {
    const { status, body } = await get(url);
    assert.equal(status, 400, url + " should be 400");
    assert.ok(body.error, url + " should explain the error");
  }
});

test("missing records are 404 with a JSON error", async () => {
  for (const url of ["/api/coaches/999999", "/api/clubs/NotAClub", "/api/nope"]) {
    const { status, body } = await get(url);
    assert.equal(status, 404, url + " should be 404");
    assert.ok(body.error);
  }
});

test("SQL-injection style parameters are treated as data", async () => {
  const stintsBefore = scalar("SELECT count(*) FROM stints");
  const coachesBefore = scalar("SELECT count(*) FROM coaches");

  const attempts = [
    "/api/coaches?q=" + encodeURIComponent("' OR 1=1 --"),
    "/api/coaches?q=" + encodeURIComponent("%' OR '1'='1"),
    "/api/coaches?q=" + encodeURIComponent("' UNION SELECT id,name,1,1,1,1,1 FROM clubs --"),
    "/api/coaches?q=" + encodeURIComponent("%"),
    "/api/coaches?q=" + encodeURIComponent("_"),
  ];
  for (const url of attempts) {
    const { status, body } = await get(url);
    assert.equal(status, 200, url + " should be handled as a plain search");
    assert.equal(body.total, 0, url + " must not match every row");
    assert.deepEqual(body.coaches, []);
  }

  const club = await get("/api/clubs/" + encodeURIComponent("Arsenal' OR '1'='1"));
  assert.equal(club.status, 404);

  const stints = (await get("/api/stints?club=" + encodeURIComponent("x' OR '1'='1"))).body;
  assert.equal(stints.total, 0);

  const badSort = await get("/api/stints?sort=" + encodeURIComponent("(SELECT 1)"));
  assert.equal(badSort.status, 400);

  // nothing was executed against the database
  assert.equal(scalar("SELECT count(*) FROM stints"), stintsBefore);
  assert.equal(scalar("SELECT count(*) FROM coaches"), coachesBefore);
  const leaked = (await get("/api/coaches?q=" + encodeURIComponent("sqlite_master"))).body;
  assert.equal(leaked.total, 0);
});

test("the whole /api/stats document is built from SQL", async () => {
  const { status, body } = await get("/api/stats");
  assert.equal(status, 200);
  for (const k of ["meta", "summary", "longest_stints", "club_stability", "coach_cohorts",
                   "appointments_per_year", "clubs_all", "by_decade", "coach_nationalities"]) {
    assert.ok(k in body, "missing key " + k);
  }
  assert.equal(body.summary.stints, scalar("SELECT count(*) FROM stints"));
  assert.equal(body.clubs_all.length, scalar("SELECT count(*) FROM clubs"));
  assert.equal(body.appointments_per_year.reduce((n, r) => n + r.appointments, 0),
    scalar("SELECT count(*) FROM stints"));
  assert.equal(body.longest_stints[0].duration_days,
    scalar("SELECT max(duration_days) FROM stints WHERE is_caretaker = 0"));
  assert.equal(body.meta.revision_id, scalar("SELECT value FROM meta WHERE key = 'revision_id'"));
  // the page reads these two fields straight from the document
  assert.ok(body.coach_cohorts.every(r => "one_stint_share_pct" in r));
  assert.ok(body.club_stability.every(r => "coaches_per_season" in r));
});
