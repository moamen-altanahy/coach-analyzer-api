# Runbook — Coach Analyzer: Premier League Managers

## Run it locally

```bash
npm ci
node api/server.js
```

Then open http://127.0.0.1:3000/health — it answers `{"status":"ok"}` when the database is reachable.

## Environment

| Variable | Meaning |
| --- | --- |
| `PORT` | Port the app listens on |
| `DATABASE_URL` | Database connection string where the project uses a server |
| `RATE_LIMIT` / `WRITE_LIMIT_PER_HOUR` | Per-client request budgets |
| `GIT_COMMIT` | Commit shown on `/health`; CI sets it |
| `APP_VERSION` | Version shown on `/health` |

## Tests

```bash
node scripts/test-run.mjs 'tests/*.test.js'
node scripts/load-test.mjs        # p95 against a running copy
```

## Deploy

Push to `main`; CI runs the suite, writes `status.json`, commits it back, and the host deploys that commit.
Push to `staging` for the second deployment with its own data.

## Rollback

Revert the bad commit on `main` and push. The host redeploys the previous commit; `status.json` follows it,
so the status page always describes the code that is serving.

## Restore from backup

The database is a single SQLite file committed with the repository; restoring it is `git checkout db/coach.db` from the last good commit, or re-running `python3 scraper/scrape.py` to rebuild it from the source tables.

## When something looks wrong

1. `curl -s <url>/health` — 503 means a dependency is down; the body names which one.
2. `<url>/status` — the numbers from the last CI run, including the run link.
3. Grep the log for the request id the user reported: `requestId=<id>`.
4. `curl -s <url>/api/errors/summary` — the last client-side errors with their request ids.
