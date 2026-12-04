// Builds api/openapi.json. Examples are real responses from db/coach.db (long lists cut to 2 items).
const path = require("path");
const fs = require("fs");
const http = require("http");
process.env.PORT = "0";
const app = require("../api/server.js");

function trim(v) {
  if (Array.isArray(v)) return v.slice(0, 2).map(trim);
  if (v && typeof v === "object") { const o = {}; for (const k of Object.keys(v)) o[k] = trim(v[k]); return o; }
  return v;
}
const srv = http.createServer(app).listen(0, async () => {
  const base = "http://127.0.0.1:" + srv.address().port;
  const ex = async u => trim(await (await fetch(base + u)).json());
  const E = {
    health: await ex("/api/health"), meta: await ex("/api/meta"), summary: await ex("/api/summary"),
    coaches: await ex("/api/coaches?q=ferguson&limit=2"), coach: await ex("/api/coaches/191"),
    clubs: await ex("/api/clubs?limit=2"), club: await ex("/api/clubs/Arsenal"),
    stints: await ex("/api/stints?club=Chelsea&min_days=1000&limit=2"), stats: await ex("/api/stats"),
  };
  const err400 = { error: "limit must be <= 200", field: "limit" };
  const int = (name, d, min, max, desc) => ({ name, in: "query", description: desc, schema: { type: "integer", minimum: min, ...(max ? { maximum: max } : {}), default: d } });
  const sort = (vals, d, desc) => ({ name: "sort", in: "query", description: desc, schema: { type: "string", enum: vals, default: d } });
  const ok = (desc, example) => ({ description: desc, content: { "application/json": { schema: { type: "object" }, example } } });
  const bad = { description: "Invalid parameter", content: { "application/json": { example: err400 } } };
  const nf = ex2 => ({ description: "Not found", content: { "application/json": { example: { error: ex2 } } } });
  const spec = {
    openapi: "3.0.3",
    info: {
      title: "Coach Analyzer API",
      version: "1.0.0",
      description: "Premier League managers, the clubs they managed and every stint. Read-only SQLite database (" +
        "521 stints, 306 coaches, 51 clubs). Source: Wikipedia, List of Premier League managers (CC BY-SA). " +
        "Tap a route, press **Try it out**, then **Execute** to call the live API.",
    },
    servers: [{ url: "/", description: "This server" }],
    tags: [{ name: "System" }, { name: "Coaches" }, { name: "Clubs" }, { name: "Stints" }, { name: "Stats" }],
    paths: {
      "/api/health": { get: { tags: ["System"], summary: "Health check with live row counts", responses: { 200: ok("Service status and database counts", E.health) } } },
      "/api/meta": { get: { tags: ["System"], summary: "Data source and scrape date", responses: { 200: ok("Source metadata", E.meta) } } },
      "/api/summary": { get: { tags: ["Stats"], summary: "Totals, mean and median stint length", responses: { 200: ok("Summary numbers", E.summary) } } },
      "/api/coaches": { get: { tags: ["Coaches"], summary: "Search and list coaches",
        parameters: [
          { name: "q", in: "query", description: "Name contains (case-insensitive)", schema: { type: "string", maxLength: 80 }, example: "ferguson" },
          int("limit", 25, 1, 200, "Page size"), int("offset", 0, 0, null, "Rows to skip"),
          sort(["name", "name_desc", "stints", "clubs", "total_days", "debut", "latest"], "name", "Sort order"),
        ], responses: { 200: ok("A page of coaches", E.coaches), 400: bad } } },
      "/api/coaches/{id}": { get: { tags: ["Coaches"], summary: "One coach with totals and all stints",
        parameters: [{ name: "id", in: "path", required: true, description: "Coach id", schema: { type: "integer", minimum: 1 }, example: 191 }],
        responses: { 200: ok("Coach, totals and stints", E.coach), 400: bad, 404: nf("coach 99999 not found") } } },
      "/api/clubs": { get: { tags: ["Clubs"], summary: "List clubs",
        parameters: [int("limit", 25, 1, 200, "Page size"), int("offset", 0, 0, null, "Rows to skip"),
          sort(["coaches", "stints", "name", "caretaker_share"], "coaches", "Sort order")],
        responses: { 200: ok("A page of clubs", E.clubs), 400: bad } } },
      "/api/clubs/{name}": { get: { tags: ["Clubs"], summary: "One club with the coaches who managed it",
        parameters: [{ name: "name", in: "path", required: true, description: "Club name (case-insensitive)", schema: { type: "string" }, example: "Arsenal" }],
        responses: { 200: ok("Club, totals and coaches", E.club), 404: nf('club "Nowhere FC" not found') } } },
      "/api/stints": { get: { tags: ["Stints"], summary: "Filter and list stints",
        parameters: [
          { name: "club", in: "query", description: "Exact club name (case-insensitive)", schema: { type: "string" }, example: "Chelsea" },
          { name: "min_days", in: "query", description: "Minimum duration in days", schema: { type: "integer", minimum: 0 }, example: 1000 },
          { name: "caretaker", in: "query", description: "1 = caretaker only, 0 = permanent only", schema: { type: "integer", enum: [0, 1] } },
          int("limit", 25, 1, 200, "Page size"), int("offset", 0, 0, null, "Rows to skip"),
          sort(["duration", "duration_asc", "start_date", "start_date_asc", "coach", "club"], "duration", "Sort order"),
        ], responses: { 200: ok("A page of stints", E.stints), 400: bad } } },
      "/api/stats": { get: { tags: ["Stats"], summary: "Full statistics document (used by the web page)", description: "Long lists are shortened in the example.", responses: { 200: ok("Statistics document", E.stats) } } },
    },
  };
  fs.writeFileSync(path.join(__dirname, "..", "api", "openapi.json"), JSON.stringify(spec, null, 2) + "\n");
  console.log("openapi.json written,", Object.keys(spec.paths).length, "paths");
  srv.close(); process.exit(0);
});
