"use strict";
// Postgres read path.
//
// The API keeps one SQL string per query and one helper for parameters. On SQLite the placeholders
// are `?`; Postgres wants `$1, $2, ...`, so the same statement is rewritten here rather than kept in
// two copies that can drift. Values are always bound, never interpolated.
//
// The schema is created on first use and the rows are loaded once from the SQLite file that ships
// with the repo: the connection string never leaves the deployment, and a fresh database becomes
// usable without anyone running a script by hand.

const fs = require("fs");
const path = require("path");
// Required at the top so the bundler traces it: a require inside a function is not always followed,
// and the first deploy shipped without the driver and died on load.
const { Pool } = require("pg");

function toDollar(sql) {
  let n = 0;
  return sql.replace(/\?/g, () => "$" + (++n));
}

function openPostgres(url, { sqliteFile, schemaFile, PoolClass } = {}) {
  // PoolClass lets a test stand in for the driver without needing a server.
  const PoolImpl = PoolClass || Pool;
  const pool = new PoolImpl({
    connectionString: url,
    ssl: /sslmode=require|neon\.tech/.test(url) ? { rejectUnauthorized: false } : undefined,
    max: 4,
  });

  const state = { ready: null, driver: "postgres" };

  async function run(sql, params) {
    const res = await pool.query(toDollar(sql), params || []);
    return res.rows;
  }

  // Creating the tables and loading the rows happens once per process, and a failure is retried on
  // the next request instead of being remembered as a permanent state.
  async function ensure() {
    if (!state.ready) {
      state.ready = (async () => {
        const schema = fs.readFileSync(schemaFile, "utf8");
        await pool.query(schema);
        const { rows } = await pool.query("SELECT count(*)::int AS n FROM stints");
        if (rows[0].n === 0 && sqliteFile && fs.existsSync(sqliteFile)) {
          await loadFromSqlite(pool, sqliteFile);
        }
      })().catch((err) => { state.ready = null; throw err; });
    }
    return state.ready;
  }

  return {
    driver: state.driver,
    ensure,
    all: async (sql, params) => { await ensure(); return run(sql, params); },
    get: async (sql, params) => { await ensure(); const rows = await run(sql, params); return rows[0] || null; },
    pool,
  };
}

// One transaction for the whole load: a half-copied database is worse than an empty one.
async function loadFromSqlite(pool, file) {
  const { DatabaseSync } = require(["node", "sqlite"].join(":"));
  const src = new DatabaseSync(file, { readOnly: true });
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const tables = [
      ["clubs", ["id", "name", "wiki_url"]],
      ["coaches", ["id", "name", "wiki_url", "nationality"]],
      ["stints", ["id", "coach_id", "club_id", "start_date", "end_date", "duration_days", "is_caretaker", "is_current"]],
      ["meta", ["key", "value"]],
    ];
    for (const [table, cols] of tables) {
      const rows = src.prepare(`SELECT ${cols.join(", ")} FROM ${table}`).all();
      for (const row of rows) {
        const values = cols.map((c) => (row[c] === undefined ? null : row[c]));
        const placeholders = cols.map((_, i) => "$" + (i + 1)).join(", ");
        await client.query(
          `INSERT INTO ${table} (${cols.join(", ")}) VALUES (${placeholders}) ON CONFLICT DO NOTHING`,
          values
        );
      }
    }
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
    src.close();
  }
}

module.exports = { openPostgres, toDollar, loadFromSqlite };
