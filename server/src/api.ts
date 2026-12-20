import type { BracketPayload, ChallengeEntry } from '../../src/shared/playoffs'

/** The HTTP contract of the service; README.md describes every endpoint. */

export const API_VERSION = 1
/** Oldest version still answered; older apps are told to update. */
export const MIN_API_VERSION = 1
export const API_VERSION_HEADER = 'x-ffc-api-version'

export type ErrorCode =
  | 'invalid_request'
  | 'payload_too_large'
  | 'not_found'
  | 'method_not_allowed'
  | 'version_required'
  | 'version_unknown'
  | 'update_required'
  | 'unauthorized'
  | 'rate_limited'
  | 'internal'
  // Sleeper and identity
  | 'sleeper_unavailable'
  | 'league_not_found'
  | 'season_over'
  | 'not_in_league'
  | 'verification_not_found'
  | 'verification_expired'
  | 'too_many_attempts'
  | 'code_not_in_team_name'
  | 'not_commissioner'
  | 'join_code_invalid'
  | 'join_code_disabled'
  | 'proof_required'
  | 'already_claimed'
  | 'not_claimed'
  // Bracket and picks
  | 'not_published'
  | 'no_challenge'
  | 'stale_bracket'
  | 'round_locked'
  | 'nothing_to_lock'
  | 'entries_exist'
  | 'entry_not_found'
  | 'too_many_guests'
  | 'conflict'

export interface ErrorResponse {
  error: { code: ErrorCode; message: string; details?: Record<string, unknown> }
}

export type IdentityMethod = 'sleeper' | 'joinCode'

export interface Member {
  sleeperUserId: string
  displayName: string
  teamName: string | null
  commissioner: boolean
  method: IdentityMethod
}

export interface StartVerificationRequest {
  leagueId: string
  sleeperUserId: string
}
export interface StartVerificationResponse {
  /** Secret: only the app that started can finish. Never show it. */
  verificationId: string
  /** To be put in the Sleeper team name, for example `FC-4821`. */
  code: string
  expiresAt: string
  attemptsLeft: number
  /** The member's team name now, so the app can offer to put it back. */
  teamName: string | null
}

export interface CheckVerificationRequest {
  verificationId: string
}
export interface ClaimRequest {
  joinCode: string
  sleeperUserId: string
}
export interface TokenResponse {
  /** Returned once; the service keeps only a hash. */
  token: string
  leagueId: string
  season: number
  member: Member
}

export interface MeResponse {
  leagueId: string
  season: number
  member: Member
}

export interface DiscoverResponse {
  publishedId: string
  revision: number
  joinCodeOnly: boolean
  payload: BracketPayload
  serverTime: string
}

export interface PublishRequest {
  payload: BracketPayload
  /** Needed to replace the bracket by a different one (another id) once entries exist. */
  replaceEntries?: boolean
}
export interface PublishResponse {
  publishedId: string
  joinCode: string
  revision: number
}

export interface SettingsRequest {
  joinCodeOnly?: boolean
  /** Replaces the join code; the old one stops working. */
  rotateJoinCode?: boolean
}
export interface SettingsResponse {
  joinCodeOnly: boolean
  joinCode: string
  revision: number
}

export interface UndoClaimRequest {
  sleeperUserId: string
  /** Keep the entry made under the claim; it is deleted by default. */
  keepEntry?: boolean
}

export interface SaveEntryRequest {
  /** `payload.bracket.revision` the picks were made on. */
  bracketRevision: number
  picks: Record<string, number>
  roundPicks: Record<string, number[]>
  tiebreakGuess: number | null
}
export interface LockRequest {
  round: number
}
export interface GuestRequest {
  name: string
}
export interface EntryResponse {
  entry: ChallengeEntry
}

export interface RoundLock {
  round: number
  at: string
  locked: boolean
}

export interface StateUnchanged {
  changed: false
  revision: number
  serverTime: string
}
export interface StateSnapshot {
  changed: true
  revision: number
  serverTime: string
  publishedId: string
  joinCodeOnly: boolean
  /** Only for the commissioner. */
  joinCode: string | null
  payload: BracketPayload
  /** Main rounds with the lock that applies, under the service's clock. */
  rounds: RoundLock[]
  members: Member[]
  /** Picks of rounds not yet locked are left out, except in the caller's own entries. */
  entries: ChallengeEntry[]
  myEntryId: string | null
}
export type StateResponse = StateUnchanged | StateSnapshot
