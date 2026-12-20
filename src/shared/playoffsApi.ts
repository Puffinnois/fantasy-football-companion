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

/** One refusal or failure of the online service (spec §8). */
export interface OnlineError {
  /**
   * The service's own code (server/README.md: `update_required`, `round_locked`, `entries_exist`,
   * `stale_bracket`, `code_not_in_team_name`, …) or one of the app's: `not_configured`,
   * `unreachable`, `bad_response`, `not_signed_in`, `no_league`, `no_user`, `no_key_store`,
   * `no_verification`, `no_official`, `no_schedule`, `other_league`, `other_bracket`,
   * `not_installed`, `local_newer`, `not_your_entry`, `invalid_picks`, `invalid_bracket`,
   * `league_changed`, `failed`.
   */
  code: string
  /** Readable, for the screen. */
  message: string
  /** `round_locked`: the rounds that cannot change any more. */
  rounds?: number[]
  /** `code_not_in_team_name`: tries left with this code. */
  attemptsLeft?: number
  /** `invalid_picks`: what is wrong, as in `entrySave`. */
  problems?: EntryProblemView[]
}

/** What every online method resolves to; none of them rejects for a refusal. */
export type OnlineResult<T = object> = ({ ok: true } & T) | { ok: false; error: OnlineError }

/** A sign-in under way: the member puts `code` in their Sleeper team name. */
export interface OnlineVerification {
  code: string
  expiresAt: string
  attemptsLeft: number
  /** The team name before the code, to remind the member to put it back; null without one. */
  teamName: string | null
}

export interface OnlineMember {
  sleeperUserId: string
  displayName: string
  teamName: string | null
  commissioner: boolean
  /** `joinCode`: came in with the join code; the commissioner can undo it. */
  method: 'sleeper' | 'joinCode'
}

export interface OnlinePublished {
  publishedId: string
  bracketId: string
  name: string
  /** `Bracket.revision` as published. */
  revision: number
  /** It is the bracket `state` was asked about. */
  isThis: boolean
  /** It is on this computer; if not, offer `importPublished`. */
  installed: boolean
  /** The commissioner's copy differs from what is published: offer `publish` again. */
  needsPublish: boolean
}

/** Everything the screen draws of the online service, from memory and disk: no network call. */
export interface OnlineState {
  /** False while the app has no service address: hide the online parts. */
  configured: boolean
  signedIn: boolean
  /** Null when not signed in. */
  me: OnlineMember | null
  /** The signed-in member proved to be the league's commissioner. */
  commissioner: boolean
  /** The sign-in waiting for its code, if any. */
  verification: OnlineVerification | null
  /** Null when nothing is published, or not known yet: see `discover`. */
  published: OnlinePublished | null
  /** Only for the commissioner. */
  joinCode: string | null
  /** Members may claim their team with the join code, without the Sleeper proof. */
  joinCodeOnly: boolean
  /** Main rounds with the service's lock times; empty without a challenge. */
  rounds: { round: number; at: string; locked: boolean }[]
  /** Everyone who has joined, entry or not. */
  members: OnlineMember[]
  /** Who has an entry, and which rounds are locked in it. Guests have no Sleeper user. */
  entries: {
    entryId: string
    name: string
    sleeperUserId: string | null
    lockedRounds: number[]
  }[]
  /** My entry's id in `ChallengeView.entries`; null before my first picks are saved online. */
  myEntryId: string | null
  /** When the service last answered `sync`, ISO 8601: what is shown is this old. */
  lastSyncAt: string | null
  /** Why the last `sync` failed; null once one works. */
  lastError: OnlineError | null
}

/** The online service (spec §8), for the active league. The device token never leaves main. */
export interface PlayoffsOnlineApi {
  /** The one view to draw from; read it again after any method below. */
  state(bracketId: string | null): Promise<OnlineState>
  /** Asks for a code to put in the Sleeper team name. A new call replaces the code before. */
  signInStart(): Promise<OnlineResult<{ verification: OnlineVerification }>>
  /**
   * The member says the code is in the team name. Call it on a button, not in a loop: tries are
   * limited. Once signed in it also syncs.
   */
  signInCheck(): Promise<OnlineResult>
  /** Signs in with the league's join code, where the commissioner allows it (`joinCodeOnly`). */
  joinClaim(joinCode: string): Promise<OnlineResult>
  /** Signs out on this computer, even when the service cannot be reached. */
  signOut(): Promise<OnlineResult>

  /**
   * Commissioner: publishes the official bracket with its challenge, or its changes. `entries_exist`
   * means another bracket is published and has picks: ask, then call with `replaceEntries` true.
   */
  publish(replaceEntries?: boolean): Promise<OnlineResult>
  /** Commissioner: the join-code mode, and a new join code. */
  settings(change: { joinCodeOnly?: boolean; rotateJoinCode?: boolean }): Promise<OnlineResult>
  /** Commissioner: signs out a member who came in with the join code, and deletes their entry. */
  claimUndo(sleeperUserId: string, keepEntry?: boolean): Promise<OnlineResult>
  /** Commissioner: deletes everything the service holds about the league, and signs out. */
  leagueDelete(): Promise<OnlineResult>

  /** Looks for a published bracket of this league, or by join code; needs no sign-in. */
  discover(joinCode?: string): Promise<OnlineResult<{ published: OnlinePublished }>>
  /**
   * Saves the published bracket as a custom bracket here, with its challenge. From then on `sync`
   * keeps it equal to what is published: to change it, make a copy. The commissioner's own bracket
   * is overwritten only by a newer revision, published from another computer.
   */
  importPublished(joinCode?: string): Promise<OnlineResult<{ bracketId: string }>>

  /**
   * Saves my picks on the service, as a draft until the lock. Use it in place of `entrySave` for my
   * entry on the published bracket. Read `challenge` again after it.
   */
  entrySave(bracketId: string, entry: ChallengeEntry): Promise<OnlineResult>
  /** Locks my saved picks of a round before its time; in `full` mode, all of them. Not undoable. */
  entryLock(bracketId: string, round: number): Promise<OnlineResult>

  /**
   * Asks for what changed and stores it. Main runs no timer: call it every 60 seconds while the page
   * is open. `changed`: read `state`, `bracket` and `challenge` again.
   */
  sync(): Promise<OnlineResult<{ changed: boolean }>>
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

  /** The online service (spec §8): sign-in, publishing, live picks. */
  online: PlayoffsOnlineApi
}
