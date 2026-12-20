# Technical decisions — Coach Analyzer

## D-001 — The scraper pins a Wikipedia revision

**Chosen.** The data is fetched through the MediaWiki API at revision 1386085327 and recorded in the README.
**Rejected.** Scraping the live page on each run.
**Why.** A dataset has to be reproducible: "the numbers came from this revision" is a claim a reviewer can check, while "the page
looked like this in December" is not.
**Cost.** A new season means choosing a new revision and re-running everything.

## D-002 — SQLite, not a server database

**Chosen.** One SQLite file holds managers, stints and clubs; the API reads it with `node:sqlite`.
**Rejected.** Postgres for a read-only dataset of a few thousand rows.
**Why.** The data is small, read-only and shipped with the repo; a database server would add a dependency for no gain.
**Cost.** Writes would be awkward if the project ever needed them, and concurrent writers would be limited.

## D-003 — The API queries the database

**Chosen.** The Express routes run SQL against SQLite; the static preview is the only consumer of the precomputed stats file.
**Rejected.** Serving `stats.json` from the API and calling it an API.
**Why.** An API that returns a file is a file. The interesting claim is that the backend answers questions, and a reviewer can see the
queries.
**Cost.** Every endpoint pays a query, which is why the measured p95 matters.

## D-004 — A retention view, not only totals

**Chosen.** Churn per club, tenure, caretaker share, decade cohorts, one-stint share and yearly turnover are computed from the stints.
**Rejected.** A leaderboard of win percentages.
**Why.** A win percentage says nothing about a manager's job; the retention view answers the question a club actually asks.
**Cost.** The analysis is more code and more tests than a table of totals.

## D-005 — Numbers on the status page come from the run

**Chosen.** `status.json` is written from the test, e2e and load outputs.
**Rejected.** Typed numbers.
**Why.** The page must describe the deployed code.
**Cost.** CI needs write permission, and the commit carrying the numbers deploys.

## Limits of the free tier

- The SQLite dataset is a snapshot, refreshed by re-running the scraper.
- A restore drill runs and its report is committed: `scripts/restore-drill.py` restores a backup into a scratch database and compares every table's row count; the last run compared 4 tables and 883 rows and they matched (`docs/restore-drill.json`).
- No staging deployment is live yet: the branch and the Vercel project exist and the deploy is scheduled.
