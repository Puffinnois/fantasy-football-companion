import { expect } from 'vitest'
import {
  DEFAULT_BRACKET_FORMAT,
  type Bracket,
  type BracketPayload,
  type ChallengeSettings
} from '../../src/shared/playoffs'
import type { EntryResponse, StateSnapshot, TokenResponse } from '../src/api'
import { createD1Store } from '../src/d1Store'
import type { LimitBucket, RateLimiter } from '../src/limiter'
import { createService } from '../src/service'
import {
  SleeperUnavailable,
  type SleeperApi,
  type SleeperLeague,
  type SleeperUser
} from '../src/sleeper'
import { testEnv } from './setup'

export const LEAGUE = '1000'
export const OTHER_LEAGUE = '2000'
export const SEASON = 2026
export const COMMISSIONER = '11'
export const ANN = '12'
export const BOB = '13'

export const START = Date.parse('2026-12-15T12:00:00Z')
export const LOCK_1 = '2026-12-18T01:15:00.000Z'
export const LOCK_2 = '2026-12-25T01:15:00.000Z'

export class FakeSleeper implements SleeperApi {
  down = false
  leagues = new Map<string, SleeperLeague>()
  users = new Map<string, SleeperUser[]>()

  constructor() {
    for (const leagueId of [LEAGUE, OTHER_LEAGUE]) {
      this.leagues.set(leagueId, { leagueId, season: SEASON })
      this.users.set(leagueId, [
        user(COMMISSIONER, 'Cam', true),
        user(ANN, 'Ann'),
        user(BOB, 'Bob')
      ])
    }
  }

  find(userId: string, leagueId = LEAGUE): SleeperUser {
    return this.users.get(leagueId)!.find((u) => u.userId === userId)!
  }

  async getLeague(leagueId: string): Promise<SleeperLeague | null> {
    if (this.down) throw new SleeperUnavailable('down')
    return this.leagues.get(leagueId) ?? null
  }

  async getLeagueUsers(leagueId: string): Promise<SleeperUser[]> {
    if (this.down) throw new SleeperUnavailable('down')
    return structuredClone(this.users.get(leagueId) ?? [])
  }
}

const user = (userId: string, displayName: string, isCommissioner = false): SleeperUser => ({
  userId,
  displayName,
  teamName: `${displayName}'s team`,
  isCommissioner
})

/** Fixed one-minute windows on the test clock. */
class MemoryLimiter implements RateLimiter {
  limits: Record<LimitBucket, number> = { address: 1e6, sensitive: 1e6, token: 1e6 }
  private counts = new Map<string, number>()

  constructor(private now: () => number) {}

  async allow(bucket: LimitBucket, key: string): Promise<boolean> {
    const window = `${bucket}:${key}:${Math.floor(this.now() / 60_000)}`
    const count = (this.counts.get(window) ?? 0) + 1
    this.counts.set(window, count)
    return count <= this.limits[bucket]
  }
}

export interface Answer<T> {
  status: number
  body: T
  code: string | undefined
  details: Record<string, unknown> | undefined
  headers: Headers
}

export interface CallOptions {
  token?: string
  body?: unknown
  version?: string | null
  address?: string
}

