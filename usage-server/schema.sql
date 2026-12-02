-- Cloudflare D1 (SQLite) schema for Homework Solver v1.8.0 Usage & Leaderboard Backend
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL DEFAULT '',
  first_seen INTEGER NOT NULL,
  last_seen INTEGER NOT NULL,
  lifetime INTEGER NOT NULL DEFAULT 0,
  manual_snips INTEGER NOT NULL DEFAULT 0,
  looper_snips INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS user_days (
  user_id TEXT NOT NULL,
  day TEXT NOT NULL,
  snips INTEGER NOT NULL DEFAULT 0,
  looper INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, day),
  CHECK (snips + looper <= 500)
);

CREATE TABLE IF NOT EXISTS user_hours (
  user_id TEXT NOT NULL,
  hour TEXT NOT NULL,
  ingested INTEGER NOT NULL DEFAULT 0,
  recent_manual INTEGER NOT NULL DEFAULT 0,
  recent_looper INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, hour),
  CHECK (ingested <= 500)
);

CREATE TABLE IF NOT EXISTS daily_stats (
  day TEXT PRIMARY KEY,
  requests INTEGER NOT NULL DEFAULT 0,
  snip_requests INTEGER NOT NULL DEFAULT 0,
  looper_requests INTEGER NOT NULL DEFAULT 0,
  new_users INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS daily_active (
  day TEXT NOT NULL,
  user_id TEXT NOT NULL,
  PRIMARY KEY (day, user_id)
);

CREATE TABLE IF NOT EXISTS totals (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  total_users INTEGER NOT NULL DEFAULT 0,
  total_requests INTEGER NOT NULL DEFAULT 0,
  total_snip_requests INTEGER NOT NULL DEFAULT 0,
  total_looper_requests INTEGER NOT NULL DEFAULT 0
);

INSERT OR IGNORE INTO totals (id, total_users, total_requests, total_snip_requests, total_looper_requests)
VALUES (1, 0, 0, 0, 0);

CREATE INDEX IF NOT EXISTS idx_users_last_seen ON users(last_seen);
CREATE INDEX IF NOT EXISTS idx_users_public_lifetime ON users(lifetime DESC, last_seen DESC, name ASC) WHERE TRIM(name) != '' AND lifetime > 0;
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_unique_name ON users(LOWER(name)) WHERE TRIM(name) != '';
CREATE INDEX IF NOT EXISTS idx_user_days_day ON user_days(day);
CREATE INDEX IF NOT EXISTS idx_user_hours_hour ON user_hours(hour);
