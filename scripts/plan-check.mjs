// Query-plan check for the API's hot queries.
//   node scripts/plan-check.mjs
// Prints EXPLAIN QUERY PLAN twice: on a scratch copy of db/coach.db with the two
// indexes added for the API dropped, and on the real database with them in place.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

let DatabaseSync;
try { ({ DatabaseSync } = await import("node:sqlite")); }
catch { ({ default: DatabaseSync } = await import("better-sqlite3")); }

const DB = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "db", "coach.db");
const ADDED = ["idx_stints_caretaker_duration", "idx_clubs_name_nocase"];

const QUERIES = [
  ["GET /api/stats -> longest permanent stints (also /api/stints?caretaker=0&sort=duration)",
    `SELECT c.name AS coach, cl.name AS club, s.duration_days
       FROM stints s JOIN coaches c ON c.id = s.coach_id JOIN clubs cl ON cl.id = s.club_id
      WHERE s.is_caretaker = 0
      ORDER BY s.duration_days DESC, s.id DESC LIMIT 10`, []],
  ["GET /api/clubs/:name -> club lookup by name, case-insensitive",
    `SELECT id, name, wiki_url FROM clubs WHERE name = ? COLLATE NOCASE`, ["Arsenal"]],
];

function show(title, db) {
  console.log(title);
  for (const [label, sql, params] of QUERIES) {
    console.log("  -- " + label);
    for (const r of db.prepare("EXPLAIN QUERY PLAN " + sql).all(...params)) console.log("  " + r.detail);
  }
  console.log("");
}

const scratch = path.join(os.tmpdir(), "coach-plan-check-" + process.pid + ".db");
fs.copyFileSync(DB, scratch);
const before = new DatabaseSync(scratch);
for (const name of ADDED) before.exec("DROP INDEX IF EXISTS " + name);
show("WITHOUT the API indexes (scratch copy " + path.basename(scratch) + ")", before);
before.close();
fs.rmSync(scratch, { force: true });

const real = new DatabaseSync(DB, { readOnly: true });
show("WITH the API indexes (" + ADDED.join(", ") + ")", real);
const indexes = real.prepare("SELECT name FROM sqlite_master WHERE type = 'index' ORDER BY name").all();
console.log("indexes now on db/coach.db: " + indexes.map(r => r.name).join(", "));
real.close();
