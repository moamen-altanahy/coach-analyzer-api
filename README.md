# Coach Analyzer
**Live app:** <https://coach-analyzer.vercel.app>


Premier League managers (coaches), the clubs they managed and each stint, scraped from a public source, stored in SQLite, analysed with pandas, served by a Node/Express API and shown on an HTML/JS page with charts.

Besides raw tables, the analysis includes a **retention / churn / cohort view** — the same rows framed the way a people-analytics or revenue-analytics team works: manager churn rate per club (coaches per season), typical tenure, caretaker share, appointment cohorts by decade, one-stint share and league-wide turnover per year.

**Static preview:** https://coach-analyzer.surge.sh/ — static hosting of the same page; it runs with no server (it falls back to the precomputed `web/stats.json`).

## Stack

Python 3.10+ (pandas, BeautifulSoup, requests-free scraping over the MediaWiki API), SQLite, Node 22.5+ (Express + the built-in `node:sqlite` driver), vanilla HTML/JS, Chart.js, Docker, pytest, node:test.

## Data source (every number comes from here)

- Wikipedia, "List of Premier League managers": https://en.wikipedia.org/wiki/List_of_Premier_League_managers
- Fetched through the MediaWiki API (`action=parse`), revision **1386085327**.
- The page states it is up to date as of **18 November 2026**. Data was scraped on **2026-12-04**.
- Text is CC BY-SA (Wikipedia). Nothing is invented or estimated: stint dates, club, caretaker/current flags and `duration_days` are the values printed in the page's main table. All statistics are computed from those rows.

## Run it (one command)

Needs Python 3.10+ and Node 18+.

```bash
./run.sh        # installs deps, builds data if missing, serves API + page on :3000
```

Or step by step:

```bash
pip install -r requirements.txt
python3 scraper/scrape.py          # 1. fetch + build db/coach.db (schema in db/schema.sql)
python3 scraper/crosscheck.py      #    optional: compare with the page's own summary tables
python3 analysis/analyze.py        # 2. pandas stats -> analysis/output/stats.json
cd api && npm install && npm start # 3. API + page on http://localhost:3000
```

A seed `db/coach.db` and `analysis/output/stats.json` are committed, so steps 1-2 are optional: the API, tests and Docker build work offline straight after cloning.

## Run it with Docker

```bash
docker build -t coach-analyzer .
docker run -p 3000:3000 coach-analyzer     # or: docker compose up --build
```

The image rebuilds the stats from the committed seed database at build time (no network needed) and serves the API + page on port 3000.

## Tests

```bash
python3 -m pytest tests/ -q        # 11 tests: parsing helpers + stats-vs-database integrity
cd api && npm test                 # 13 tests: every route against the real db/coach.db
```

## API documentation

Swagger UI is served at `/docs` (spec at `/openapi.json`). Open it, tap a route, press Try it out. Rebuild the spec examples with `npm run build:docs`.

## Deploy

`npm install --omit=dev` then `npm start` (reads `PORT`). `render.yaml` describes the Render free web service. The read-only SQLite file `db/coach.db` is part of the repo.

**Where the data lives.** With `DATABASE_URL` set the API reads Postgres; without it, it reads the SQLite file. Both paths sit behind the same two helpers, so a route never knows which answered. On Postgres the first request creates `db/schema.postgres.sql` and loads the rows from `db/coach.db` in a single transaction — `CREATE ... IF NOT EXISTS`, every insert `ON CONFLICT DO NOTHING`, and the load only runs when the table is empty, so a restart or a second process cannot duplicate rows. `/health` reports which driver answered, and asks for `sqlite_version()` only on SQLite.

## API routes (JSON)

Every route runs its own SQL against `db/coach.db` on every request. Nothing is read
from `analysis/output/stats.json`.

| Route | What it does |
|---|---|
| `GET /api/health` | driver, database path, SQLite version, live row counts |
| `GET /api/summary` | counts and medians as SQL aggregates (median via `LIMIT/OFFSET` on the sorted column) |
| `GET /api/coaches?q=&limit=&offset=&sort=` | name search (`LIKE`, metacharacters escaped), paging with `total`, sort from a fixed whitelist |
| `GET /api/coaches/:id` | the coach, his totals, and every stint joined with its club |
| `GET /api/clubs?sort=coaches&limit=&offset=` | clubs with stints / coaches / caretaker share / average permanent stint |
| `GET /api/clubs/:name` | one club (case-insensitive), its totals, median tenure and the coaches who managed it |
| `GET /api/stints?club=&min_days=&caretaker=&limit=&offset=&sort=` | filtered stint list with `total` |
| `GET /api/stats` | the whole document the page renders, assembled from the queries above |
| `GET /api/meta` | source / revision / scrape date |

Bad parameters return `400` with `{"error": ..., "field": ...}`; unknown ids, club
names and routes return `404` with `{"error": ...}`. Only `?` placeholders are used
for values; `ORDER BY` comes from a whitelist in the code, never from the request.

Indexes: `db/schema.sql` also creates `idx_stints_caretaker_duration`
(`is_caretaker, duration_days DESC, id DESC`) and `idx_clubs_name_nocase`
(`name COLLATE NOCASE`). `node scripts/plan-check.mjs` prints `EXPLAIN QUERY PLAN`
for the two queries they serve, with and without the indexes:

