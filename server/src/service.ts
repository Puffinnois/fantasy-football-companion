import type { Bracket, BracketPayload, ChallengeSettings } from '../../src/shared/playoffs'
import {
  API_VERSION,
  API_VERSION_HEADER,
  MIN_API_VERSION,
  type DiscoverResponse,
  type EntryResponse,
  type ErrorResponse,
  type MeResponse,
  type Member,
  type PublishResponse,
  type SettingsResponse,
  type StartVerificationResponse,
  type StateResponse,
  type TokenResponse
} from './api'
import { ApiError } from './errors'
import type { LimitBucket, RateLimiter } from './limiter'
import { hasPicksFor, isLocked, lockState, mergePicks, viewEntry, type LockState } from './locks'
import { purgeAt, VERIFICATION_RETENTION_MS } from './season'
import {
  formatJoinCode,
  hashSecret,
  normaliseJoinCode,
  pickVerificationCode,
  randomJoinCode,
  randomSecret,
  showsCode,
  withoutCode
} from './secrets'
import { SleeperUnavailable, type SleeperApi, type SleeperUser } from './sleeper'
import type { EntryRow, LeagueRow, Session, Store } from './store'
import {
  bracketPayload,
  entryPicks,
  integer,
  object,
  optionalBoolean,
  sleeperId,
  text
} from './validate'

const VERIFICATION_TTL_MS = 30 * 60_000
/** Per Sleeper user, whoever asks. */
const MAX_STARTS_PER_HOUR = 10
const MAX_ATTEMPTS = 15
const MAX_GUESTS = 32
const MAX_BODY = 16 * 1024
const MAX_PUBLISH_BODY = 64 * 1024

export interface ServiceDeps {
  store: Store
  sleeper: SleeperApi
  limiter: RateLimiter
  now: () => number
  /** Network address of a request, used as a rate limit key and never stored. */
  addressOf: (request: Request) => string
}

export interface Service {
  handle(request: Request): Promise<Response>
  /** Deletes finished seasons and old verifications; meant to run daily. */
  purge(): Promise<{ leagues: number }>
}

interface Call {
  url: URL
  request: Request
  /** The path parameter, for routes that have one. */
  id: string
}

interface Route {
  method: string
  path: RegExp
  sensitive?: boolean
  run: (call: Call) => Promise<unknown>
}

/** A published league with what its lock times mean right now. */
interface LiveLeague {
  league: LeagueRow
  payload: BracketPayload
  bracket: Bracket
  challenge: ChallengeSettings | null
  state: LockState | null
}

