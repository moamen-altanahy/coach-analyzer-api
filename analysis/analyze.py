"""pandas analysis over db/coach.db -> analysis/output/stats.json (all values computed from the DB)."""
import json, sqlite3
from pathlib import Path
import pandas as pd

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "analysis" / "output"; OUT.mkdir(exist_ok=True)
con = sqlite3.connect(ROOT / "db" / "coach.db")
df = pd.read_sql_query("""SELECT s.id, c.id coach_id, c.name coach, c.nationality, cl.id club_id, cl.name club,
  s.start_date, s.end_date, s.duration_days, s.is_caretaker, s.is_current
  FROM stints s JOIN coaches c ON c.id=s.coach_id JOIN clubs cl ON cl.id=s.club_id""", con)
meta = dict(con.execute("SELECT key,value FROM meta").fetchall())
df["start_date"] = pd.to_datetime(df.start_date)
perm = df[df.is_caretaker == 0]

def recs(x): return json.loads(x.to_json(orient="records", date_format="iso"))

per_coach = (df.groupby(["coach_id", "coach"]).agg(stints=("id", "count"), clubs=("club_id", "nunique"),
             total_days=("duration_days", "sum")).reset_index())
per_club = (df.groupby(["club_id", "club"]).agg(stints=("id", "count"), coaches=("coach_id", "nunique"),
            caretaker_stints=("is_caretaker", "sum")).reset_index())
perm_len = perm.groupby("club")["duration_days"].mean().round(0).rename("avg_permanent_stint_days").reset_index()
per_club = per_club.merge(perm_len, on="club", how="left")
decade = (df.assign(decade=(df.start_date.dt.year // 10 * 10))
          .groupby("decade").agg(stints_started=("id", "count"),
          median_permanent_days=("duration_days", lambda s: None)).reset_index())
decade["median_permanent_days"] = decade.decade.map(
    perm.assign(decade=perm.start_date.dt.year // 10 * 10).groupby("decade")["duration_days"].median())
nat = (df.drop_duplicates("coach_id").groupby("nationality").size().sort_values(ascending=False)
       .head(10).rename("coaches").reset_index())

# --- Retention / churn / cohort view -------------------------------------------------
# Same rows, framed the way a people-analytics or revenue-analytics team frames
# retention: tenure, churn rate, cohort survival and one-and-done share.
df["start_year"] = df.start_date.dt.year

# Club stability: how often each club changes manager, and how long managers last.
span = df.groupby(["club_id", "club"]).agg(
    first_season=("start_year", "min"), last_season=("start_year", "max")).reset_index()
span["seasons"] = (span.last_season - span.first_season + 1).clip(lower=1)
club_stability = per_club.merge(span[["club_id", "first_season", "seasons"]], on="club_id")
club_stability["coaches_per_season"] = (club_stability.coaches / club_stability.seasons).round(2)
med_tenure = (perm.groupby("club_id")["duration_days"].median()
              .rename("median_permanent_stint_days").reset_index())
club_stability = club_stability.merge(med_tenure, on="club_id", how="left")
club_stability["caretaker_share_pct"] = (100 * club_stability.caretaker_stints / club_stability.stints).round(1)
club_stability = club_stability[["club", "coaches", "seasons", "coaches_per_season",
                                 "median_permanent_stint_days", "caretaker_share_pct"]]

# Cohorts: managers grouped by the decade of their first Premier League stint.
first = df.groupby("coach_id").agg(coach=("coach", "first"), first_start=("start_date", "min"))
first["cohort"] = first.first_start.dt.year // 10 * 10
tot_days = df.groupby("coach_id")["duration_days"].sum()
n_stints = df.groupby("coach_id")["id"].count()
co = first.join(tot_days.rename("total_days")).join(n_stints.rename("n_stints"))
cohorts = (co.groupby("cohort").agg(
    coaches=("coach", "count"),
    median_total_days=("total_days", "median"),
    one_stint_share_pct=("n_stints", lambda s: round(100 * (s == 1).mean(), 1))).reset_index())
active_ids = set(df[df.is_current == 1].coach_id)
cohorts["still_active_share_pct"] = cohorts.cohort.map(
    co.assign(active=co.index.isin(active_ids)).groupby("cohort")["active"]
      .apply(lambda s: round(100 * s.mean(), 1)))

# League-wide churn: appointments per calendar year.
per_year = (df.groupby("start_year").agg(appointments=("id", "count"),
            caretakers=("is_caretaker", "sum")).reset_index()
            .rename(columns={"start_year": "year"}))

stats = {
  "meta": meta,
  "summary": {
    "stints": int(len(df)), "coaches": int(df.coach_id.nunique()), "clubs": int(df.club_id.nunique()),
    "caretaker_stints": int(df.is_caretaker.sum()), "current_stints": int(df.is_current.sum()),
    "median_permanent_stint_days": float(perm.duration_days.median()),
    "mean_permanent_stint_days": round(float(perm.duration_days.mean()), 1),
    "earliest_stint_start": df.start_date.min().date().isoformat(),
    "latest_stint_start": df.start_date.max().date().isoformat(),
  },
  "most_stints_per_coach": recs(per_coach.sort_values(["stints", "clubs"], ascending=False).head(10)),
  "most_clubs_per_coach": recs(per_coach.sort_values(["clubs", "stints"], ascending=False).head(10)),
  "longest_stints": recs(perm.sort_values("duration_days", ascending=False).head(10)
        [["coach", "club", "start_date", "end_date", "duration_days", "is_current"]]),
  "shortest_permanent_stints": recs(perm.sort_values("duration_days").head(10)
        [["coach", "club", "start_date", "end_date", "duration_days"]]),
  "clubs_most_coaches": recs(per_club.sort_values("coaches", ascending=False).head(10)),
  "clubs_all": recs(per_club.sort_values("coaches", ascending=False)),
  "by_decade": recs(decade),
  "coach_nationalities": recs(nat),
  "club_stability": recs(club_stability.sort_values("coaches_per_season", ascending=False)),
  "coach_cohorts": recs(cohorts),
  "appointments_per_year": recs(per_year),
}
(OUT / "stats.json").write_text(json.dumps(stats, indent=2, default=str))
print(json.dumps(stats["summary"], indent=2)); print(stats["longest_stints"][:3]); print(stats["clubs_most_coaches"][:3])
print("highest churn:", stats["club_stability"][:3]); print("cohorts:", stats["coach_cohorts"])
