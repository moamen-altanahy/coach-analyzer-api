# Coach Analyzer - one container: Python analysis stage, then the Node API + page.
# The committed seed database (db/coach.db) means the build needs no network.
# The API queries db/coach.db directly on every request, so the node stage copies
# db/ as well as the page. analysis/ only produces the static web/stats.json fallback.
# To refresh data instead of using the seed, run: python3 scraper/scrape.py
# before `docker build`, or mount your own db/ folder.

FROM python:3.12-slim AS analysis
WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY db/ db/
COPY analysis/ analysis/
RUN python analysis/analyze.py

FROM node:22-slim
WORKDIR /app
COPY api/package.json api/package-lock.json api/
RUN cd api && npm ci --omit=dev
COPY api/server.js api/docs.html api/openapi.json api/
COPY web/ web/
COPY db/ db/
COPY --from=analysis /app/analysis/output/stats.json web/stats.json
ENV PORT=3000
EXPOSE 3000
CMD ["node", "api/server.js"]
