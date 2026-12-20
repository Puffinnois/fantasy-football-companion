/**
 * Playoffs spec (docs/superpowers/specs/2026-12-19-playoffs-design.md): the types shared by the
 * bracket engine (main), the Playoffs screen (renderer), share codes and the online service.
 * Types only: no runtime code lives here except the small constants at the end.
 */

export type BracketSection = 'main' | 'consolation'

/**
 * Where a side of a match comes from (spec §4.1).
 * `qualifier`: the team ranked `rank` (1 = best round score) in a points round. A `rank` above the
 * round's `advance` is an eliminated team, used to feed the consolation.
 */
export type Slot =
  | { seed: number }
  | { rosterId: number }
  | { winnerOf: string }
  | { loserOf: string }
  | { qualifier: { section: BracketSection; round: number; rank: number } }

export interface BracketRound {
  section: BracketSection
  /** 1-based within the section. */
  index: number
  /** One or two NFL weeks. */
  weeks: number[]
  /** `points`: the top `advance` scorers of the teams still in go through; no pairings. */
  kind: 'h2h' | 'points'
  advance?: number
}

export interface BracketMatch {
  id: string
  section: BracketSection
  round: number
  a: Slot
  b: Slot
  /** The place this match decides within its section (1 = that section's final, 3 = third place). */
  place?: number
}

export type SeedRule = 'record' | 'pointsFor' | 'allPlay' | 'strength' | 'manual'
export type ScoringPreset = 'ppr' | 'half' | 'standard'
export type BracketScoring =
  | { kind: 'league' }
  | { kind: 'preset'; preset: ScoringPreset }
  /** The app's active rules (Rules screen). */
  | { kind: 'rules' }
export type LineupRule = 'starters' | 'optimal' | 'startersElseOptimal'
export type Tiebreaker = 'bench' | 'higherSeed' | 'seasonPoints'

export interface BracketFormat {
  seedRule: SeedRule
  /** Re-pair by seed after each round (best remaining seed against worst). */
  reseed: boolean
  scoring: BracketScoring
  lineup: LineupRule
  /** Points added per round to the higher seed; 0 = none. */
  seedBonus: number
  /** Tried in order; the last resort is always the higher seed. */
  tiebreakers: Tiebreaker[]
}

export interface BracketEntrant {
  rosterId: number
  seed: number
}

export interface BracketOverride {
  matchId: string
  winner: number
  note: string
}

export interface Bracket {
  id: string
  leagueId: string
  season: number
  name: string
  source: 'sleeper' | 'custom'
  official: boolean
  entrants: BracketEntrant[]
  rounds: BracketRound[]
  matches: BracketMatch[]
  format: BracketFormat
  /** Custom brackets only: commissioner results that replace the computed winner. */
  overrides: BracketOverride[]
  /** Sleeper brackets only: Sleeper's own winners and losers, trusted as they are (spec §3.1). */
  decided?: { matchId: string; winner: number; loser: number }[]
  /** Sleeper brackets only: false when computed seeds do not fit Sleeper's shape (spec §3.3). */
  seedsKnown?: boolean
  /** Bumped on every structural edit; picks are tied to it. */
  revision: number
}

/** Options of `generateBracket` (spec §4.2). */
export interface GenerateOptions {
  id: string
  leagueId: string
  season: number
  name: string
  /** In seed order: index 0 is seed 1. */
  rosterIds: number[]
  startWeek: number
  /** Weeks per main round, in order (1 or 2). Its length must match the rounds the field needs. */
  weeksPerRound: number[]
  /** Main rounds that are points rounds: 1-based round index → how many advance. */
  pointsRounds?: Record<number, number>
  thirdPlace: boolean
  /** `none`, first-round losers, or the league's teams outside the field. */
  consolation: 'none' | 'firstRoundLosers' | 'leftOut'
  /** Roster ids outside the field, in seed order; used by `consolation: 'leftOut'`. */
  leftOut?: number[]
  format: BracketFormat
}

/** Regular-season standing of one team (spec §3.3). */
export interface StandingRow {
  rosterId: number
  wins: number
  losses: number
  ties: number
  pointsFor: number
  pointsAgainst: number
  /** All-play record: wins and losses against every other team each week. */
  allPlayWins: number
  allPlayLosses: number
  /** 1-based, under the rule it was computed for. */
  seed: number
}

/**
 * One team's score for one week, already under the bracket's scoring and lineup rule (spec §4.3).
 * Computed by the app layer; the resolver only adds these up.
 */
export interface TeamWeekScore {
  rosterId: number
  week: number
  /** Points of the lineup that counts. */
  points: number
  /** Points left on the bench under that lineup, for the `bench` tiebreaker. */
  benchPoints: number
  /** The lineup model's projected total, for weeks not yet final; null when unknown. */
  projected: number | null
  lineupUsed: 'starters' | 'optimal'
}

