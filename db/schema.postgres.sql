-- The same schema in Postgres.
--
-- Generated from db/schema.sql: SQLite's PRAGMA and COLLATE NOCASE have no place here, and
-- Postgres orders text with its own collation. Every column and index is otherwise identical, so
-- the two databases hold the same rows in the same shape and a test can compare their counts.
--
-- Loaded by the API on first use when DATABASE_URL is set (see db/pg.js), never by hand: the
-- connection string stays inside the deployment.

CREATE TABLE IF NOT EXISTS clubs (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  wiki_url TEXT
);
CREATE TABLE IF NOT EXISTS coaches (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  wiki_url TEXT UNIQUE,
  nationality TEXT
);
CREATE TABLE IF NOT EXISTS stints (
  id INTEGER PRIMARY KEY,
  coach_id INTEGER NOT NULL REFERENCES coaches(id),
  club_id INTEGER NOT NULL REFERENCES clubs(id),
  start_date TEXT NOT NULL,          -- ISO date
  end_date TEXT,                     -- NULL = still in post at source date
  duration_days INTEGER NOT NULL,    -- as printed by the source
  is_caretaker INTEGER NOT NULL DEFAULT 0,
  is_current INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS idx_stints_coach ON stints(coach_id);
CREATE INDEX IF NOT EXISTS idx_stints_club ON stints(club_id);
CREATE INDEX IF NOT EXISTS idx_stints_start ON stints(start_date);
CREATE INDEX IF NOT EXISTS idx_coaches_name ON coaches(name);
-- Added when the API moved to SQL: the two queries that ran slowest without them.
-- 1) longest/shortest permanent stints: WHERE is_caretaker = 0 ORDER BY duration_days
--    (was a full scan of stints plus a temp b-tree sort, now an index seek, no sort)
CREATE INDEX IF NOT EXISTS idx_stints_caretaker_duration ON stints(is_caretaker, duration_days DESC, id DESC);
-- 2) club lookup by name, case-insensitive (was a scan of clubs)
CREATE INDEX IF NOT EXISTS idx_clubs_name_nocase ON clubs(name );
