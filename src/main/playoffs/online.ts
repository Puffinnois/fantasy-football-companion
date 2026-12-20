import type { KeyStore } from '@main/analyst/keys'
import { withTransaction } from '@main/db/connection'
import { getBracket, listBrackets, saveBracket } from '@main/db/repos/brackets'
import {
  deleteChallengeEntry,
  getChallenge,
  listChallengeEntries,
  saveChallengeEntry
} from '@main/db/repos/challenges'
import { getSetting, SETTING_MY_USER } from '@main/db/repos/settings'
import type { Bracket, ChallengeEntry } from '@shared/playoffs'
import type {
  OnlineError,
  OnlinePublished,
  OnlineResult,
  OnlineState,
  OnlineVerification,
  PlayoffsOnlineApi
} from '@shared/playoffsApi'
import type { TokenResponse } from '../../../server/src/api'
import { challengeSettings, problemView, saveSettings } from './appChallenge'
import { createContext } from './appContext'
import type { PlayoffsDeps } from './appData'
import { checkCustom, cleanCustom } from './appViews'
import { validateEntry } from './challenge'
import {
  bracketContent,
  challengeContent,
  readEntries,
  readMember,
  readPayload,
  readSnapshot,
  Refused
} from './onlineCheck'
import { createOnlineClient, failure, type Answer, type OnlineClient } from './onlineClient'
import {
  deleteCache,
  deleteSignIn,
  emptyCache,
  getCache,
  getPublishedId,
  getSignIn,
  saveCache,
  saveSignIn,
  serviceAddress,
  setPublishedId,
  type OnlineCache,
  type SignIn
} from './onlineStore'

export interface OnlineDeps extends PlayoffsDeps {
  /** Electron's `safeStorage`: the device token is stored only encrypted. */
  keys: KeyStore
  fetch?: typeof fetch
  /** The service used while the address setting is empty; without one the online parts are off. */
  defaultAddress?: string | null
}

/** The same methods as the screen's, except that `state` answers at once. */
export interface PlayoffsOnline extends Omit<PlayoffsOnlineApi, 'state'> {
  state(bracketId: string | null): OnlineState
  /** The league's stored data changed: load it again for the next call. */
  invalidate(): void
}

/** The league a call is for, held through its requests. */
interface Call {
  leagueId: string
  season: number
  address: string
  client: OnlineClient
}

interface Pending extends OnlineVerification {
  leagueId: string
  /** Secret: whoever has it can finish the sign-in. Kept in memory only. */
  verificationId: string
}

const refusal = (code: string, message: string, over: Partial<OnlineError> = {}): Refused =>
  new Refused({ code, message, ...over })

const NOT_CONFIGURED = (): Refused =>
  refusal('not_configured', 'The online service is not set up in this version of the app.')

function value<T>(answer: Answer<T>): T {
  if (!answer.ok) throw new Refused(answer.error)
  return answer.value
}

const errorOf = (err: unknown): OnlineError =>
  err instanceof Refused
    ? err.error
    : { code: 'failed', message: err instanceof Error ? err.message : String(err) }

const isCode = (err: unknown, ...codes: string[]): boolean =>
  err instanceof Refused && codes.includes(err.error.code)

/**
 * The app's side of the online service (playoffs spec §8) for the active league: signing in,
 * publishing, picks and the copy of the service's state kept here. Nothing runs by itself: the
 * screen asks for each `sync`.
 */