export interface ResolveContext {
  /** Sleeper's current NFL week. A round is final when this is past its last week. */
  nflWeek: number
  /** True once the season's last week is over (then every round is final). */
  seasonComplete: boolean
  /** Regular-season points for, by roster id, for the `seasonPoints` tiebreaker. */
  seasonPoints: Record<number, number>
}

export type MatchState = 'scheduled' | 'live' | 'final'

export interface ResolvedSide {
  /** Null while the feeding match or round is undecided. */
  rosterId: number | null
  seed: number | null
  /** Round score so far (seed bonus included); null before the round starts. */
  score: number | null
  /** Projected round score for a round not yet final; null when unknown. */
  projected: number | null
}

export interface ResolvedMatch {
  id: string
  section: BracketSection
  round: number
  weeks: number[]
  state: MatchState
  a: ResolvedSide
  b: ResolvedSide
  /** Only for `final` matches (or a Sleeper-decided / overridden one). */
  winner: number | null
  loser: number | null
  decidedBy: 'score' | 'tiebreak' | 'override' | 'sleeper' | null
  /** The tiebreaker that settled it, when `decidedBy` is `tiebreak`. */
  tiebreaker?: Tiebreaker
  overrideNote?: string
  place?: number
}

export interface ResolvedPointsRound {
  section: BracketSection
  round: number
  weeks: number[]
  state: MatchState
  advance: number
  /** Best score first. `advanced` is null until the round is final. */
  rows: (ResolvedSide & { advanced: boolean | null })[]
}

export interface ResolvedBracket {
  bracketId: string
  revision: number
  matches: ResolvedMatch[]
  pointsRounds: ResolvedPointsRound[]
  /** Teams that sit out a round with a bye. */
  byes: { section: BracketSection; round: number; rosterId: number }[]
  /** Decided places within each section, best first (main place 1 = champion). */
  places: { section: BracketSection; place: number; rosterId: number }[]
}

/** Bracket challenge (spec §6). */
export interface ChallengeSettings {
  bracketId: string
  mode: 'full' | 'byRound'
  /** Points per correct pick, by main round (index 0 = round 1). */
  roundPoints: number[]
  /** Adds the seed difference when the lower seed was picked and won. */
  upsetBonus: boolean
  /** Guess the combined score of the final. */
  tiebreak: boolean
  /** First NFL kickoff of each main round's first week, ISO 8601. */
  locks: { round: number; at: string }[]
}

export interface ChallengeEntry {
  id: string
  name: string
  sleeperUserId: string | null
  /** Head-to-head picks: match id → roster id picked to advance. */
  picks: Record<string, number>
  /** Points-round picks: main round index (as a string key) → roster ids picked to go through. */
  roundPicks: Record<string, number[]>
  tiebreakGuess: number | null
  /** Main round index (as a string key) → ISO time that round's picks were locked. */
  lockedRounds: Record<string, string>
  /** The bracket revision the picks were made on. */
  bracketRevision: number
  origin: 'local' | 'code' | 'service'
  /** The app's own benchmark entry: shown, never ranked. */
  house: boolean
  /** A pick code accepted after the lock by the commissioner. */
  lateAccepted: boolean
}

export interface LeaderboardRow {
  entryId: string
  name: string
  points: number
  correct: number
  /** Points so far plus every point still winnable. */
  possible: number
  tiebreakGuess: number | null
  /** Distance to the final's combined score; null until the final is over. */
  tiebreakDiff: number | null
  /** Null for the house entry. */
  rank: number | null
  house: boolean
}

/** Title odds (spec §10). */
export interface TeamOdds {
  rosterId: number
  /** Chance to get through each main round, in round order. */
  advance: number[]
  title: number
}

/** Share-code payloads (spec §7); the online service stores the same objects. */
export interface BracketPayload {
  v: 1
  kind: 'bracket'
  leagueId: string
  season: number
  bracket: Bracket
  challenge: ChallengeSettings | null
}

export interface PicksPayload {
  v: 1
  kind: 'picks'
  leagueId: string
  season: number
  bracketId: string
  revision: number
  entry: ChallengeEntry
  createdAt: string
}

export interface StandingsPayload {
  v: 1
  kind: 'standings'
  leagueId: string
  season: number
  bracketId: string
  revision: number
  entries: ChallengeEntry[]
  createdAt: string
}

export type SharePayload = BracketPayload | PicksPayload | StandingsPayload

export const SHARE_CODE_PREFIX: Record<SharePayload['kind'], string> = {
  bracket: 'FCB1.',
  picks: 'FCP1.',
  standings: 'FCS1.'
}

export const DEFAULT_BRACKET_FORMAT: BracketFormat = {
  seedRule: 'record',
  reseed: false,
  scoring: { kind: 'league' },
  lineup: 'startersElseOptimal',
  seedBonus: 0,
  tiebreakers: ['bench', 'higherSeed']
}

export const DEFAULT_ROUND_POINTS = [1, 2, 4, 8]
