import type { KeyStore } from '@main/analyst/keys'
import type { Db } from '@main/db/connection'
import { SETTING_MY_USER, setSetting } from '@main/db/repos/settings'
import type { PlayoffsApp } from '@main/playoffs/app'
import { createPlayoffsOnline, type PlayoffsOnline } from '@main/playoffs/online'
import { SETTING_PLAYOFFS_SERVICE } from '@main/playoffs/onlineStore'
import type { BracketPayload, ChallengeEntry } from '@shared/playoffs'
import type { ErrorCode, Member, SaveEntryRequest } from '../../../server/src/api'
import { appOn, LEAGUE, lineupOn, SEASON, seedPlayoffs } from './appFixture'

export const ADDRESS = 'https://playoffs.test'
export const COMMISSIONER = '11'
export const ANN = '12'
export const JOIN_CODE = 'ABCD-2345'

/** Like `safeStorage`: what is stored is not the text. */
export const fakeKeys = (available = true): KeyStore => ({
  available: () => available,
  encrypt: (key) => new Uint8Array(Buffer.from([...key].reverse().join(''))),
  decrypt: (cipher) => [...Buffer.from(cipher).toString()].reverse().join('')
})

export interface SentRequest {
  route: string
  query: URLSearchParams
  headers: Headers
  body: Record<string, unknown>
}

interface Refusal {
  status: number
  code: ErrorCode
  details?: object
}

/** The service in memory: enough of server/README.md to run the app's flows against it. */
export class FakeService {
  requests: SentRequest[] = []
  /** Route → what it refuses with, until removed. */
  refuse: Record<string, Refusal> = {}
  down = false
  published: BracketPayload | null = null
  revision = 0
  joinCodeOnly = false
  entries: ChallengeEntry[] = []
  members: Member[] = []
  /** Rounds whose lock time has passed. */
  locked: number[] = []
  /** Runs before each answer, for something that happens while a request is on its way. */
  during: () => void = () => undefined
  private tokens = new Map<string, string>()
  private codes = new Map<string, string>()

  constructor(readonly clock: { now: string }) {}

  readonly fetch = (async (input: string, init: RequestInit) => {
    if (this.down) throw new TypeError('fetch failed')
    const url = new URL(input)
    const request: SentRequest = {
      route: `${init.method} ${url.pathname}`,
      query: url.searchParams,
      headers: new Headers(init.headers),
      body: init.body ? JSON.parse(init.body as string) : {}
    }
    this.requests.push(request)
    const { status, body } = this.answer(request)
    this.during()
    return new Response(JSON.stringify(body), { status })
  }) as typeof fetch

  last(route: string): SentRequest | undefined {
    return this.requests.findLast((r) => r.route === route)
  }

  signOutAll(): void {
    this.tokens.clear()
  }

  member(userId: string, method: Member['method'] = 'sleeper'): Member {
    const commissioner = userId === COMMISSIONER
    const displayName = commissioner ? 'Cam' : 'Ann'
    return { sleeperUserId: userId, displayName, teamName: 'Aces', commissioner, method }
  }

  private grant(userId: string, method: Member['method']): object {
    const token = `fct_${userId}_${this.tokens.size}`
    const member = this.member(userId, method)
    this.tokens.set(token, userId)
    this.members = [...this.members.filter((m) => m.sleeperUserId !== userId), member]
    this.revision++
    return { token, leagueId: LEAGUE, season: SEASON, member }
  }

  /** Others see the picks of a locked round only (all match picks are round 1 or later here). */
  private view(entry: ChallengeEntry, userId: string): ChallengeEntry {
    if (entry.sleeperUserId === userId) return entry
    const rounds = new Map(this.published!.bracket.matches.map((m) => [m.id, m.round]))
    const open = ([id]: [string, number]): boolean => this.locked.includes(rounds.get(id)!)
    return {
      ...entry,
      picks: Object.fromEntries(Object.entries(entry.picks).filter(open)),
      tiebreakGuess: null
    }
  }

  private answer({ route, query, headers, body }: SentRequest): { status: number; body: object } {
    const error = (status: number, code: ErrorCode, details?: object): never => {
      throw { status, body: { error: { code, message: code, details } } }
    }
    try {
      const refusal = this.refuse[route]
      if (refusal) error(refusal.status, refusal.code, refusal.details)
      return { status: 200, body: this.handle(route, query, headers, body, error) }
    } catch (thrown) {
      if (thrown instanceof Error) throw thrown
      return thrown as { status: number; body: object }
    }
  }

