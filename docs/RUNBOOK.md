# Runbook — Coach Analyzer

## 1. Check the service

```bash
curl -s https://coach-analyzer.vercel.app/health | jq .
curl -s https://coach-analyzer.vercel.app/api/stats | jq '.clubs | length'
```

`/health` checks the SQLite database; `/api/stats` returns the analysed view, the fastest proof that the dataset is present and the
queries work.

## 2. Rebuild the dataset

```bash
pip install -r requirements.txt
python analysis/scrape.py        # fetches the pinned Wikipedia revision into SQLite
python analysis/build_stats.py   # recomputes the stats the static preview uses
```

## 3. Run the API and the page

```bash
npm ci
node server.js                   # http://127.0.0.1:3000
```

## 4. Environment

| Variable | Meaning |
| --- | --- |
| `DB_PATH` | path to the SQLite file, when it is not the one in the repo |
| `RATE_LIMIT` | request budget per client |
| `APP_VERSION` | reported on `/health` |

## 5. Tests, the way CI runs them

```bash
pytest -q                        # scraper and analysis tests
npm test                         # API tests (node:test) with coverage
node tests/api.e2e.mjs           # end-to-end against a running app
node scripts/load-test.mjs       # 200 requests
node scripts/status-report.mjs   # writes status.json
```

## 6. Deploy

Push to `main`; Vercel deploys the API. The static preview is published separately to Surge and serves the precomputed stats.

## 7. Rollback

Revert the commit and push. The dataset is a file in the repo, so rolling back the commit rolls back the numbers as well.

## 8. Data refresh

Re-run the scraper against a chosen Wikipedia revision, rebuild the stats, commit both the SQLite file and `web/stats.json`. The README
records the revision the current data came from (1386085327), so a refresh is a visible change rather than a silent one.

## 9. When something looks wrong

1. `GET /health` — the database check.
2. `GET /api/stats` — an empty view means the scraper did not run.
3. `GET /api/clubs/:id` — one club with its stints, to compare against the source page.
4. Take the request id from the response headers and grep the logs.

| Symptom | Likely cause | What to do |
| --- | --- | --- |
| API returns old numbers | the SQLite file was not rebuilt after a scraper change | re-run the scraper and rebuild the stats |
| Static preview and API disagree | the preview serves `web/stats.json`, a snapshot | rebuild the stats file |
| A stint looks wrong | the source page changed | check the pinned revision and re-scrape |
| Win percentage disagrees with wins and matches | should not happen: a test asserts it | capture the row; treat as a bug |
