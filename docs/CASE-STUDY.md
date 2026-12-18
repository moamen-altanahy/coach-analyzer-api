# Case study — Coach Analyzer: Premier League Managers

## The problem

Manager statistics in football are usually quoted as anecdotes. The public Wikipedia tables behind them are structured enough to answer real questions: which managers last, which clubs churn coaches, and whether a caretaker spell predicts a permanent job.

## The solution

Answers questions about Premier League manager careers: stint lengths, caretaker share, club stability and cohort survival, computed by SQL on every request.

## What was hard

['The scraper has to normalise club names across decades (sponsor names, renames) before any aggregate means anything.', 'Several statistics need a median over a windowed set, which SQLite does not have as a function; each is computed with ROW_NUMBER over the partition.', 'Every sort key has to come from a whitelist, because ORDER BY cannot be a bound parameter and user text must never reach the SQL.']

## Result

Measured on the deployment itself, from the run the status page links to:

- **37 tests passing** (27 unit/integration, 10 end-to-end), 0 failing.
- **97.2% line coverage**, 90.3% branch coverage, measured by the runner with the exclusions written in the config.
- **13.9 ms p95** over 200 requests at concurrency 10, 85 failed and 0 rate-limited.
- Run 50282436726 on commit cb0a586316, 2026-12-18T11:07:35.695Z.

These numbers are written by CI into `status.json` and rendered at `/status`; none of them is typed by hand.

---

Numbers in this case study come from the status page of the live deployment (`/status`), which is written by
the CI pipeline from the real test, coverage and load runs.