  private handle(
    route: string,
    query: URLSearchParams,
    headers: Headers,
    body: Record<string, unknown>,
    error: (status: number, code: ErrorCode, details?: object) => never
  ): object {
    if (route === 'POST /verify/start') {
      const verificationId = `fcv_${this.codes.size}`
      this.codes.set(verificationId, body.sleeperUserId as string)
      const expiresAt = new Date(Date.parse(this.clock.now) + 30 * 60_000).toISOString()
      return { verificationId, code: 'FC-4821', expiresAt, attemptsLeft: 15, teamName: 'Aces' }
    }
    if (route === 'POST /verify/check')
      return this.grant(this.codes.get(body.verificationId as string)!, 'sleeper')
    if (route === 'GET /published') {
      const code = query.get('joinCode')
      if (!this.published || (code !== null && code !== JOIN_CODE)) error(404, 'not_published')
      const { revision, joinCodeOnly, published: payload } = this
      return { publishedId: 'pub-1', revision, joinCodeOnly, payload, serverTime: this.clock.now }
    }
    if (route === 'POST /claims') {
      if (!this.joinCodeOnly) error(403, 'join_code_disabled')
      return this.grant(body.sleeperUserId as string, 'joinCode')
    }

    const user = this.tokens.get(headers.get('authorization')?.slice('Bearer '.length) ?? '')
    if (!user) return error(401, 'unauthorized')
    if (route === 'DELETE /me/token') return {}
    if (route === 'PUT /published') {
      if (user !== COMMISSIONER) error(403, 'not_commissioner')
      const payload = body.payload as BracketPayload
      if (this.published && this.published.bracket.id !== payload.bracket.id) {
        if (this.entries.length > 0 && !body.replaceEntries) error(409, 'entries_exist')
        this.entries = []
      }
      this.published = payload
      return { publishedId: 'pub-1', joinCode: JOIN_CODE, revision: ++this.revision }
    }
    if (route === 'PATCH /settings') {
      this.joinCodeOnly = (body.joinCodeOnly as boolean | undefined) ?? this.joinCodeOnly
      const joinCode = body.rotateJoinCode ? 'WXYZ-6789' : JOIN_CODE
      return { joinCodeOnly: this.joinCodeOnly, joinCode, revision: ++this.revision }
    }
    if (route === 'POST /claims/undo' || route === 'DELETE /league') return {}

    if (!this.published) return error(404, 'not_published')
    const { bracket, challenge } = this.published
    if (route === 'GET /state') {
      const { revision } = this
      const serverTime = this.clock.now
      if (query.get('since') === String(revision)) return { changed: false, revision, serverTime }
      const rounds = (challenge?.locks ?? []).map((l) => ({
        ...l,
        locked: this.locked.includes(l.round)
      }))
      return {
        changed: true,
        revision,
        serverTime,
        publishedId: 'pub-1',
        joinCodeOnly: this.joinCodeOnly,
        joinCode: user === COMMISSIONER ? JOIN_CODE : null,
        payload: this.published,
        rounds,
        members: this.members,
        entries: this.entries.map((e) => this.view(e, user)),
        myEntryId: this.entries.find((e) => e.sleeperUserId === user)?.id ?? null
      }
    }
    const mine = this.entries.find((e) => e.sleeperUserId === user)
    if (route === 'PUT /entry') {
      const sent = body as unknown as SaveEntryRequest
      if (sent.bracketRevision !== bracket.revision)
        error(409, 'stale_bracket', { revision: bracket.revision })
      return { entry: this.put({ ...this.blank(user), ...mine, ...sent }) }
    }
    if (route === 'POST /entry/lock') {
      if (!mine) return error(404, 'entry_not_found')
      const lockedRounds = { ...mine.lockedRounds, [String(body.round)]: this.clock.now }
      return { entry: this.put({ ...mine, lockedRounds }) }
    }
    return error(404, 'not_found')
  }

  blank(userId: string): ChallengeEntry {
    return {
      id: `entry-${userId}`,
      name: this.member(userId).displayName,
      sleeperUserId: userId,
      picks: {},
      roundPicks: {},
      tiebreakGuess: null,
      lockedRounds: {},
      bracketRevision: 1,
      origin: 'service',
      house: false,
      lateAccepted: false
    }
  }

  put(entry: ChallengeEntry): ChallengeEntry {
    this.entries = [...this.entries.filter((e) => e.id !== entry.id), entry]
    this.revision++
    return entry
  }
}

export interface Computer {
  db: Db
  app: PlayoffsApp
  online: PlayoffsOnline
}

/** One member's app with its own database, talking to `service`. */
export function computer(
  service: FakeService,
  userId: string,
  options: { keys?: KeyStore; address?: string | null; leagueId?: () => string | null } = {}
): Computer {
  const db = seedPlayoffs()
  setSetting(db, SETTING_MY_USER, userId)
  const { address = ADDRESS } = options
  if (address !== null) setSetting(db, SETTING_PLAYOFFS_SERVICE, address)
  const online = createPlayoffsOnline({
    db,
    leagueId: options.leagueId ?? (() => LEAGUE),
    lineup: lineupOn(db),
    keys: options.keys ?? fakeKeys(),
    fetch: service.fetch,
    now: () => new Date(service.clock.now)
  })
  return { db, app: appOn(db, service.clock), online }
}