export function createService(deps: ServiceDeps): Service {
  const { store, sleeper, limiter } = deps
  const iso = (ms: number): string => new Date(ms).toISOString()

  // --- request helpers ---

  async function limit(bucket: LimitBucket, key: string): Promise<void> {
    if (!(await limiter.allow(bucket, key))) {
      throw new ApiError(429, 'rate_limited', 'Too many requests; try again in a minute')
    }
  }

  async function readBody(request: Request, max = MAX_BODY): Promise<Record<string, unknown>> {
    const tooLarge = (): ApiError =>
      new ApiError(413, 'payload_too_large', `The request body is over ${max} bytes`)
    if (Number(request.headers.get('content-length') ?? 0) > max) throw tooLarge()
    // The header may be missing or wrong, so the bytes are counted too.
    const chunks: Uint8Array[] = []
    let size = 0
    if (request.body) {
      const reader = (request.body as ReadableStream<Uint8Array>).getReader()
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        size += value.byteLength
        if (size > max) {
          await reader.cancel()
          throw tooLarge()
        }
        chunks.push(value)
      }
    }
    let parsed: unknown
    try {
      const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: false })
      const decoded = chunks.map((c) => decoder.decode(c, { stream: true })).join('')
      parsed = JSON.parse(decoded + decoder.decode())
    } catch {
      throw new ApiError(400, 'invalid_request', 'The request body is not JSON')
    }
    return object(parsed, 'body')
  }

  function checkVersion(request: Request): void {
    const supported = { min: MIN_API_VERSION, max: API_VERSION }
    const sent = request.headers.get(API_VERSION_HEADER) ?? ''
    if (!/^\d{1,6}$/.test(sent)) {
      throw new ApiError(
        400,
        'version_required',
        `Send the API version in ${API_VERSION_HEADER}`,
        supported
      )
    }
    if (Number(sent) < MIN_API_VERSION) {
      throw new ApiError(
        426,
        'update_required',
        'This app version is too old; update it',
        supported
      )
    }
    if (Number(sent) > API_VERSION) {
      throw new ApiError(
        400,
        'version_unknown',
        'The service does not know this API version yet',
        supported
      )
    }
  }

  async function authenticate(request: Request): Promise<Session> {
    const token = /^Bearer (\S{1,200})$/.exec(request.headers.get('authorization') ?? '')?.[1]
    const session = token ? await store.findSession(await hashSecret(token)) : null
    if (!session) throw new ApiError(401, 'unauthorized', 'A valid device token is needed')
    await limit('token', session.tokenHash)
    return session
  }

  /**
   * The commissioner as the service last saw it, for work on guest entries. Only a proven account
   * counts: the join code never makes a commissioner.
   */
  const isCommissioner = (session: Session): boolean =>
    session.method === 'sleeper' && session.member.commissioner

  function notCommissioner(): ApiError {
    return new ApiError(403, 'not_commissioner', 'Only the verified commissioner can do this')
  }

  /** Asks Sleeper again, so a commissioner who handed over the league loses the right at once. */
  async function requireCommissionerNow(session: Session): Promise<void> {
    if (session.method !== 'sleeper') throw notCommissioner()
    const users = await sleeper.getLeagueUsers(session.leagueId)
    // An empty list means Sleeper lost the league: never a reason to sign everybody out.
    if (users.length === 0) throw leagueNotFound()
    await store.syncMembers(session.leagueId, users)
    if (!users.some((u) => u.userId === session.member.sleeperUserId && u.isCommissioner)) {
      throw notCommissioner()
    }
  }

  const leagueNotFound = (): ApiError =>
    new ApiError(404, 'league_not_found', 'Sleeper has no such league')

  const toMember = (user: SleeperUser, method: Member['method']): Member => ({
    sleeperUserId: user.userId,
    displayName: user.displayName,
    teamName: withoutCode(user.teamName),
    commissioner: user.isCommissioner,
    method
  })

  async function leagueUser(leagueId: string, userId: string): Promise<SleeperUser> {
    const users = await sleeper.getLeagueUsers(leagueId)
    if (users.length === 0) throw leagueNotFound()
    const user = users.find((u) => u.userId === userId)
    if (!user) throw new ApiError(403, 'not_in_league', 'This Sleeper user is not in the league')
    return user
  }

  // --- published leagues ---

  /**
   * A lock passes with the clock, not with a write. The first request after it records the lock and
   * bumps the revision, so "changes since" also reports picks that have just become visible.
   */
  async function live(league: LeagueRow | null): Promise<LiveLeague> {
    let current = league
    for (let i = 0; i < 3 && current?.published; i++) {
      const { payload } = current.published
      const { bracket, challenge } = payload
      if (!challenge) return { league: current, payload, bracket, challenge, state: null }
      const state = lockState(bracket, challenge, current.settled, deps.now())
      const settled = current.settled
      const due = state.rounds.filter((r) => r.locked && !settled.some((s) => s.round === r.round))
      if (due.length === 0) return { league: current, payload, bracket, challenge, state }
      await store.settleLocks(
        current.leagueId,
        current.publishRevision,
        due.map(({ round, at }) => ({ round, at }))
      )
      current = await store.getLeague(current.leagueId)
    }
    if (current?.published) throw conflict()
    throw new ApiError(404, 'not_published', 'This league has no published bracket')
  }

  const conflict = (): ApiError =>
    new ApiError(409, 'conflict', 'Something changed at the same moment; read the state and retry')

  async function liveChallenge(
    session: Session
  ): Promise<LiveLeague & { challenge: ChallengeSettings; state: LockState }> {
    const found = await live(await store.getLeague(session.leagueId))
    if (!found.challenge || !found.state) {
      throw new ApiError(409, 'no_challenge', 'The published bracket has no challenge')
    }
    return { ...found, challenge: found.challenge, state: found.state }
  }

  async function discover({ url, request }: Call): Promise<DiscoverResponse> {
    const joinCode = url.searchParams.get('joinCode')
    let league: LeagueRow | null
    if (joinCode !== null) {
      // Guessing join codes is as sensitive as guessing tokens; looking up a league id is not.
      await limit('sensitive', deps.addressOf(request))
      league = await store.getLeagueByJoinCode(normaliseJoinCode(joinCode))
    } else {
      const leagueId = sleeperId(url.searchParams.get('leagueId'), 'leagueId')
      const season = integer(Number(url.searchParams.get('season')), 'season', 2000, 2100)
      league = await store.getLeague(leagueId)
      if (league?.season !== season) league = null
    }
    const found = await live(league)
    return {
      publishedId: found.league.published!.publishedId,
      revision: found.league.revision,
      joinCodeOnly: found.league.joinCodeOnly,
      payload: found.payload,
      serverTime: iso(deps.now())
    }
  }

  async function publish({ request }: Call): Promise<PublishResponse> {
    const session = await authenticate(request)
    const body = await readBody(request, MAX_PUBLISH_BODY)
    const payload = bracketPayload(body.payload, 'payload')
    const replace = optionalBoolean(body.replaceEntries, 'replaceEntries') ?? false
    if (payload.leagueId !== session.leagueId) {
      throw new ApiError(400, 'invalid_request', "payload.leagueId: must be the token's league")
    }
    await requireCommissionerNow(session)

    let league = await store.getLeague(session.leagueId)
    if (league?.published) ({ league } = await live(league))
    if (!league) throw conflict()
    if (payload.season !== league.season) {
      throw new ApiError(400, 'invalid_request', `payload.season: must be ${league.season}`)
    }

    const old = league.published?.payload.bracket
    const reset = old !== undefined && old.id !== payload.bracket.id
    if (reset && !replace && (await store.listEntries(league.leagueId)).length > 0) {
      throw new ApiError(
        409,
        'entries_exist',
        'Another bracket is published and has entries; they would be deleted'
      )
    }
    if (old && !reset) {
      if (payload.bracket.revision < old.revision) {
        throw new ApiError(409, 'stale_bracket', 'A newer revision of this bracket is published', {
          revision: old.revision
        })
      }
      if (payload.challenge) {
        // Picks of a locked round are out in the open: it must not open again.
        const next = lockState(payload.bracket, payload.challenge, [], deps.now())
        const reopened = next.rounds
          .filter((r) => !r.locked && league.settled.some((s) => s.round === r.round))
          .map((r) => r.round)
        if (reopened.length) {
          throw new ApiError(409, 'round_locked', 'A locked round cannot be opened again', {
            rounds: reopened
          })
        }
      }
    }
    const shape = (b: Bracket): string =>
      JSON.stringify([b.revision, b.entrants, b.rounds, b.matches])

    const publishedId = league.published?.publishedId ?? crypto.randomUUID()
    const joinCode = league.published?.joinCode ?? randomJoinCode()
    const done = await store.publish({
      leagueId: league.leagueId,
      expected: league.publishRevision,
      publishedId,
      joinCode,
      payload,
      reset,
      reopen: old !== undefined && !reset && shape(old) !== shape(payload.bracket)
    })
    if (!done) throw conflict()
    const { revision } = (await live(await store.getLeague(league.leagueId))).league
    return { publishedId, joinCode: formatJoinCode(joinCode), revision }
  }

  async function settings({ request }: Call): Promise<SettingsResponse> {
    const session = await authenticate(request)
    const body = await readBody(request)
    const joinCodeOnly = optionalBoolean(body.joinCodeOnly, 'joinCodeOnly')
    const rotate = optionalBoolean(body.rotateJoinCode, 'rotateJoinCode') ?? false
    await requireCommissionerNow(session)
    const { league } = await live(await store.getLeague(session.leagueId))
    const joinCode = rotate ? randomJoinCode() : league.published!.joinCode
    const mode = joinCodeOnly ?? league.joinCodeOnly
    await store.saveSettings(league.leagueId, mode, joinCode)
    const after = await store.getLeague(league.leagueId)
    if (!after) throw conflict()
    return {
      joinCodeOnly: mode,
      joinCode: formatJoinCode(joinCode),
      revision: after.revision
    }
  }

  async function state({ url, request }: Call): Promise<StateResponse> {
    const session = await authenticate(request)
    const since = url.searchParams.get('since')
    const known =
      since === null ? null : integer(Number(since || NaN), 'since', 0, Number.MAX_SAFE_INTEGER)
    const found = await live(await store.getLeague(session.leagueId))
    const { league, payload, bracket } = found
    const serverTime = iso(deps.now())
    // Any difference counts, so a client that kept a revision of a deleted league catches up too.
    if (known === league.revision) {
      return { changed: false, revision: league.revision, serverTime }
    }
    const [entries, members] = await Promise.all([
      store.listEntries(league.leagueId),
      store.listMembers(league.leagueId)
    ])
    const commissioner = isCommissioner(session)
    const me = session.member.sleeperUserId
    return {
      changed: true,
      revision: league.revision,
      serverTime,
      publishedId: league.published!.publishedId,
      joinCodeOnly: league.joinCodeOnly,
      joinCode: commissioner ? formatJoinCode(league.published!.joinCode) : null,
      payload,
      rounds: found.state?.rounds ?? [],
      members,
      entries: entries.map((e) =>
        viewEntry(bracket, found.state, e, e.userId === null ? commissioner : e.userId === me)
      ),
      myEntryId: entries.find((e) => e.userId === me)?.id ?? null
    }
  }

  // --- identity ---

  async function startVerification({ request }: Call): Promise<StartVerificationResponse> {
    const body = await readBody(request)
    const leagueId = sleeperId(body.leagueId, 'leagueId')
    const userId = sleeperId(body.sleeperUserId, 'sleeperUserId')
    const now = deps.now()

    const recent = await store.recentVerifications(userId)
    if (recent.filter((v) => v.createdAt > now - 3_600_000).length >= MAX_STARTS_PER_HOUR) {
      throw new ApiError(429, 'too_many_attempts', 'Too many codes for this user; wait an hour')
    }
    const league = await sleeper.getLeague(leagueId)
    if (!league) throw leagueNotFound()
    if (purgeAt(league.season) <= now) {
      throw new ApiError(410, 'season_over', "This league's season is over")
    }
    const user = await leagueUser(leagueId, userId)

    const code = pickVerificationCode(
      recent.map((v) => v.code),
      user.teamName ?? ''
    )
    const verificationId = randomSecret('fcv_')
    const expiresAt = now + VERIFICATION_TTL_MS
    const added =
      code !== null &&
      (await store.addVerification({
        idHash: await hashSecret(verificationId),
        leagueId,
        season: league.season,
        userId,
        code,
        createdAt: now,
        expiresAt
      }))
    if (!added) throw conflict()
    return {
      verificationId,
      code,
      expiresAt: iso(expiresAt),
      attemptsLeft: MAX_ATTEMPTS,
      teamName: withoutCode(user.teamName)
    }
  }

  async function checkVerification({ request }: Call): Promise<TokenResponse> {
    const body = await readBody(request)
    const idHash = await hashSecret(text(body.verificationId, 'verificationId', 100))
    const found = await store.getVerification(idHash)
    if (!found || found.consumed) {
      throw new ApiError(404, 'verification_not_found', 'No such verification; start again')
    }
    if (found.expiresAt <= deps.now()) {
      throw new ApiError(410, 'verification_expired', 'The code has expired; start again')
    }
    if (!(await store.spendAttempt(idHash, MAX_ATTEMPTS))) {
      throw new ApiError(429, 'too_many_attempts', 'Too many tries with this code; start again')
    }
    const user = await leagueUser(found.leagueId, found.userId)
    if (!showsCode(user.teamName ?? '', found.code)) {
      throw new ApiError(403, 'code_not_in_team_name', 'The code is not in the team name yet', {
        attemptsLeft: Math.max(0, MAX_ATTEMPTS - found.attempts - 1),
        teamName: user.teamName
      })
    }
    const token = randomSecret('fct_')
    const member = toMember(user, 'sleeper')
    const granted = await store.grantByProof(idHash, {
      tokenHash: await hashSecret(token),
      leagueId: found.leagueId,
      season: found.season,
      purgeAt: purgeAt(found.season),
      member,
      now: deps.now()
    })
    if (!granted) {
      throw new ApiError(404, 'verification_not_found', 'No such verification; start again')
    }
    return { token, leagueId: found.leagueId, season: found.season, member }
  }

  async function claim({ request }: Call): Promise<TokenResponse> {
    const body = await readBody(request)
    const userId = sleeperId(body.sleeperUserId, 'sleeperUserId')
    const league = await store.getLeagueByJoinCode(
      normaliseJoinCode(text(body.joinCode, 'joinCode', 20))
    )
    if (!league) throw new ApiError(404, 'join_code_invalid', 'No league has this join code')
    if (!league.joinCodeOnly) {
      throw new ApiError(403, 'join_code_disabled', 'This league asks for the Sleeper proof')
    }
    const user = await leagueUser(league.leagueId, userId)
    const known = (await store.listMembers(league.leagueId)).find((m) => m.sleeperUserId === userId)
    if (user.isCommissioner || known?.method === 'sleeper') {
      throw new ApiError(403, 'proof_required', 'This account must be proven through Sleeper')
    }
    const token = randomSecret('fct_')
    const member = toMember(user, 'joinCode')
    const granted = await store.grantByJoinCode({
      tokenHash: await hashSecret(token),
      leagueId: league.leagueId,
      season: league.season,
      purgeAt: purgeAt(league.season),
      member,
      now: deps.now()
    })
    if (!granted) {
      throw new ApiError(
        409,
        'already_claimed',
        'This member is claimed already; prove the account or ask the commissioner to undo it'
      )
    }
    return { token, leagueId: league.leagueId, season: league.season, member }
  }

  async function undoClaim({ request }: Call): Promise<Record<string, never>> {
    const session = await authenticate(request)
    const body = await readBody(request)
    const userId = sleeperId(body.sleeperUserId, 'sleeperUserId')
    const keepEntry = optionalBoolean(body.keepEntry, 'keepEntry') ?? false
    await requireCommissionerNow(session)
    if (!(await store.undoClaim(session.leagueId, userId, keepEntry))) {
      throw new ApiError(404, 'not_claimed', 'This member did not join with the join code')
    }
    return {}
  }

  async function me({ request }: Call): Promise<MeResponse> {
    const session = await authenticate(request)
    const league = await store.getLeague(session.leagueId)
    if (!league) throw conflict()
    return { leagueId: session.leagueId, season: league.season, member: session.member }
  }

  async function signOut({ request }: Call): Promise<Record<string, never>> {
    const session = await authenticate(request)
    await store.deleteToken(session.tokenHash)
    return {}
  }

  async function deleteLeague({ url, request }: Call): Promise<Record<string, never>> {
    const session = await authenticate(request)
    if (url.searchParams.get('leagueId') !== session.leagueId) {
      throw new ApiError(400, 'invalid_request', "leagueId: must repeat the token's league")
    }
    try {
      await requireCommissionerNow(session)
    } catch (error) {
      // Data must stay deletable when Sleeper is down or has dropped the league.
      const sleeperGone =
        error instanceof SleeperUnavailable ||
        (error instanceof ApiError && error.code === 'league_not_found')
      if (!sleeperGone || !isCommissioner(session)) throw error
    }
    await store.deleteLeague(session.leagueId)
    return {}
  }

  // --- entries ---

  async function myEntry(session: Session): Promise<EntryRow | null> {
    const entries = await store.listEntries(session.leagueId)
    return entries.find((e) => e.userId === session.member.sleeperUserId) ?? null
  }

  async function guestEntry(session: Session, id: string): Promise<EntryRow> {
    if (!isCommissioner(session)) throw notCommissioner()
    const entries = await store.listEntries(session.leagueId)
    const entry = entries.find((e) => e.id === id && e.userId === null)
    if (!entry) throw new ApiError(404, 'entry_not_found', 'No such guest entry')
    return entry
  }

  const checkRevision = (sent: number, bracket: Bracket): void => {
    if (sent === bracket.revision) return
    throw new ApiError(409, 'stale_bracket', 'The bracket changed since these picks were made', {
      revision: bracket.revision
    })
  }

  async function savePicks(
    session: Session,
    body: Record<string, unknown>,
    current: EntryRow | null,
    name: string
  ): Promise<EntryResponse> {
    const { league, bracket, challenge, state } = await liveChallenge(session)
    // Checked before the picks, which may name matches of the older bracket.
    checkRevision(integer(body.bracketRevision, 'bracketRevision', 0, 1_000_000), bracket)
    const sent = entryPicks(body, bracket)
    if (!challenge.tiebreak) sent.tiebreakGuess = null

    const merged = mergePicks(bracket, state, current, sent)
    if (merged.refused.length) {
      throw new ApiError(409, 'round_locked', 'Picks of a locked round cannot change', {
        rounds: merged.refused
      })
    }
    const next = {
      id: current?.id ?? crypto.randomUUID(),
      leagueId: session.leagueId,
      userId: current ? current.userId : session.member.sleeperUserId,
      name,
      picks: merged.picks,
      roundPicks: merged.roundPicks,
      tiebreakGuess: merged.tiebreakGuess,
      bracketRevision: bracket.revision
    }
    const unchanged =
      current !== null &&
      merged.touched.length === 0 &&
      current.name === name &&
      current.bracketRevision === bracket.revision
    if (!unchanged) {
      const saved = await store.saveEntry(next, {
        publishRevision: league.publishRevision,
        version: current?.version ?? null,
        rounds: merged.touched
      })
      if (!saved) throw conflict()
    }
    const row = { ...next, earlyLocks: current?.earlyLocks ?? {}, version: 0 }
    return { entry: viewEntry(bracket, state, row, true) }
  }

  async function lockPicks(
    session: Session,
    body: Record<string, unknown>,
    entry: EntryRow | null
  ): Promise<EntryResponse> {
    const round = integer(body.round, 'round', 1, 100)
    const { league, bracket, challenge, state } = await liveChallenge(session)
    if (!state.rounds.some((r) => r.round === round)) {
      throw new ApiError(400, 'invalid_request', 'round: must be a main round of the bracket')
    }
    if (!entry) throw new ApiError(404, 'entry_not_found', 'Save picks before locking them')
    if (isLocked(state, round)) {
      throw new ApiError(409, 'round_locked', 'This round is locked already', { rounds: [round] })
    }
    checkRevision(entry.bracketRevision, bracket)
    // Full bracket: one decision covers every round.
    const rounds = challenge.mode === 'full' ? state.rounds.map((r) => r.round) : [round]
    if (!hasPicksFor(bracket, entry, rounds)) {
      throw new ApiError(409, 'nothing_to_lock', 'There are no picks for this round')
    }
    const at = iso(deps.now())
    const missing = rounds.filter((r) => entry.earlyLocks[r] === undefined)
    if (missing.length) {
      const done = await store.lockEntry(
        entry,
        missing.map((r) => ({ round: r, at })),
        league.publishRevision
      )
      if (!done) throw conflict()
    }
    const earlyLocks = { ...entry.earlyLocks, ...Object.fromEntries(missing.map((r) => [r, at])) }
    return { entry: viewEntry(bracket, state, { ...entry, earlyLocks }, true) }
  }

  async function saveMine({ request }: Call): Promise<EntryResponse> {
    const session = await authenticate(request)
    const body = await readBody(request)
    return savePicks(session, body, await myEntry(session), session.member.displayName)
  }

  async function lockMine({ request }: Call): Promise<EntryResponse> {
    const session = await authenticate(request)
    const body = await readBody(request)
    return lockPicks(session, body, await myEntry(session))
  }

  async function addGuest({ request }: Call): Promise<EntryResponse> {
    const session = await authenticate(request)
    if (!isCommissioner(session)) throw notCommissioner()
    const name = text((await readBody(request)).name, 'name')
    const { league, bracket, state } = await liveChallenge(session)
    const entries = await store.listEntries(league.leagueId)
    if (entries.filter((e) => e.userId === null).length >= MAX_GUESTS) {
      throw new ApiError(409, 'too_many_guests', `A league can have ${MAX_GUESTS} guest entries`)
    }
    const entry = {
      id: crypto.randomUUID(),
      leagueId: league.leagueId,
      userId: null,
      name,
      picks: {},
      roundPicks: {},
      tiebreakGuess: null,
      bracketRevision: bracket.revision
    }
    const guard = { publishRevision: league.publishRevision, version: null, rounds: [] }
    if (!(await store.saveEntry(entry, guard))) throw conflict()
    return { entry: viewEntry(bracket, state, { ...entry, earlyLocks: {}, version: 1 }, true) }
  }

  async function saveGuest({ request, id }: Call): Promise<EntryResponse> {
    const session = await authenticate(request)
    const body = await readBody(request)
    const entry = await guestEntry(session, id)
    const name = body.name === undefined ? entry.name : text(body.name, 'name')
    return savePicks(session, body, entry, name)
  }

  async function lockGuest({ request, id }: Call): Promise<EntryResponse> {
    const session = await authenticate(request)
    const body = await readBody(request)
    return lockPicks(session, body, await guestEntry(session, id))
  }

  async function deleteGuest({ request, id }: Call): Promise<Record<string, never>> {
    const session = await authenticate(request)
    await guestEntry(session, id)
    await store.deleteGuest(session.leagueId, id)
    return {}
  }

  const routes: Route[] = [
    { method: 'POST', path: /^\/verify\/start$/, sensitive: true, run: startVerification },
    { method: 'POST', path: /^\/verify\/check$/, sensitive: true, run: checkVerification },
    { method: 'POST', path: /^\/claims$/, sensitive: true, run: claim },
    { method: 'POST', path: /^\/claims\/undo$/, run: undoClaim },
    { method: 'GET', path: /^\/me$/, run: me },
    { method: 'DELETE', path: /^\/me\/token$/, run: signOut },
    { method: 'GET', path: /^\/published$/, run: discover },
    { method: 'PUT', path: /^\/published$/, run: publish },
    { method: 'PATCH', path: /^\/settings$/, run: settings },
    { method: 'GET', path: /^\/state$/, run: state },
    { method: 'PUT', path: /^\/entry$/, run: saveMine },
    { method: 'POST', path: /^\/entry\/lock$/, run: lockMine },
    { method: 'POST', path: /^\/guests$/, run: addGuest },
    { method: 'PUT', path: /^\/guests\/([\w-]{1,64})$/, run: saveGuest },
    { method: 'DELETE', path: /^\/guests\/([\w-]{1,64})$/, run: deleteGuest },
    { method: 'POST', path: /^\/guests\/([\w-]{1,64})\/lock$/, run: lockGuest },
    { method: 'DELETE', path: /^\/league$/, run: deleteLeague }
  ]

  async function dispatch(request: Request): Promise<unknown> {
    const url = new URL(request.url)
    if (url.pathname === '/health') return { ok: true, apiVersion: API_VERSION }
    const address = deps.addressOf(request)
    await limit('address', address)
    checkVersion(request)

    const matching = routes.filter((r) => r.path.test(url.pathname))
    if (matching.length === 0) throw new ApiError(404, 'not_found', 'No such endpoint')
    const route = matching.find((r) => r.method === request.method)
    if (!route) throw new ApiError(405, 'method_not_allowed', 'Not a method of this endpoint')
    if (route.sensitive) await limit('sensitive', address)
    return route.run({ url, request, id: route.path.exec(url.pathname)?.[1] ?? '' })
  }

  function toResponse(error: unknown): Response {
    let known: ApiError
    if (error instanceof ApiError) known = error
    else if (error instanceof SleeperUnavailable) {
      known = new ApiError(502, 'sleeper_unavailable', 'Sleeper is not answering; try again later')
    } else {
      // The message only: a request or a token never goes to the log.
      console.error('Unexpected error:', error instanceof Error ? error.message : 'unknown')
      known = new ApiError(500, 'internal', 'The service failed; try again later')
    }
    const { code, message, details } = known
    const body: ErrorResponse = { error: { code, message, ...(details && { details }) } }
    return reply(known.status, body, code === 'rate_limited' ? { 'retry-after': '60' } : {})
  }

  const reply = (status: number, body: unknown, headers: Record<string, string> = {}): Response =>
    Response.json(body, { status, headers: { 'cache-control': 'no-store', ...headers } })

  return {
    async handle(request) {
      try {
        return reply(200, await dispatch(request))
      } catch (error) {
        return toResponse(error)
      }
    },
    purge: () => store.purge(deps.now(), deps.now() - VERIFICATION_RETENTION_MS)
  }
}
