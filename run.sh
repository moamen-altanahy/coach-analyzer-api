#!/usr/bin/env bash
# One-command local run: install deps, build data if missing, start API + page.
set -e
cd "$(dirname "$0")"
python3 -m pip install -q -r requirements.txt
if [ ! -f db/coach.db ]; then
  python3 scraper/scrape.py     # fetch from Wikipedia and build db/coach.db
fi
python3 analysis/analyze.py     # pandas stats -> analysis/output/stats.json
cp analysis/output/stats.json web/stats.json   # static-demo fallback copy
cd api && npm install --silent && exec npm start
