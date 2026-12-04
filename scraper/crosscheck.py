"""Compare the DB with the page's own summary tables (appointments per club / per manager)."""
import json, sqlite3, urllib.request, re
from pathlib import Path
from bs4 import BeautifulSoup
ROOT = Path(__file__).resolve().parent.parent
from scrape import API, UA
html = json.load(urllib.request.urlopen(urllib.request.Request(API, headers={"User-Agent": UA})))["parse"]["text"]
soup = BeautifulSoup(html, "lxml"); con = sqlite3.connect(ROOT / "db" / "coach.db")
def table(first_hdr, second):
    for t in soup.find_all("table"):
        h = [c.get_text(" ", strip=True) for c in t.find_all("tr")[0].find_all(["th", "td"])]
        if h[:2] == [first_hdr, second]:
            for tr in t.find_all("tr")[1:]:
                c = [x.get_text(" ", strip=True) for x in tr.find_all(["th", "td"])]
                if len(c) >= 2 and c[1].isdigit(): yield re.sub(r"[†‡§*]", "", c[0]).strip(), int(c[1])
db_club = dict(con.execute("SELECT cl.name, count(*) FROM stints s JOIN clubs cl ON cl.id=s.club_id GROUP BY 1"))
db_coach = dict(con.execute("SELECT c.name, count(*) FROM stints s JOIN coaches c ON c.id=s.coach_id GROUP BY 1"))
for label, src, db in (("club", table("Club", "Total"), db_club), ("manager", table("Manager", "Total appointments"), db_coach)):
    n = bad = 0
    for k, v in src:
        n += 1
        if db.get(k) != v: bad += 1; print("MISMATCH", label, k, "source", v, "db", db.get(k))
    print(label, "rows compared:", n, "mismatches:", bad)