```
WITHOUT  SCAN s / USE TEMP B-TREE FOR ORDER BY     SCAN clubs
WITH     SEARCH s USING INDEX idx_stints_caretaker_duration (is_caretaker=?)
         SEARCH clubs USING INDEX idx_clubs_name_nocase (name=?)
```

## Layout

- `db/schema.sql`: tables `clubs`, `coaches`, `stints` (+ `meta` for source/date), with indexes on coach, club, start date and coach name. `db/coach.db`: seed database built from the scrape.
- `scraper/scrape.py`: fetch, parse, load. `scraper/crosscheck.py`: validation against the page's summary tables.
- `analysis/analyze.py`: stints per coach, clubs per coach, longest/shortest permanent stints, clubs with most coaches, average stint per club, stints per decade, nationalities, plus the retention view: club stability (churn per season, median tenure, caretaker share), coach cohorts by decade, appointments per year.
- `api/server.js`: Express API. Opens `db/coach.db` read-only with `node:sqlite` (falls back to `better-sqlite3` on Node < 22.5), prepares the statements once, and runs real SQL per request. Also serves the `web/` folder.
- `scripts/plan-check.mjs`: `EXPLAIN QUERY PLAN` before/after the API indexes.
- `web/index.html`: page with Chart.js charts and tables; fetches the API, or falls back to the bundled `web/stats.json` when opened without a server.
- `tests/`: pytest suite (parsing + integrity of every published figure against the database) and a node:test suite for the API.

## What was verified by running (2026-12-04)

- Scraper: 521 stints, 306 coaches, 51 clubs loaded; 122 caretaker stints; 20 stints current at the source date.
- Cross-check: per-manager appointment counts match the page's own table for all 128 managers listed there (0 mismatches). Per-club counts match for 46 of 51 clubs.
- Analysis script runs and writes `stats.json` with all sections; `pytest` 11/11 green; `node --test` 13/13 green; every API route returns 200 with the expected JSON (404 for an unknown club); the page was rendered in headless Chrome and shows charts and tables in both API and static modes.
- API on SQLite: every route was called with curl against `db/coach.db` and returned real rows (`/api/summary` 521 stints / 306 coaches / 51 clubs / median 586 days, `/api/coaches?q=ferguson`, `/api/coaches/40` with his 9 stints, `/api/clubs/Arsenal` with 9 stints and 8 coaches, `/api/stints?club=Arsenal&caretaker=1`). `/api/stats` rebuilt from SQL is identical to the old pandas document apart from the two rounding ties and date formatting noted above. Starting the same server with `DB_PATH` pointing at a copy of the database with one extra stint returns 522 instead of 521, so the numbers follow the database.
- SQL injection: `q=' OR 1=1 --`, `q=%' OR '1'='1`, a `UNION SELECT` attempt and a bad `sort` value all return either 0 rows or `400`; row counts are unchanged afterwards.

## What does not work / limits

- **Node 22.5+ is needed for the built-in SQLite driver.** On older Node, `npm i better-sqlite3` in `api/` and the same code uses it (`server.js` picks the driver at startup). The driver is reported by `/api/health`.
- **Rounding ties moved by one unit.** The old pandas output rounded exact halves to even (Swansea 9/8 = 1.125 coaches per season shown as 1.12, Southampton's average permanent stint of 474.5 days shown as 474); SQL `round()` rounds halves up, so those two figures are now 1.13 and 475. Every other published figure is unchanged.
- **No win/draw/loss data.** The source table has no match results per stint, so there are no win rates. Stats are about stints and durations only.
- **5 clubs differ from the page's own club summary table** (Aston Villa 22 vs 23 in the DB, Chelsea 31 vs 33, Crystal Palace 24 vs 25, Nottingham Forest 11 vs 12, West Ham 17 vs 18). The extra rows in the DB are recent appointments in the main table, so the summary table on the page looks out of date, but this was not independently confirmed. The prose on the page also gives different totals (328 managers); the DB has 306 distinct managers (people are deduplicated by their Wikipedia link).
- **Only Premier League managers**, not other leagues or managers of other clubs. Stints that began before 1992 appear only if the manager was still in post when the league started, so the 1970s/1980s rows in the by-decade and cohort tables are tiny and biased toward long stints. For the same reason, recent cohorts' median tenure and one-stint share are still changing (their members' careers are not finished).
- `duration_days` is the source's figure; for current managers it is as of the source's date, not today.
- The API reads `db/coach.db`; after rescraping, the API is already current. `analyze.py` is only needed for the static `web/stats.json` used by the surge.sh static preview.

## Production status

This deployment reports its own numbers. `GET /status` is a page inside the app that shows the test
count, coverage, the last CI run, a live health probe and the measured p95 response time; the same
numbers are available as JSON at `GET /status.json`. They are written by the CI pipeline from the
test, coverage and load runs and committed back, never typed by hand.

- `GET /health` — dependency check, 200 when everything answers, 503 when one does not; no login.
- `GET /status` — the status page; `GET /status.json` — the raw numbers.
- `GET /api/audit` — the requests this app refused and why (rate limit, refused origin), behind `x-audit-key`. Every route is a GET, so there are no writes to record.
- `POST /api/errors` — browser error reports; `GET /api/errors/summary` — the count and the last few.
- `GET /api/metrics` — requests served, 5xx count and p50/p95/p99 latency for this process since it started (per instance, not fleet-wide).
- `docs/ARCHITECTURE.md`, `docs/DECISIONS.md`, `docs/RUNBOOK.md`, `docs/CASE-STUDY.md`.
