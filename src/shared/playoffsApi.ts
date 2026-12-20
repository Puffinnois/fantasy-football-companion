/**
 * Playoffs spec §9: what the Playoffs screen asks the main process for. `PlayoffsApi` becomes
 * `Api.playoffs` (src/shared/ipc.ts). Main computes everything; the screen only draws.
 */
import type {
  Bracket,
  ChallengeEntry,
  ChallengeSettings,
  GenerateOptions,
  LeaderboardRow,
  ResolvedBracket,
  SeedRule,
  SharePayload,
  StandingRow,
  TeamOdds,
  TeamWeekScore
} from './playoffs'

export interface PlayoffsTeam {
  rosterId: number
  name: string
  avatar: string | null
  isMe: boolean
}

export interface BracketSummary {
  id: string
  name: string
  source: 'sleeper' | 'custom'
  official: boolean
  revision: number
  hasChallenge: boolean
}

export interface PlayoffsOverview {
  /** Null when no league is imported. */
  leagueId: string | null
  season: number
  nflWeek: number
  seasonComplete: boolean
  teams: PlayoffsTeam[]
  /** Regular-season standings seeded by record (spec §3.3). */
  standings: StandingRow[]
  /** The official bracket first, then Sleeper's, then the other saved ones. */
  brackets: BracketSummary[]
  /** The bracket the page opens on: official, else Sleeper's, else null. */
  defaultBracketId: string | null
  /** Sleeper's playoff settings; fields are null when the league has none. */
  sleeper: {
    startWeek: number | null
    teams: number | null
    /** False until Sleeper publishes its bracket: the Sleeper tab then shows a projected one. */
    published: boolean
  }
}

export interface BracketView {
  bracket: Bracket
  resolved: ResolvedBracket
  /** Built from current standings because Sleeper has not published its bracket yet (spec §9.2). */
  projected: boolean
  /** Differences from the Sleeper bracket, as short labels for the change chips (spec §9.1). */
  changes: string[]
  /** Set when a round uses week 18. */
  week18Warning: string | null
}

export interface MatchPlayer {
  playerId: string
  name: string
  position: string | null
  nflTeam: string | null
  /** The lineup slot it counted in (`QB`, `FLEX`, …), or `BN`. */
  slot: string
  points: number | null
  projected: number | null
  /** Whether it is in the lineup that counts under the bracket's lineup rule. */
  counted: boolean
}

export interface MatchTeamWeek {
  rosterId: number
  week: number
  score: TeamWeekScore | null
  players: MatchPlayer[]
}

/** Both lineups of a match, week by week (spec §9.1 right panel). */
export interface MatchDetail {
  bracketId: string
  matchId: string
  weeks: { week: number; a: MatchTeamWeek | null; b: MatchTeamWeek | null }[]
}

/** What the screen sends to build a bracket; main fills the id, league, season and left-out teams. */
export type NewBracketInput = Omit<GenerateOptions, 'id' | 'leagueId' | 'season' | 'leftOut'>

export interface EntryProblemView {
  code: string
  /** Readable, for the screen. */
  message: string
  matchId?: string
  round?: number
}

export interface ChallengeView {
  bracketId: string
  /** Null when the bracket has no challenge yet. */
  settings: ChallengeSettings | null
  allowedModes: ChallengeSettings['mode'][]
  /** Entries made on the bracket's current revision, the house entry included. */
  entries: ChallengeEntry[]
  /** Entries made on an older revision: shown as "needs new picks", not scored. */
  staleEntries: ChallengeEntry[]
  leaderboard: LeaderboardRow[]
  /** Main rounds locked now. */
  lockedRounds: number[]
}

export type ImportCodeResult =
  | { ok: true; kind: SharePayload['kind']; bracketId: string }
  | {
      ok: false
      /** `malformed`, `otherLeague`, `olderRevision`, `locked`, … */
      reason: string
      message: string
      /** True for a late pick code the commissioner may accept anyway. */
      canAcceptLate: boolean
      problems: EntryProblemView[]
    }

export interface PlayoffsApi {
  overview(): Promise<PlayoffsOverview>
  bracket(bracketId: string): Promise<BracketView>
  matchDetail(bracketId: string, matchId: string): Promise<MatchDetail>
  /** Standings seeded under another rule, for "who would be in" (spec §10). */
  seeds(rule: SeedRule): Promise<StandingRow[]>
  /** A bracket generated but not saved, for the customise panel's live preview. Rejects with a readable message on an impossible format. */
  preview(input: NewBracketInput): Promise<BracketView>
  create(input: NewBracketInput): Promise<BracketView>
  /** A custom copy of any bracket (of the Sleeper one: "copy and change"). */
  copy(bracketId: string, name: string): Promise<BracketView>
  /** Saves an edited custom bracket; main bumps `revision` when the structure changed. */
  save(bracket: Bracket): Promise<BracketView>
  remove(bracketId: string): Promise<void>
  /** Null clears the official bracket. */
  setOfficial(bracketId: string | null): Promise<void>
  /** `winner` null removes the override. */
  setOverride(
    bracketId: string,
    matchId: string,
    winner: number | null,
    note: string
  ): Promise<BracketView>
  /** Title odds (spec §10); may take a moment. */
  odds(bracketId: string): Promise<TeamOdds[]>

  challenge(bracketId: string): Promise<ChallengeView>
  challengeSave(settings: ChallengeSettings): Promise<ChallengeView>
  challengeRemove(bracketId: string): Promise<void>
  /** Saves picks; nothing is stored when `problems` is not empty. */
  entrySave(
    bracketId: string,
    entry: ChallengeEntry
  ): Promise<{ view: ChallengeView; problems: EntryProblemView[] }>
  entryRemove(bracketId: string, entryId: string): Promise<ChallengeView>

  /** A share code for the bracket (with its challenge), one entry's picks, or the standings. */
  exportCode(kind: SharePayload['kind'], bracketId: string, entryId?: string): Promise<string>
  importCode(code: string, acceptLate?: boolean): Promise<ImportCodeResult>
  /** Saves the given rectangle of the window as a PNG through a save dialog; null when cancelled. */
  saveImage(rect: { x: number; y: number; width: number; height: number }): Promise<string | null>
}
