/** Pure view helpers of the Playoffs screen's online parts (playoffs spec §8). */
import type { ChallengeEntry, ChallengeSettings } from '@shared/playoffs'
import type { OnlineError, OnlineMember, OnlineState } from '@shared/playoffsApi'
import { relativeTime } from './format'

/** The published bracket is the one open here, and this computer has it. */
export function onPublished(online: OnlineState | null, bracketId: string | null): boolean {
  const p = online?.configured ? online.published : null
  return p !== null && p !== undefined && p.installed && p.bracketId === bracketId
}

/** An imported published bracket follows the commissioner's: it is read only here. */
export function follows(online: OnlineState | null, bracketId: string | null): boolean {
  return onPublished(online, bracketId) && !online?.commissioner
}

export function isMyEntry(online: OnlineState | null, entry: ChallengeEntry | null): boolean {
  if (!online?.me || !entry || entry.house) return false
  return entry.id === online.myEntryId || entry.sleeperUserId === online.me.sleeperUserId
}

/**
 * Who may change an entry here. On the published bracket: the member their own, and the
 * commissioner those typed in on this computer. Elsewhere: whoever runs the local challenge.
 */
export function mayEdit(
  online: OnlineState | null,
  bracketId: string | null,
  entry: ChallengeEntry
): boolean {
  if (entry.house) return false
  if (!onPublished(online, bracketId)) return true
  if (isMyEntry(online, entry)) return true
  return Boolean(online?.commissioner) && !online?.entries.some((e) => e.entryId === entry.id)
}

/** Rounds nobody can pick any more, plus those this entry was locked for before its time. */
export function lockedFor(
  lockedRounds: number[],
  online: OnlineState | null,
  entry: ChallengeEntry | null
): number[] {
  const out = new Set(lockedRounds)
  for (const r of online?.rounds ?? []) if (r.locked) out.add(r.round)
  for (const r of Object.keys(entry?.lockedRounds ?? {})) out.add(Number(r))
  return [...out].sort((a, b) => a - b)
}

const TOO_OLD = ['update_required', 'version_required']
export const needsUpdate = (error: OnlineError | null): boolean =>
  error !== null && TOO_OLD.includes(error.code)

export interface SyncLine {
  text: string
  tone: 'good' | 'warn' | 'bad'
  /** Two words at most, for the toolbar. */
  short: string
}

/** "Synced 2 min ago", "Offline, showing data from 2 h ago", "Update required: …". */
export function syncLine(
  online: Pick<OnlineState, 'lastError' | 'lastSyncAt'>,
  now?: number
): SyncLine {
  const { lastError, lastSyncAt } = online
  const age = lastSyncAt === null ? null : relativeTime(lastSyncAt, now)
  if (lastError === null)
    return age === null
      ? { text: 'Not synced yet', tone: 'warn', short: 'Online' }
      : { text: `Synced ${age}`, tone: 'good', short: 'Online' }
  if (needsUpdate(lastError))
    return {
      text: `Update required: ${lastError.message}`,
      tone: 'bad',
      short: 'Update required'
    }
  const from = age === null ? '' : `, showing data from ${age}`
  if (lastError.code === 'unreachable')
    return { text: `Offline${from}`, tone: 'warn', short: 'Offline' }
  return {
    text: `Last sync failed${from}: ${lastError.message}`,
    tone: 'bad',
    short: 'Sync failed'
  }
}

export interface MemberRow {
  key: string
  name: string
  member: OnlineMember | null
  isMe: boolean
  /** Null without an entry; else the rounds locked in it. */
  lockedRounds: number[] | null
}

/** Everyone who joined, then entries without a member (guests), each with the rounds locked. */
export function memberRows(online: OnlineState): MemberRow[] {
  const rows: MemberRow[] = online.members.map((m) => ({
    key: m.sleeperUserId,
    name: m.displayName,
    member: m,
    isMe: m.sleeperUserId === online.me?.sleeperUserId,
    lockedRounds:
      online.entries.find((e) => e.sleeperUserId === m.sleeperUserId)?.lockedRounds ?? null
  }))
  const joined = new Set(online.members.map((m) => m.sleeperUserId))
  for (const e of online.entries)
    if (e.sleeperUserId === null || !joined.has(e.sleeperUserId))
      rows.push({
        key: e.entryId,
        name: e.name,
        member: null,
        isMe: e.entryId === online.myEntryId,
        lockedRounds: e.lockedRounds
      })
  return rows
}

/** "No picks yet", "Still picking", "Locked" or the locked rounds by name. */
export function lockText(
  lockedRounds: number[] | null,
  mode: ChallengeSettings['mode'] | null,
  titleOf: (round: number) => string
): string {
  if (lockedRounds === null) return 'No picks yet'
  if (lockedRounds.length === 0) return 'Still picking'
  if (mode === 'full') return 'Locked'
  return `Locked: ${[...lockedRounds]
    .sort((a, b) => a - b)
    .map(titleOf)
    .join(', ')}`
}

/** The question before a lock: what is missing, and that it is final. */
export function lockQuestion(
  progress: { made: number; of: number },
  guessMissing: boolean,
  what: string
): string {
  const left = progress.of - progress.made
  const missing = [
    left > 0 ? `${left} of ${progress.of} picks` : null,
    guessMissing ? 'the tiebreak guess' : null
  ].filter(Boolean)
  const start =
    missing.length > 0 ? `Missing: ${missing.join(' and ')}. Lock ${what} anyway?` : `Lock ${what}?`
  return `${start} This cannot be undone.`
}

/** What to offer about a published bracket this computer lacks, or has an older version of. */
export function publishedOffer(
  online: OnlineState | null,
  local: { bracketId: string; revision: number } | null
): 'import' | 'update' | null {
  const p = online?.configured ? online.published : null
  if (!p) return null
  if (!p.installed) return 'import'
  // Signed in, `sync` brings a new version by itself; the commissioner's copy is the original.
  if (online?.signedIn || local?.bracketId !== p.bracketId) return null
  return p.revision > local.revision ? 'update' : null
}
