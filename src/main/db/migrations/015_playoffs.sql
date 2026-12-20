-- Playoffs spec §5: brackets, the bracket challenge and its entries; per-player matchup points.
-- bracket_json is the whole `Bracket`; the columns next to it are what queries and indexes need,
-- and win over the JSON on read. published_id: the online service's id (PO5).
CREATE TABLE brackets (
  id TEXT PRIMARY KEY,
  league_id TEXT NOT NULL REFERENCES leagues(league_id) ON DELETE CASCADE,
  season INTEGER NOT NULL,
  name TEXT NOT NULL,
  source TEXT NOT NULL CHECK (source IN ('sleeper', 'custom')),
  official INTEGER NOT NULL DEFAULT 0 CHECK (official = 0 OR source = 'custom'),
  bracket_json TEXT NOT NULL,
  published_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX brackets_league ON brackets (league_id, season);
CREATE UNIQUE INDEX brackets_official ON brackets (league_id, season) WHERE official = 1;
CREATE UNIQUE INDEX brackets_sleeper ON brackets (league_id, season) WHERE source = 'sleeper';

CREATE TABLE challenges (
  bracket_id TEXT PRIMARY KEY REFERENCES brackets(id) ON DELETE CASCADE,
  mode TEXT NOT NULL CHECK (mode IN ('full', 'byRound')),
  round_points_json TEXT NOT NULL,
  upset_bonus INTEGER NOT NULL,
  tiebreak INTEGER NOT NULL,
  locks_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- picks_json: head-to-head picks by match id; round_picks_json: points-round picks by round;
-- locked_at_json: when each round's picks were locked, by round.
CREATE TABLE challenge_entries (
  bracket_id TEXT NOT NULL REFERENCES challenges(bracket_id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  name TEXT NOT NULL,
  sleeper_user_id TEXT,
  picks_json TEXT NOT NULL,
  round_picks_json TEXT NOT NULL,
  tiebreak_guess REAL,
  locked_at_json TEXT NOT NULL,
  bracket_revision INTEGER NOT NULL,
  origin TEXT NOT NULL CHECK (origin IN ('local', 'code', 'service')),
  house INTEGER NOT NULL DEFAULT 0,
  late_accepted INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (bracket_id, id)
);

-- final: the week was over when it was fetched. Rows from before this migration may hold a week
-- fetched while it was being played, so they count as not final and are fetched once more.
ALTER TABLE matchups ADD COLUMN players_points_json TEXT;
ALTER TABLE matchups ADD COLUMN final INTEGER NOT NULL DEFAULT 0;
