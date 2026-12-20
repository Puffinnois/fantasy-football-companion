import type { BracketPayload } from '../../src/shared/playoffs'
import type { IdentityMethod, Member } from './api'
import type { SleeperUser } from './sleeper'

/**
 * Storage as the service sees it. Each method is one atomic step; a write that depends on what was
 * read before takes the versions it read and answers false when they no longer hold.
 */

export interface SettledLock {
  round: number
  at: string
}

export interface LeagueRow {
  leagueId: string
  season: number
  revision: number
  publishRevision: number
  joinCodeOnly: boolean
  /** Null until the first publish. */
  published: { publishedId: string; joinCode: string; payload: BracketPayload } | null
  /** Rounds whose lock time has passed; they never open again for this bracket. */
  settled: SettledLock[]
}

export interface EntryRow {
  id: string
  leagueId: string
  /** Null for a guest. */
  userId: string | null
  name: string
  picks: Record<string, number>
  roundPicks: Record<string, number[]>
  tiebreakGuess: number | null
  bracketRevision: number
  /** Round → time, for rounds the member locked before their lock time. */
  earlyLocks: Record<string, string>
  version: number
}

export interface Verification {
  idHash: string
  leagueId: string
  season: number
  userId: string
  code: string
  attempts: number
  createdAt: number
  expiresAt: number
  consumed: boolean
}

export interface TokenGrant {
  tokenHash: string
  leagueId: string
  season: number
  purgeAt: number
  member: Member
  now: number
}

export interface Session {
  tokenHash: string
  leagueId: string
  method: IdentityMethod
  member: Member
}

export interface EntryGuard {
  publishRevision: number
  /** Version the entry had when read; null when it did not exist. */
  version: number | null
  /** Rounds the write changes: none may have been settled meanwhile. */
  rounds: number[]
}

export interface PublishWrite {
  leagueId: string
  /** `publishRevision` as read. */
  expected: number
  publishedId: string
  joinCode: string
  payload: BracketPayload
  /** Another bracket: entries and settled locks go. */
  reset: boolean
  /** Structure changed: early locks of rounds still open are lifted so members can pick again. */
  reopen: boolean
}

export interface Store {
  recentVerifications(userId: string): Promise<{ code: string; createdAt: number }[]>
  /** False when this user was already given this code. */
  addVerification(v: Omit<Verification, 'attempts' | 'consumed'>): Promise<boolean>
  getVerification(idHash: string): Promise<Verification | null>
  /** Counts one attempt; false when there is none left. */
  spendAttempt(idHash: string, max: number): Promise<boolean>
  /** Uses up the verification and stores the token, or false when it was used already. */
  grantByProof(idHash: string, grant: TokenGrant): Promise<boolean>
  /** False when the user is proven already, or someone holds a token for them. */
  grantByJoinCode(grant: TokenGrant): Promise<boolean>

  findSession(tokenHash: string): Promise<Session | null>
  deleteToken(tokenHash: string): Promise<void>
  listMembers(leagueId: string): Promise<Member[]>
  /** Brings names and the commissioner up to date; signs out members no longer in the league. */
  syncMembers(leagueId: string, users: SleeperUser[]): Promise<void>
  undoClaim(leagueId: string, userId: string, keepEntry: boolean): Promise<boolean>

  getLeague(leagueId: string): Promise<LeagueRow | null>
  getLeagueByJoinCode(joinCode: string): Promise<LeagueRow | null>
  settleLocks(leagueId: string, publishRevision: number, locks: SettledLock[]): Promise<void>
  publish(write: PublishWrite): Promise<boolean>
  saveSettings(leagueId: string, joinCodeOnly: boolean, joinCode: string): Promise<void>
  deleteLeague(leagueId: string): Promise<void>

  listEntries(leagueId: string): Promise<EntryRow[]>
  saveEntry(entry: Omit<EntryRow, 'earlyLocks' | 'version'>, guard: EntryGuard): Promise<boolean>
  lockEntry(entry: EntryRow, locks: SettledLock[], publishRevision: number): Promise<boolean>
  deleteGuest(leagueId: string, entryId: string): Promise<boolean>

  /** Leagues past their date, and verifications created before `verificationsBefore`. */
  purge(now: number, verificationsBefore: number): Promise<{ leagues: number }>
}
