"""Scrape Premier League managers from Wikipedia (MediaWiki API) into SQLite."""
import json, re, sqlite3, sys, urllib.request, urllib.parse
from datetime import datetime, date
from pathlib import Path
from bs4 import BeautifulSoup

ROOT = Path(__file__).resolve().parent.parent
DB = ROOT / "db" / "coach.db"
PAGE = "List_of_Premier_League_managers"
API = ("https://en.wikipedia.org/w/api.php?action=parse&page=%s&prop=text%%7Crevid"
       "&format=json&formatversion=2" % PAGE)
UA = "CoachAnalyzer/1.0 (portfolio project; educational)"

def fetch():
    req = urllib.request.Request(API, headers={"User-Agent": UA})
    with urllib.request.urlopen(req, timeout=60) as r:
        return json.load(r)["parse"]

def d(s):
    s = re.sub(r"\[.*?\]", "", s)
    return datetime.strptime(s.strip(), "%d %B %Y").date().isoformat()

def clean_name(raw):
    """Strip the source's marker symbols (caretaker/current) from a manager name."""
    return re.sub(r"[†‡§*]", "", raw).strip()

def main():
    p = fetch()
    soup = BeautifulSoup(p["text"], "lxml")
    text = soup.get_text(" ")
    m = re.search(r"up to date as of\s+(\d+ \w+ \d{4})", text)
    as_of = m.group(1) if m else ""
    table = max(soup.find_all("table"), key=lambda t: len(t.find_all("tr")))
    hdr = [c.get_text(" ", strip=True) for c in table.find_all("tr")[0].find_all(["th", "td"])]
    assert hdr[:6] == ["Name", "Nat.", "Club", "From", "Until", "Duration (days)"], hdr

    schema = (ROOT / "db" / "schema.sql").read_text()
    if DB.exists(): DB.unlink()
    con = sqlite3.connect(DB); con.executescript(schema)
    clubs, coaches, n = {}, {}, 0
    for tr in table.find_all("tr")[1:]:
        cells = tr.find_all(["th", "td"])
        if len(cells) < 6: continue
        name_cell, nat, club_cell, frm, until, dur = cells[:6]
        raw = name_cell.get_text(" ", strip=True)
        caretaker = "‡" in raw
        current = "†" in raw or "§" in raw or until.get_text(strip=True).startswith("Present")
        name = clean_name(raw)
        a = name_cell.find("a"); url = a["href"] if a and a.get("href") else None
        nat_img = nat.find("img"); nat_txt = (nat_img.get("alt") if nat_img else nat.get_text(strip=True)) or None
        cname = club_cell.get_text(" ", strip=True)
        ca = club_cell.find("a"); curl = ca["href"] if ca and ca.get("href") else None
        ukey = url or "name:" + name
        if ukey not in coaches:
            cur = con.execute("INSERT INTO coaches(name,wiki_url,nationality) VALUES (?,?,?)",
                              (name, ukey, nat_txt)); coaches[ukey] = cur.lastrowid
        if cname not in clubs:
            cur = con.execute("INSERT INTO clubs(name,wiki_url) VALUES (?,?)", (cname, curl)); clubs[cname] = cur.lastrowid
        u = re.sub(r"\[.*?\]", "", until.get_text(strip=True)).strip()
        end = None if u.startswith("Present") else d(u)
        con.execute("INSERT INTO stints(coach_id,club_id,start_date,end_date,duration_days,is_caretaker,is_current)"
                    " VALUES (?,?,?,?,?,?,?)",
                    (coaches[ukey], clubs[cname], d(frm.get_text(strip=True)), end,
                     int(dur.get_text(strip=True).replace(",", "")), int(caretaker), int(end is None)))
        n += 1
    meta = {"source": "Wikipedia: " + PAGE.replace("_", " "),
            "source_url": "https://en.wikipedia.org/wiki/" + PAGE,
            "revision_id": str(p["revid"]), "source_up_to_date_as_of": as_of,
            "scraped_on": date.today().isoformat()}
    con.executemany("INSERT INTO meta VALUES (?,?)", meta.items())
    con.commit()
    print("clubs", len(clubs), "coaches", len(coaches), "stints", n, meta)

if __name__ == "__main__":
    main()
