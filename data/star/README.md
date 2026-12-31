# The star schema, exported from the database

Written by `scripts/export-star.js`, which reads the project's own database (`db/coach.db`, the file
the API loads into Postgres on first use):

    node scripts/export-star.js            # writes data/star/
    node scripts/export-star.js /tmp/star  # somewhere else

| file | grain | keys |
| --- | --- | --- |
| `fact_stint.csv` | one coach's stint at one club | `coach_id` → `dim_coach`, `club_id` → `dim_club`, `start_date_key` and `end_date_key` → `dim_date`; duration in days and years, caretaker and current flags |
| `dim_coach.csv` | one coach | `coach_id`, name, nationality |
| `dim_club.csv` | one club | `club_id`, name |
| `dim_date.csv` | one calendar date any stint starts or ends on | `date_key`, with its year and month |

In Power BI: `fact_stint[coach_id]` → `dim_coach`, `fact_stint[club_id]` → `dim_club`,
`fact_stint[start_date_key]` → `dim_date`. Longest stints, caretaker share, stints per club per
decade and a coach's career timeline are then one pivot against the same slicers.

Counts from the published Premier League manager data, not a sample: 521 stints across 306 coaches
and 51 clubs, 20 of them still open, over 716 distinct dates.
