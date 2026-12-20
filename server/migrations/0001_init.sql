-- Playoffs service (spec §8.4): league ids, user ids, display and team names, picks and token
-- hashes. No email, password or network address is ever written here.

CREATE TABLE leagues (
  league_id TEXT PRIMARY KEY,
  season INTEGER NOT NULL,
  -- Epoch ms after which the scheduled purge removes the league and everything under it.
  purge_at INTEGER NOT NULL,
  -- Null until the commissioner publishes.
  published_id TEXT UNIQUE,
  join_code TEXT UNIQUE,
  join_code_only INTEGER NOT NULL DEFAULT 0,
  payload_json TEXT,
  -- Bumped on every change a member can see; what "changes since revision N" compares.
  revision INTEGER NOT NULL DEFAULT 1,
  -- Bumped only by a publish; guards entry writes against a bracket that changed meanwhile.
  publish_revision INTEGER NOT NULL DEFAULT 0
) STRICT;

CREATE INDEX leagues_purge ON leagues (purge_at);

CREATE TABLE members (
  league_id TEXT NOT NULL REFERENCES leagues (league_id) ON DELETE CASCADE,
  user_id TEXT NOT NULL,
  display_name TEXT NOT NULL,
  team_name TEXT,
  is_commissioner INTEGER NOT NULL DEFAULT 0,
  -- 'sleeper' once proven, and never back to 'joinCode'.
  method TEXT NOT NULL CHECK (method IN ('sleeper', 'joinCode')),
  PRIMARY KEY (league_id, user_id)
) STRICT, WITHOUT ROWID;

CREATE TABLE tokens (
  token_hash TEXT PRIMARY KEY,
  league_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  method TEXT NOT NULL CHECK (method IN ('sleeper', 'joinCode')),
  created_at INTEGER NOT NULL,
  FOREIGN KEY (league_id, user_id) REFERENCES members (league_id, user_id) ON DELETE CASCADE
) STRICT, WITHOUT ROWID;

CREATE INDEX tokens_user ON tokens (league_id, user_id);

-- Not tied to `leagues`: a verification starts before the service knows the league.
CREATE TABLE verifications (
  id_hash TEXT PRIMARY KEY,
  league_id TEXT NOT NULL,
  season INTEGER NOT NULL,
  user_id TEXT NOT NULL,
  code TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  consumed_at INTEGER,
  -- The code is public once it is in a team name, so nobody may be given the same one.
  UNIQUE (user_id, code)
) STRICT, WITHOUT ROWID;

CREATE INDEX verifications_created ON verifications (created_at);

-- Rounds whose lock time has passed. A row here is final for the bracket.
CREATE TABLE round_locks (
  league_id TEXT NOT NULL REFERENCES leagues (league_id) ON DELETE CASCADE,
  round INTEGER NOT NULL,
  locked_at TEXT NOT NULL,
  PRIMARY KEY (league_id, round)
) STRICT, WITHOUT ROWID;

CREATE TABLE entries (
  id TEXT PRIMARY KEY,
  league_id TEXT NOT NULL REFERENCES leagues (league_id) ON DELETE CASCADE,
  -- Null for a guest added by the commissioner.
  user_id TEXT,
  name TEXT NOT NULL,
  picks_json TEXT NOT NULL,
  round_picks_json TEXT NOT NULL,
  tiebreak_guess REAL,
  bracket_revision INTEGER NOT NULL,
  version INTEGER NOT NULL,
  UNIQUE (league_id, user_id)
) STRICT;

-- Rounds a member locked early, before the round's own lock time.
CREATE TABLE entry_locks (
  entry_id TEXT NOT NULL REFERENCES entries (id) ON DELETE CASCADE,
  round INTEGER NOT NULL,
  locked_at TEXT NOT NULL,
  PRIMARY KEY (entry_id, round)
) STRICT, WITHOUT ROWID;
