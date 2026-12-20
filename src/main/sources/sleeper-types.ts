export interface SleeperUser {
  user_id: string
  username: string
  display_name: string
  avatar: string | null
}

export interface SleeperLeague {
  league_id: string
  name: string
  season: string
  status: string
  total_rosters: number
  sport: string
  settings: Record<string, number>
  scoring_settings: Record<string, number>
  roster_positions: string[]
  previous_league_id: string | null
}

export interface SleeperLeagueUser {
  user_id: string
  display_name: string
  avatar: string | null
  metadata?: { team_name?: string } | null
}

export interface SleeperRosterSettings {
  wins?: number
  losses?: number
  ties?: number
  fpts?: number
  fpts_decimal?: number
  fpts_against?: number
  fpts_against_decimal?: number
  waiver_position?: number
}

export interface SleeperRoster {
  roster_id: number
  owner_id: string | null
  league_id: string
  players: string[] | null
  starters: string[] | null
  reserve: string[] | null
  taxi: string[] | null
  settings: SleeperRosterSettings | null
}

/**
 * `GET /league/{id}/matchups/{week}`: one row per roster. `starters` is ordered like the league's
 * `roster_positions` without its BN/IR/TAXI entries, `'0'` = empty slot; the two rosters sharing a
 * `matchup_id` play each other (`null` on a bye week).
 */
export interface SleeperMatchup {
  roster_id: number
  matchup_id: number | null
  starters: string[] | null
  players: string[] | null
  points: number | null
  /** Points of every rostered player, bench included, in league scoring (not in Sleeper's docs). */
  players_points?: Record<string, number> | null
}

/** Where a bracket side comes from: the winner or the loser of match `m` of the same bracket. */
export interface SleeperBracketFrom {
  w?: number
  l?: number
}

/**
 * `GET /league/{id}/winners_bracket` and `/losers_bracket`: one row per match. `m` is unique within
 * one bracket only. A team that first appears in round 2 without a `from` had a bye.
 */
export interface SleeperBracketMatch {
  r: number
  m: number
  /** Roster id; null while undecided. Sleeper's docs also allow the `{ w | l }` form here. */
  t1: number | SleeperBracketFrom | null
  t2: number | SleeperBracketFrom | null
  /** Roster ids of the winner and the loser once the match is decided. */
  w: number | null
  l: number | null
  t1_from?: SleeperBracketFrom | null
  t2_from?: SleeperBracketFrom | null
  /** The place the match decides within its own bracket (1 = that bracket's final). */
  p?: number | null
}

export interface SleeperPlayer {
  player_id: string
  full_name?: string | null
  first_name?: string | null
  last_name?: string | null
  position: string | null
  fantasy_positions: string[] | null
  team: string | null
  status?: string | null
  injury_status?: string | null
  /** ~90 % populated, but "Undisclosed" and "Coach's Decision" are common non-answers. */
  injury_body_part?: string | null
  /** ~11 % populated; "Surgery" / "Strain" / "Soreness" when present. */
  injury_notes?: string | null
  age?: number | null
  years_exp?: number | null
  depth_chart_order?: number | null
  search_rank?: number | null
  gsis_id?: string | null
  sportradar_id?: string | null
  espn_id?: number | string | null
}

export interface SleeperNflState {
  season: string
  week: number
  display_week: number
  season_type: string
  league_season: string
}

/** One item of the unofficial `/projections/nfl/{season}/{week}` endpoint. `stats` uses Sleeper's stat keys. */
export interface SleeperProjection {
  player_id: string
  season: string
  week: number
  season_type: string
  company: string | null
  team: string | null
  opponent: string | null
  stats: Record<string, number> | null
}

/**
 * `GET /stats/nfl/{season}/{week}` (unofficial): one player-week of actual stats in Sleeper's own
 * keys. Team defenses have the team code as `player_id`. `stats` leaves out every zero.
 */
export interface SleeperStatRow {
  player_id: string
  season: string
  week: number
  season_type: string
  team: string | null
  opponent: string | null
  stats: Record<string, number> | null
}

/** `GET /players/nfl/trending/add`: most-added players across all Sleeper leagues over the lookback. */
export interface SleeperTrendingPlayer {
  player_id: string
  count: number
}