export function harness() {
  const clock = { now: START }
  const sleeper = new FakeSleeper()
  const limiter = new MemoryLimiter(() => clock.now)
  const service = createService({
    store: createD1Store(testEnv.DB),
    sleeper,
    limiter,
    now: () => clock.now,
    addressOf: (r) => r.headers.get('x-test-address') ?? '203.0.113.7'
  })

  async function call<T = Record<string, never>>(
    method: string,
    path: string,
    { token, body, version = '1', address }: CallOptions = {}
  ): Promise<Answer<T>> {
    const headers = new Headers()
    if (version !== null) headers.set('x-ffc-api-version', version)
    if (token) headers.set('authorization', `Bearer ${token}`)
    if (address) headers.set('x-test-address', address)
    const response = await service.handle(
      new Request(`https://service.test${path}`, {
        method,
        headers,
        body:
          body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body)
      })
    )
    const parsed = (await response.json()) as T & {
      error?: { code: string; details?: Record<string, unknown> }
    }
    return {
      status: response.status,
      body: parsed,
      code: parsed.error?.code,
      details: parsed.error?.details,
      headers: response.headers
    }
  }

  /** The whole Sleeper proof, team name put back at the end. */
  async function signIn(userId: string, leagueId = LEAGUE): Promise<string> {
    const started = await call<{ verificationId: string; code: string }>('POST', '/verify/start', {
      body: { leagueId, sleeperUserId: userId }
    })
    expect(started.status).toBe(200)
    const account = sleeper.find(userId, leagueId)
    const before = account.teamName
    account.teamName = `${before} ${started.body.code}`
    const checked = await call<TokenResponse>('POST', '/verify/check', {
      body: { verificationId: started.body.verificationId }
    })
    account.teamName = before
    expect(checked.status).toBe(200)
    return checked.body.token
  }

  async function publish(
    token: string,
    payload: BracketPayload = bracketPayload(),
    extra: Record<string, unknown> = {}
  ): Promise<Answer<{ publishedId: string; joinCode: string; revision: number }>> {
    return call('PUT', '/published', { token, body: { payload, ...extra } })
  }

  /** Commissioner signed in and a round-by-round challenge published. */
  async function published(
    payload?: BracketPayload
  ): Promise<{ commissioner: string; joinCode: string }> {
    const commissioner = await signIn(COMMISSIONER)
    const answer = await publish(commissioner, payload)
    expect(answer.status).toBe(200)
    return { commissioner, joinCode: answer.body.joinCode }
  }

  const save = (
    token: string,
    picks: Record<string, number>,
    extra: Record<string, unknown> = {}
  ): Promise<Answer<EntryResponse>> =>
    call('PUT', '/entry', { token, body: picksBody(picks, extra) })

  async function state(token: string): Promise<StateSnapshot> {
    const answer = await call<StateSnapshot>('GET', '/state', { token })
    expect(answer.status).toBe(200)
    return answer.body
  }

  return { clock, sleeper, limiter, service, call, signIn, publish, published, save, state }
}

export const picksBody = (
  picks: Record<string, number>,
  extra: Record<string, unknown> = {}
): Record<string, unknown> => ({
  bracketRevision: 1,
  picks,
  roundPicks: {},
  tiebreakGuess: null,
  ...extra
})

/** Four teams: semi-finals S1 (1 v 4) and S2 (2 v 3) in week 15, final F in week 16. */
export function fourTeams(changes: Partial<Bracket> = {}): Bracket {
  return {
    id: 'b1',
    leagueId: LEAGUE,
    season: SEASON,
    name: 'Official',
    source: 'custom',
    official: true,
    entrants: [1, 2, 3, 4].map((n) => ({ rosterId: n, seed: n })),
    rounds: [
      { section: 'main', index: 1, weeks: [15], kind: 'h2h' },
      { section: 'main', index: 2, weeks: [16], kind: 'h2h' }
    ],
    matches: [
      { id: 'S1', section: 'main', round: 1, a: { seed: 1 }, b: { seed: 4 } },
      { id: 'S2', section: 'main', round: 1, a: { seed: 2 }, b: { seed: 3 } },
      {
        id: 'F',
        section: 'main',
        round: 2,
        a: { winnerOf: 'S1' },
        b: { winnerOf: 'S2' },
        place: 1
      }
    ],
    format: DEFAULT_BRACKET_FORMAT,
    overrides: [],
    revision: 1,
    ...changes
  }
}

export function bracketPayload(
  challenge: Partial<ChallengeSettings> | null = {},
  bracket: Bracket = fourTeams()
): BracketPayload {
  return {
    v: 1,
    kind: 'bracket',
    leagueId: bracket.leagueId,
    season: bracket.season,
    bracket,
    challenge: challenge && {
      bracketId: bracket.id,
      mode: 'byRound',
      roundPoints: [1, 2],
      upsetBonus: false,
      tiebreak: true,
      locks: [
        { round: 1, at: LOCK_1 },
        { round: 2, at: LOCK_2 }
      ],
      ...challenge
    }
  }
}
