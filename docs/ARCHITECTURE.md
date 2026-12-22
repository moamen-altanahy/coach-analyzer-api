# Architecture — Coach Analyzer

**What it is.** Premier League managers, the clubs they managed and each stint, scraped from Wikipedia, stored in SQLite, analysed
with pandas, served by a Node/Express API and shown on an HTML/JS page with charts. Besides the raw tables it carries a retention,
churn and cohort view — manager churn per club, typical tenure, caretaker share, appointment cohorts by decade, one-stint share and
league-wide turnover per year — which is how a people-analytics team would frame the same rows.

**Live.** https://coach-analyzer.vercel.app · **Static preview.** https://coach-analyzer.surge.sh/ ·
**Code.** https://github.com/moamen-altanahy/coach-analyzer-api

## Components

| Layer | Technology | Why |
| --- | --- | --- |
| Scraper | Python, BeautifulSoup, the MediaWiki API (`action=parse`, revision 1386085327) | the data has to be reproducible from a named revision, not from whatever the page says today |
| Store | SQLite | a read-only dataset of managers and stints; one file, no server |
| Analysis | pandas | tenure, churn and cohort maths over the stints |
| API | Node 22 with Express and the built-in `node:sqlite` driver | the API queries the database; it does not serve a precomputed JSON |
| Page | vanilla HTML/JS with Chart.js | one deploy, no build step; the static preview falls back to the precomputed stats |

## Analysis model

```
stints        one row per manager per club per spell, with start and end dates
churn         managers per season at a club, and how many changed
tenure        median and mean spell length, split by caretaker and permanent
cohorts       appointments grouped by decade, and the share that lasted one stint
turnover      league-wide changes per season
```

## Data model

| Table | Carries |
| --- | --- |
| `managers` | name, nationality, and the totals the source lists |
| `stints` | manager, club, start and end date, matches, wins, draws, losses, win percentage |
| `audit_log` | writes, with the request id |
| `error_events` | browser and server errors |

Invariants: every stint names a manager and a club that exist; the win percentage in the row agrees with wins over matches where the
source gives both; a cohort total equals the number of appointments in that decade.

## Routes

- `GET /api/managers`, `GET /api/managers/:id`, `GET /api/clubs`, `GET /api/clubs/:id`
- `GET /api/stats` (the analysed view), `GET /health`, `GET /status`, `POST /api/errors`, `GET /api/errors/summary`

## Where the numbers on the status page come from

CI runs the pytest suite for the scraper and the analysis and the `node:test` suite for the API with coverage, starts the app, runs the
end-to-end checks and the load test (200 requests), then writes `status.json`. The committed run records 37 tests passed, 0 failed,
coverage of 97.2% statements (89.36% branches, 100% functions) and a p95 of 17.5 ms over 200 requests with 0 errors.

## Known limits

- The dataset is a snapshot of one Wikipedia revision; a new season means re-running the scraper.
- The static preview serves precomputed stats and does not query the database.
- A restore drill runs and its report is committed: `scripts/restore-drill.py` restores a backup into a scratch database and compares every table's row count; the last run compared 4 tables and 883 rows and they matched (`docs/restore-drill.json`).
- No staging deployment is live yet: the branch and the Vercel project exist and the deploy is scheduled.

## Numbers on the page (22 Dec 2026)

Every figure the interface draws uses Western digits with a fixed `en-US` format. Before this, the
chart axis took its numbers from the browser's locale, which produced Eastern Arabic numerals next to
Latin ones and clipped the tick labels. The chart helper now sets `Chart.defaults.locale` and a tick
formatter in one place, so a label cannot come out in a different script or width from its neighbours.

The interface is English only. That is a limit, stated on the status page rather than left for a
visitor to discover.
