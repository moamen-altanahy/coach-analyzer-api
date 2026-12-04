"""Integrity tests: recompute figures from db/coach.db and compare with stats.json."""
import json, sqlite3, statistics, sys
from pathlib import Path
import pytest

ROOT = Path(__file__).resolve().parent.parent
DB = ROOT / "db" / "coach.db"
STATS = ROOT / "analysis" / "output" / "stats.json"

@pytest.fixture(scope="module")
def data():
    if not DB.exists():
        pytest.fail("db/coach.db missing (seed data is committed; or run scraper/scrape.py)")
    if not STATS.exists():
        pytest.fail("analysis/output/stats.json missing, run analysis/analyze.py")
    con = sqlite3.connect(DB)
    return con, json.loads(STATS.read_text())

def test_summary_counts_match_db(data):
    con, stats = data
    s = stats["summary"]
    assert s["stints"] == con.execute("SELECT count(*) FROM stints").fetchone()[0]
    assert s["coaches"] == con.execute("SELECT count(*) FROM coaches").fetchone()[0]
    assert s["clubs"] == con.execute("SELECT count(*) FROM clubs").fetchone()[0]
    assert s["caretaker_stints"] == con.execute("SELECT sum(is_caretaker) FROM stints").fetchone()[0]
    assert s["current_stints"] == con.execute("SELECT sum(is_current) FROM stints").fetchone()[0]

def test_median_permanent_stint(data):
    con, stats = data
    vals = [r[0] for r in con.execute("SELECT duration_days FROM stints WHERE is_caretaker=0")]
    assert stats["summary"]["median_permanent_stint_days"] == statistics.median(vals)

def test_breakdowns_sum_to_totals(data):
    _, stats = data
    assert sum(r["stints_started"] for r in stats["by_decade"]) == stats["summary"]["stints"]
    assert sum(r["appointments"] for r in stats["appointments_per_year"]) == stats["summary"]["stints"]
    assert sum(r["coaches"] for r in stats["coach_cohorts"]) == stats["summary"]["coaches"]

def test_caretaker_split_per_year(data):
    _, stats = data
    for r in stats["appointments_per_year"]:
        assert 0 <= r["caretakers"] <= r["appointments"]

def test_club_stability_churn_math(data):
    _, stats = data
    for r in stats["club_stability"]:
        assert r["coaches_per_season"] == pytest.approx(round(r["coaches"] / r["seasons"], 2), abs=0.011)
        assert 0 <= r["caretaker_share_pct"] <= 100

def test_cohort_percentages_in_range(data):
    _, stats = data
    for r in stats["coach_cohorts"]:
        assert 0 <= r["one_stint_share_pct"] <= 100
        assert 0 <= r["still_active_share_pct"] <= 100

def test_longest_stints_sorted(data):
    _, stats = data
    ds = [r["duration_days"] for r in stats["longest_stints"]]
    assert ds == sorted(ds, reverse=True)

def test_no_invented_clubs(data):
    con, stats = data
    db_clubs = {r[0] for r in con.execute("SELECT name FROM clubs")}
    assert {r["club"] for r in stats["clubs_all"]} == db_clubs
