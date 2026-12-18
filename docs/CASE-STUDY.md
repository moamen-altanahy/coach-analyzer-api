# Case study — Coach Analyzer: Premier League Managers

## The problem

Manager statistics in football are usually quoted as anecdotes. The public Wikipedia tables behind them are structured enough to answer real questions: which managers last, which clubs churn coaches, and whether a caretaker spell predicts a permanent job.

## The solution

Answers questions about Premier League manager careers: stint lengths, caretaker share, club stability and cohort survival, computed by SQL on every request.

## What was hard

['The scraper has to normalise club names across decades (sponsor names, renames) before any aggregate means anything.', 'Several statistics need a median over a windowed set, which SQLite does not have as a function; each is computed with ROW_NUMBER over the partition.', 'Every sort key has to come from a whitelist, because ORDER BY cannot be a bound parameter and user text must never reach the SQL.']

## Result

An API and dashboard where every number is a SQL query against the database rather than a precomputed file. The measured test count, coverage and response time are on the live /status page.

---

Numbers in this case study come from the status page of the live deployment (`/status`), which is written by
the CI pipeline from the real test, coverage and load runs.
