import type { KeyStore } from '@main/analyst/keys'
import type { Db } from '@main/db/connection'
import { getSetting, setSetting } from '@main/db/repos/settings'
import type { BracketPayload, ChallengeEntry } from '@shared/playoffs'
import type { OnlineMember, OnlineState } from '@shared/playoffsApi'

/**
 * What the app keeps about the online service, in `app_settings`: the service's address, and per
 * league the sign-in and the last state received.
 */

/** The service's address; not set until the service is deployed. */
export const SETTING_PLAYOFFS_SERVICE = 'playoffs_service_url'
const signInKey = (leagueId: string): string => `playoffs_online_sign_in:${leagueId}`
const cacheKey = (leagueId: string): string => `playoffs_online_state:${leagueId}`

/** The service the released app talks to (deployed 2026-12-20); the setting above replaces it. */
export const DEFAULT_PLAYOFFS_SERVICE = 'https://fantasycompanion-playoffs.puffinn.workers.dev'

/**
 * The address without a trailing slash: the setting, else `fallback`. Null when neither is set, or
 * when it would send a token in clear.
 */
export function serviceAddress(db: Db, fallback: string | null = null): string | null {
  const value = getSetting(db, SETTING_PLAYOFFS_SERVICE)?.trim() || fallback
  if (!value || !URL.canParse(value)) return null
  const url = new URL(value)
  const local = url.hostname === 'localhost' || url.hostname === '127.0.0.1'
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) return null
  return (url.origin + url.pathname).replace(/\/+$/, '')
}

export interface SignIn {
  token: string
  member: OnlineMember
}

interface StoredSignIn {
  /** A token is only ever sent to the service that gave it. */
  address: string
  member: OnlineMember
  /** The token under `safeStorage`, base64. */
  cipher: string
}

function readJson<T>(db: Db, key: string): T | null {
  const value = getSetting(db, key)
  if (!value) return null
  try {
    return JSON.parse(value) as T
  } catch {
    return null
  }
}

const remove = (db: Db, key: string): void => {
  db.prepare('DELETE FROM app_settings WHERE key = ?').run(key)
}

export function saveSignIn(
  db: Db,
  keys: KeyStore,
  leagueId: string,
  address: string,
  { token, member }: SignIn
): void {
  const cipher = Buffer.from(keys.encrypt(token)).toString('base64')
  setSetting(db, signInKey(leagueId), JSON.stringify({ address, member, cipher }))
}

/** Null when signed out, signed in to another service, or the token cannot be decrypted here. */
export function getSignIn(
  db: Db,
  keys: KeyStore,
  leagueId: string,
  address: string
): SignIn | null {
  const stored = readJson<StoredSignIn>(db, signInKey(leagueId))
  if (stored?.address !== address) return null
  try {
    const token = keys.decrypt(new Uint8Array(Buffer.from(stored.cipher, 'base64')))
    return { token, member: stored.member }
  } catch {
    return null
  }
}

export const deleteSignIn = (db: Db, leagueId: string): void => remove(db, signInKey(leagueId))

/** The last state received, so the page works offline. */
export interface OnlineCache {
  /** The service it came from. */
  address: string
  published: { publishedId: string; payload: BracketPayload } | null
  /** The state's revision, for "changes since"; null asks for all of it. */
  revision: number | null
  joinCode: string | null
  joinCodeOnly: boolean
  rounds: OnlineState['rounds']
  members: OnlineMember[]
  entries: ChallengeEntry[]
  myEntryId: string | null
  syncedAt: string | null
  /** Published from this computer: its bracket is the original, never to be overwritten. */
  publishedHere: boolean
}

export const emptyCache = (address: string): OnlineCache => ({
  address,
  published: null,
  revision: null,
  joinCode: null,
  joinCodeOnly: false,
  rounds: [],
  members: [],
  entries: [],
  myEntryId: null,
  syncedAt: null,
  publishedHere: false
})

export function getCache(db: Db, leagueId: string, address: string): OnlineCache {
  const stored = readJson<OnlineCache>(db, cacheKey(leagueId))
  return stored?.address === address ? stored : emptyCache(address)
}

export const saveCache = (db: Db, leagueId: string, cache: OnlineCache): void =>
  setSetting(db, cacheKey(leagueId), JSON.stringify(cache))

export const deleteCache = (db: Db, leagueId: string): void => remove(db, cacheKey(leagueId))

/** The service's id of a bracket, when it is the published one (spec §5, `published_id`). */
export function getPublishedId(db: Db, bracketId: string): string | null {
  const row = db.prepare('SELECT published_id FROM brackets WHERE id = ?').get(bracketId) as
    { published_id: string | null } | undefined
  return row?.published_id ?? null
}

/** Marks the league's one published bracket; null clears the mark. Wrap in `withTransaction`. */
export function setPublishedId(
  db: Db,
  leagueId: string,
  season: number,
  mark: { bracketId: string; publishedId: string } | null
): void {
  db.prepare(
    `UPDATE brackets SET published_id = NULL
     WHERE league_id = ? AND season = ? AND published_id IS NOT NULL`
  ).run(leagueId, season)
  if (mark)
    db.prepare('UPDATE brackets SET published_id = ? WHERE id = ?').run(
      mark.publishedId,
      mark.bracketId
    )
}