export function createPlayoffsOnline(deps: OnlineDeps): PlayoffsOnline {
  const { db, keys } = deps
  const app = createContext(deps)
  let pending: Pending | null = null
  /** The last sync's failure by league, until one works. */
  const syncErrors = new Map<string, OnlineError>()

  // --- plumbing ---

  /** One at a time, so that a slow answer never overwrites what a later call stored. */
  let queue: Promise<unknown> = Promise.resolve()
  function run<T extends object>(work: () => Promise<T>): Promise<OnlineResult<T>> {
    const result = queue.then(async (): Promise<OnlineResult<T>> => {
      try {
        return { ok: true, ...(await work()) }
      } catch (err) {
        return { ok: false, error: errorOf(err) }
      }
    })
    queue = result
    return result
  }

  function begin(): Call {
    const address = serviceAddress(db, deps.defaultAddress ?? null)
    if (!address) throw NOT_CONFIGURED()
    const data = app.dataOrNull()
    if (!data) throw refusal('no_league', 'Import your league first.')
    const { leagueId, season } = data
    return { leagueId, season, address, client: createOnlineClient({ address, fetch: deps.fetch }) }
  }

  /** The user can switch leagues while a request is on its way: its answer is then dropped. */
  function stillActive({ leagueId }: Call): void {
    if (deps.leagueId() !== leagueId)
      throw refusal('league_changed', 'The league was changed in the meantime. Try again.')
  }

  const signInOf = (c: Call): SignIn | null => getSignIn(db, keys, c.leagueId, c.address)
  const cacheOf = (c: Call): OnlineCache => getCache(db, c.leagueId, c.address)
  const keep = (c: Call, change: Partial<OnlineCache>): OnlineCache => {
    const next = { ...cacheOf(c), ...change }
    saveCache(db, c.leagueId, next)
    return next
  }

  /** Forgets the sign-in, and what only a signed-in member may see. The next one asks for all. */
  function forget(c: Call): void {
    deleteSignIn(db, c.leagueId)
    keep(c, { revision: null, joinCode: null, myEntryId: null })
  }

  /** A request with the device token; a token the service no longer knows is dropped. */
  async function asMember<T>(c: Call, request: (token: string) => Promise<Answer<T>>): Promise<T> {
    const signIn = signInOf(c)
    if (!signIn) throw refusal('not_signed_in', 'Sign in to the online service first.')
    const answer = await request(signIn.token)
    if (!answer.ok && answer.error.code === 'unauthorized') forget(c)
    stillActive(c)
    return value(answer)
  }

  function isCommissioner(c: Call, cache: OnlineCache): boolean {
    const me = signInOf(c)?.member
    if (me?.method !== 'sleeper') return false
    const now = cache.members.find((m) => m.sleeperUserId === me.sleeperUserId)
    return (now ?? me).commissioner
  }

  /** This computer holds the original: what is published comes from here. */
  const isSource = (c: Call, cache: OnlineCache): boolean =>
    cache.publishedHere || isCommissioner(c, cache)

  // --- the published bracket on this computer ---

  const inLeague = (c: Call, bracketId: string): Bracket | null => {
    const bracket = getBracket(db, bracketId)
    return bracket?.leagueId === c.leagueId && bracket.season === c.season ? bracket : null
  }

  /** The local copy that follows the service: marked as published, or still equal to it. */
  function localCopy(c: Call, cache: OnlineCache): Bracket | null {
    const sent = cache.published?.payload.bracket
    const stored = sent ? inLeague(c, sent.id) : null
    if (!sent || stored?.source !== 'custom') return null
    const follows =
      getPublishedId(db, stored.id) !== null ||
      isSource(c, cache) ||
      bracketContent(stored) === bracketContent(sent)
    return follows ? stored : null
  }

  function dropServiceEntries(bracketId: string, keepIds: ReadonlySet<string>): void {
    for (const e of listChallengeEntries(db, bracketId))
      if (e.origin === 'service' && !keepIds.has(e.id)) deleteChallengeEntry(db, bracketId, e.id)
  }

  /** The service's entries, beside any typed in here. One entry per league user: theirs counts. */
  function storeEntries(bracketId: string, entries: ChallengeEntry[]): void {
    if (!getChallenge(db, bracketId)) return
    const users = new Set(entries.flatMap((e) => e.sleeperUserId ?? []))
    for (const e of listChallengeEntries(db, bracketId))
      if (e.origin !== 'service' && e.sleeperUserId !== null && users.has(e.sleeperUserId))
        deleteChallengeEntry(db, bracketId, e.id)
    for (const e of entries) saveChallengeEntry(db, bracketId, e, app.now())
  }

  /**
   * Brings this computer in line with `cache`. A copy follows what is published. The source's
   * bracket and challenge stay as they are, unless the commissioner published a newer revision from
   * another computer. `install` puts the bracket here if it is not yet.
   */
  function apply(c: Call, cache: OnlineCache, install = false): void {
    if (!cache.published) return
    const { publishedId, payload } = cache.published
    const copy = localCopy(c, cache)
    if (!copy && !install) return
    if (payload.bracket.source !== 'custom')
      throw refusal('invalid_bracket', 'The published bracket is not a custom bracket.')
    const sent = cleanCustom(payload.bracket)
    try {
      checkCustom(app.data(), sent)
    } catch (err) {
      throw refusal('invalid_bracket', errorOf(err).message)
    }
    if (!copy) {
      const stored = getBracket(db, sent.id)
      if (stored && (stored.source !== 'custom' || !inLeague(c, sent.id)))
        throw refusal('invalid_bracket', 'The published bracket has the id of another bracket.')
      if (stored && stored.revision > sent.revision)
        throw refusal(
          'local_newer',
          'Your copy of this bracket was changed here. Copy it under another name and delete it, then import the published one.'
        )
    }
    const follow = !copy || !isSource(c, cache) || sent.revision > copy.revision
    withTransaction(db, () => {
      if (follow) {
        if (!copy || bracketContent(copy) !== bracketContent(sent)) saveBracket(db, sent, app.now())
        if (payload.challenge) saveSettings(app, sent, payload.challenge)
      }
      setPublishedId(db, c.leagueId, c.season, { bracketId: sent.id, publishedId })
      dropServiceEntries(sent.id, new Set(cache.entries.map((e) => e.id)))
      storeEntries(sent.id, cache.entries)
    })
  }

  // --- sync ---

  /** True when the service had something new. */
  async function pull(c: Call): Promise<boolean> {
    const before = cacheOf(c)
    let answer
    try {
      answer = await asMember(c, (token) => c.client.state(token, before.revision))
    } catch (err) {
      if (!isCode(err, 'not_published')) throw err
      const { address, publishedHere } = before
      keep(c, { ...emptyCache(address), publishedHere, syncedAt: app.now() })
      return before.published !== null
    }
    if (!answer.changed) {
      apply(c, keep(c, { syncedAt: app.now() }))
      return false
    }
    const snapshot = readSnapshot(answer, c)
    const old = before.published?.payload.bracket.id
    const next = keep(c, { ...snapshot, syncedAt: app.now() })
    // Another bracket was published in its place: the service deleted the old one's entries.
    if (old !== undefined && old !== snapshot.published?.payload.bracket.id)
      dropServiceEntries(old, new Set())
    apply(c, next)
    return true
  }

  async function syncNow(c: Call): Promise<boolean> {
    try {
      const changed = await pull(c)
      syncErrors.delete(c.leagueId)
      return changed
    } catch (err) {
      if (!isCode(err, 'not_signed_in', 'league_changed')) {
        syncErrors.set(c.leagueId, errorOf(err))
      }
      throw err
    }
  }

  /** After something that worked: a failure here is shown as the state's `lastError` only. */
  const refresh = (c: Call): Promise<unknown> => syncNow(c).catch(() => undefined)

  let syncing: Promise<OnlineResult<{ changed: boolean }>> | null = null

  // --- signing in ---

  function me(): string {
    const id = getSetting(db, SETTING_MY_USER)
    if (!id)
      throw refusal(
        'no_user',
        'The app does not know your Sleeper account: import the league again.'
      )
    return id
  }

  function needKeyStore(): void {
    if (!keys.available())
      throw refusal(
        'no_key_store',
        'This computer cannot store the sign-in safely (no system keyring), so you cannot sign in.'
      )
  }

  async function finishSignIn(c: Call, answer: TokenResponse): Promise<void> {
    if (typeof answer.token !== 'string' || answer.leagueId !== c.leagueId)
      throw new Refused(failure('bad_response'))
    const member = readMember(answer.member)
    saveSignIn(db, keys, c.leagueId, c.address, { token: answer.token, member })
    // Another member sees other picks: start from the whole state.
    keep(c, { revision: null, joinCode: null, myEntryId: null })
    await refresh(c)
  }

  const pendingFor = (leagueId: string | null): Pending | null =>
    pending?.leagueId === leagueId && Date.parse(pending.expiresAt) > Date.parse(app.now())
      ? pending
      : null

  const verificationView = (p: Pending): OnlineVerification => ({
    code: p.code,
    expiresAt: p.expiresAt,
    attemptsLeft: p.attemptsLeft,
    teamName: p.teamName
  })

  // --- views ---

  function publishedView(c: Call, cache: OnlineCache, bracketId: string | null): OnlinePublished {
    const { publishedId, payload } = cache.published!
    const { bracket, challenge } = payload
    const official = listBrackets(db, c.leagueId, c.season).find((b) => b.official)
    const needsPublish =
      isCommissioner(c, cache) &&
      official !== undefined &&
      (bracketContent(official) !== bracketContent(bracket) ||
        challengeContent(challengeSettings(app, official)) !== challengeContent(challenge))
    return {
      publishedId,
      bracketId: bracket.id,
      name: bracket.name,
      revision: bracket.revision,
      isThis: bracket.id === bracketId,
      installed: localCopy(c, cache) !== null,
      needsPublish
    }
  }

  /** The bracket published for the league, or under a join code; kept when nothing newer is. */
  async function find(c: Call, joinCode?: string): Promise<OnlineCache> {
    const by = joinCode?.trim() ? { joinCode: joinCode.trim() } : c
    const answer = await c.client.published(by)
    stillActive(c)
    const found = value(answer)
    if (typeof found.publishedId !== 'string') throw new Refused(failure('bad_response'))
    const payload = readPayload(found.payload, c)
    const published = { publishedId: found.publishedId, payload }
    const joinCodeOnly = found.joinCodeOnly === true
    const cache = cacheOf(c)
    const same = cache.published?.payload.bracket.id === payload.bracket.id
    // The revision stays: the next sync still has to bring what changed besides the bracket.
    return keep(c, { published, joinCodeOnly, ...(same ? {} : { entries: [], revision: null }) })
  }

  // --- picks ---

  /** My picks go to the published bracket only, checked here as far as the app knows better. */
  function checkTarget(c: Call, bracketId: string): Bracket {
    const cache = cacheOf(c)
    if (cache.published && cache.published.payload.bracket.id !== bracketId)
      throw refusal('other_bracket', 'This is not the published bracket: its picks stay here.')
    const copy = cache.published && localCopy(c, cache)
    if (!copy)
      throw refusal('not_installed', 'Import the published bracket first, then make your picks.')
    return copy
  }

  async function storeMine(
    c: Call,
    bracket: Bracket,
    request: (token: string) => ReturnType<OnlineClient['saveEntry']>
  ): Promise<void> {
    let answer
    try {
      answer = await asMember(c, request)
    } catch (err) {
      // Bring the new bracket, so that the member can pick again right away.
      if (isCode(err, 'stale_bracket', 'no_challenge', 'not_published')) await refresh(c)
      throw err
    }
    const cache = cacheOf(c)
    if (!cache.published) throw new Refused(failure('bad_response'))
    const [entry] = readEntries([answer.entry], cache.published.payload, app.now())
    if (!entry) throw new Refused(failure('bad_response'))
    withTransaction(db, () => storeEntries(bracket.id, [entry]))
    keep(c, {
      entries: [...cache.entries.filter((e) => e.id !== entry.id), entry],
      myEntryId: entry.id
    })
  }

  return {
    invalidate: app.invalidate,

    state(bracketId) {
      const address = serviceAddress(db, deps.defaultAddress ?? null)
      const leagueId = deps.leagueId()
      const empty: OnlineState = {
        configured: address !== null,
        signedIn: false,
        me: null,
        commissioner: false,
        verification: null,
        published: null,
        joinCode: null,
        joinCodeOnly: false,
        rounds: [],
        members: [],
        entries: [],
        myEntryId: null,
        lastSyncAt: null,
        lastError: null
      }
      if (!address || !app.dataOrNull()) return empty
      const c = begin()
      const cache = cacheOf(c)
      const signIn = signInOf(c)
      const member = cache.members.find((m) => m.sleeperUserId === signIn?.member.sleeperUserId)
      const waiting = pendingFor(leagueId)
      const now = Date.parse(app.now())
      return {
        ...empty,
        signedIn: signIn !== null,
        me: signIn && (member ?? signIn.member),
        commissioner: isCommissioner(c, cache),
        verification: waiting && verificationView(waiting),
        published: cache.published && publishedView(c, cache, bracketId),
        joinCode: cache.joinCode,
        joinCodeOnly: cache.joinCodeOnly,
        rounds: cache.rounds.map((r) => ({ ...r, locked: r.locked || Date.parse(r.at) <= now })),
        members: cache.members,
        entries: cache.entries.map((e) => ({
          entryId: e.id,
          name: e.name,
          sleeperUserId: e.sleeperUserId,
          lockedRounds: Object.keys(e.lockedRounds).map(Number)
        })),
        myEntryId: cache.myEntryId,
        lastSyncAt: cache.syncedAt,
        lastError: syncErrors.get(c.leagueId) ?? null
      }
    },

    signInStart: () =>
      run(async () => {
        const c = begin()
        needKeyStore()
        const answer = await c.client.verifyStart({ leagueId: c.leagueId, sleeperUserId: me() })
        stillActive(c)
        const { verificationId, code, expiresAt, attemptsLeft, teamName } = value(answer)
        pending = { leagueId: c.leagueId, verificationId, code, expiresAt, attemptsLeft, teamName }
        return { verification: verificationView(pending) }
      }),

    signInCheck: () =>
      run(async () => {
        const c = begin()
        needKeyStore()
        const waiting = pendingFor(c.leagueId)
        if (!waiting) throw refusal('no_verification', 'The code has expired. Start again.')
        const answer = await c.client.verifyCheck({ verificationId: waiting.verificationId })
        stillActive(c)
        if (!answer.ok) {
          const { code, attemptsLeft } = answer.error
          if (attemptsLeft !== undefined) pending = { ...waiting, attemptsLeft }
          if (code === 'verification_expired' || code === 'verification_not_found') pending = null
          if (code === 'too_many_attempts') {
            pending = null
            throw refusal(code, 'Too many tries with this code. Start again for a new one.')
          }
        }
        const signedIn = value(answer)
        pending = null
        await finishSignIn(c, signedIn)
        return {}
      }),

    joinClaim: (joinCode) =>
      run(async () => {
        const c = begin()
        needKeyStore()
        const sleeperUserId = me()
        if (!joinCode.trim()) throw new Refused(failure('join_code_invalid'))
        try {
          // First whose code it is: a claim in another league could not be taken back here.
          await find(c, joinCode)
        } catch (err) {
          throw isCode(err, 'not_published') ? new Refused(failure('join_code_invalid')) : err
        }
        const answer = await c.client.claim({ joinCode: joinCode.trim(), sleeperUserId })
        stillActive(c)
        await finishSignIn(c, value(answer))
        return {}
      }),

    signOut: () =>
      run(async () => {
        const c = begin()
        const signIn = signInOf(c)
        pending = null
        forget(c)
        syncErrors.delete(c.leagueId)
        // The service forgets the token when it can; without it nobody has it any more.
        if (signIn) await c.client.signOut(signIn.token)
        return {}
      }),

    publish: (replaceEntries = false) =>
      run(async () => {
        const c = begin()
        const official = listBrackets(db, c.leagueId, c.season).find((b) => b.official)
        if (!official)
          throw refusal('no_official', 'Mark the bracket to publish as the official one first.')
        const bracket = { ...cleanCustom(official), official: true }
        const challenge = challengeSettings(app, official)
        if (challenge) {
          const rounds = bracket.rounds.filter((r) => r.section === 'main').map((r) => r.index)
          const needed = challenge.mode === 'full' ? [Math.min(...rounds)] : rounds
          if (needed.some((round) => !challenge.locks.some((l) => l.round === round)))
            throw refusal(
              'no_schedule',
              'The kickoff times of these weeks are not known yet, so the picks would have no lock. Refresh and try again.'
            )
        }
        const { leagueId, season } = c
        const payload = { v: 1, kind: 'bracket', leagueId, season, bracket, challenge } as const
        const { publishedId, joinCode } = await asMember(c, (token) =>
          c.client.publish(token, { payload, replaceEntries: replaceEntries === true })
        )
        if (typeof publishedId !== 'string' || typeof joinCode !== 'string')
          throw new Refused(failure('bad_response'))
        const old = cacheOf(c).published?.payload.bracket.id
        withTransaction(db, () => {
          if (old !== undefined && old !== bracket.id) dropServiceEntries(old, new Set())
          setPublishedId(db, leagueId, season, { bracketId: bracket.id, publishedId })
        })
        keep(c, {
          published: { publishedId, payload },
          joinCode,
          publishedHere: true,
          // Ask for all of it: what is kept describes the bracket before this one.
          revision: null,
          ...(old === bracket.id ? {} : { entries: [], rounds: [], myEntryId: null })
        })
        await refresh(c)
        return {}
      }),

    settings: ({ joinCodeOnly, rotateJoinCode }) =>
      run(async () => {
        const c = begin()
        const after = await asMember(c, (token) =>
          c.client.settings(token, { joinCodeOnly, rotateJoinCode })
        )
        keep(c, { joinCode: after.joinCode, joinCodeOnly: after.joinCodeOnly === true })
        await refresh(c)
        return {}
      }),

    claimUndo: (sleeperUserId, keepEntry = false) =>
      run(async () => {
        const c = begin()
        await asMember(c, (token) => c.client.undoClaim(token, { sleeperUserId, keepEntry }))
        await refresh(c)
        return {}
      }),

    leagueDelete: () =>
      run(async () => {
        const c = begin()
        await asMember(c, (token) => c.client.deleteLeague(token, c.leagueId))
        deleteSignIn(db, c.leagueId)
        deleteCache(db, c.leagueId)
        syncErrors.delete(c.leagueId)
        withTransaction(db, () => setPublishedId(db, c.leagueId, c.season, null))
        return {}
      }),

    discover: (joinCode) =>
      run(async () => {
        const c = begin()
        return { published: publishedView(c, await find(c, joinCode), null) }
      }),

    importPublished: (joinCode) =>
      run(async () => {
        const c = begin()
        const cache = await find(c, joinCode)
        apply(c, cache, true)
        if (signInOf(c)) await refresh(c)
        return { bracketId: cache.published!.payload.bracket.id }
      }),

    entrySave: (bracketId, entry) =>
      run(async () => {
        const c = begin()
        const bracket = checkTarget(c, bracketId)
        const mine = cacheOf(c).myEntryId
        const others = cacheOf(c).entries.some((e) => e.id === entry.id && e.id !== mine)
        const user = signInOf(c)?.member.sleeperUserId
        if (others || (user && entry.sleeperUserId !== null && entry.sleeperUserId !== user))
          throw refusal('not_your_entry', 'Online you can only save your own picks.')
        const settings = challengeSettings(app, bracket)
        if (!settings) throw new Refused(failure('no_challenge'))
        // Locks are the service's to judge, and a draft may still miss teams of a points round.
        const problems = validateEntry(bracket, settings, entry, {
          resolved: app.compute(bracket).resolved
        }).filter((p) => p.code !== 'wrongCount' && p.code !== 'oldRevision')
        if (problems.length > 0)
          throw refusal('invalid_picks', 'These picks do not fit the bracket.', {
            problems: problems.map(problemView)
          })
        const { bracketRevision, picks, roundPicks, tiebreakGuess } = entry
        await storeMine(c, bracket, (token) =>
          c.client.saveEntry(token, { bracketRevision, picks, roundPicks, tiebreakGuess })
        )
        return {}
      }),

    entryLock: (bracketId, round) =>
      run(async () => {
        const c = begin()
        const bracket = checkTarget(c, bracketId)
        await storeMine(c, bracket, (token) => c.client.lockEntry(token, { round }))
        return {}
      }),

    sync() {
      // The page's timer and a button can ask together: they get the same answer.
      syncing ??= run(async () => ({ changed: await syncNow(begin()) })).finally(() => {
        syncing = null
      })
      return syncing
    }
  }
}
