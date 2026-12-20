import { describe, expect, it, vi } from 'vitest'
import { createOnlineClient, type OnlineClient } from '@main/playoffs/onlineClient'
import type { BracketPayload } from '@shared/playoffs'

type Fetch = typeof fetch

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status })
const clientWith = (answer: () => Response | Promise<Response>): [OnlineClient, Fetch] => {
  const fake = vi.fn(async () => answer()) as unknown as Fetch
  return [createOnlineClient({ address: 'https://s.test/api', fetch: fake, timeoutMs: 50 }), fake]
}
const errorOf = async (answer: () => Response | Promise<Response>): Promise<unknown> => {
  const result = await clientWith(answer)[0].me('t')
  return result.ok ? null : result.error
}

const picks = { bracketRevision: 1, picks: { m1: 2 }, roundPicks: {}, tiebreakGuess: null }
const payload = { v: 1 } as unknown as BracketPayload

const CALLS: [string, (c: OnlineClient) => Promise<unknown>, boolean, unknown?][] = [
  ['GET /health', (c) => c.health(), false],
  [
    'POST /verify/start',
    (c) => c.verifyStart({ leagueId: '1', sleeperUserId: '2' }),
    false,
    { leagueId: '1', sleeperUserId: '2' }
  ],
  [
    'POST /verify/check',
    (c) => c.verifyCheck({ verificationId: 'v' }),
    false,
    { verificationId: 'v' }
  ],
  [
    'POST /claims',
    (c) => c.claim({ joinCode: 'A', sleeperUserId: '2' }),
    false,
    { joinCode: 'A', sleeperUserId: '2' }
  ],
  ['GET /me', (c) => c.me('t'), true],
  ['DELETE /me/token', (c) => c.signOut('t'), true],
  [
    'GET /published?leagueId=1&season=2026',
    (c) => c.published({ leagueId: '1', season: 2026 }),
    false
  ],
  ['GET /published?joinCode=A+%26b', (c) => c.published({ joinCode: 'A &b' }), false],
  ['PUT /published', (c) => c.publish('t', { payload }), true, { payload }],
  ['PATCH /settings', (c) => c.settings('t', { joinCodeOnly: true }), true, { joinCodeOnly: true }],
  [
    'POST /claims/undo',
    (c) => c.undoClaim('t', { sleeperUserId: '2' }),
    true,
    { sleeperUserId: '2' }
  ],
  ['DELETE /league?leagueId=1', (c) => c.deleteLeague('t', '1'), true],
  ['GET /state', (c) => c.state('t', null), true],
  ['GET /state?since=0', (c) => c.state('t', 0), true],
  ['PUT /entry', (c) => c.saveEntry('t', picks), true, picks],
  ['POST /entry/lock', (c) => c.lockEntry('t', { round: 1 }), true, { round: 1 }],
  ['POST /guests', (c) => c.addGuest('t', { name: 'Dad' }), true, { name: 'Dad' }],
  ['PUT /guests/g%2F1', (c) => c.saveGuest('t', 'g/1', picks), true, picks],
  ['POST /guests/g1/lock', (c) => c.lockGuest('t', 'g1', { round: 2 }), true, { round: 2 }],
  ['DELETE /guests/g1', (c) => c.deleteGuest('t', 'g1'), true]
]

describe('the client', () => {
  it.each(CALLS)('%s', async (route, call, withToken, body) => {
    const [client, fake] = clientWith(() => json({ fine: true }))
    expect(await call(client)).toEqual({ ok: true, value: { fine: true } })
    const [url, init] = vi.mocked(fake).mock.calls[0] as [string, RequestInit]
    expect(`${init.method} ${url.replace('https://s.test/api', '')}`).toBe(route)
    const headers = new Headers(init.headers)
    expect(headers.get('x-ffc-api-version')).toBe('1')
    expect(headers.get('authorization')).toBe(withToken ? 'Bearer t' : null)
    expect(init.body && JSON.parse(init.body as string)).toEqual(body)
    expect(init.redirect).toBe('error')
  })

  it('passes refusals on with a message and what the screen needs of the details', async () => {
    const refusal = (code: string, details?: object) => () =>
      json({ error: { code, message: 'for logs', details } }, 409)
    expect(await errorOf(refusal('round_locked', { rounds: [1, 2] }))).toEqual({
      code: 'round_locked',
      message: 'The picks for that round are locked.',
      rounds: [1, 2]
    })
    expect(await errorOf(refusal('code_not_in_team_name', { attemptsLeft: 3 }))).toMatchObject({
      attemptsLeft: 3
    })
    expect(await errorOf(refusal('invalid_request', { path: 'payload.name' }))).toMatchObject({
      message: expect.stringContaining('payload.name')
    })
    expect(await errorOf(refusal('update_required'))).toMatchObject({
      code: 'update_required',
      message: expect.stringContaining('Update the app')
    })
    // A code from a later version of the service, and one that is not a code at all.
    expect(await errorOf(refusal('brand_new'))).toMatchObject({ code: 'brand_new' })
    expect(await errorOf(refusal('toString'))).toMatchObject({
      message: 'The online service did not accept this.'
    })
  })

  it.each([
    ['no connection', () => Promise.reject(new TypeError('fetch failed')), 'unreachable'],
    ['a proxy error page', () => new Response('<html>', { status: 503 }), 'unreachable'],
    ['a page in place of the service', () => new Response('<html>'), 'bad_response'],
    ['a refusal without a code', () => new Response('no', { status: 404 }), 'bad_response'],
    ['an answer that is not an object', () => json([1]), 'bad_response']
  ] as const)('%s', async (_name, answer, code) => {
    expect(await errorOf(answer as () => Response)).toMatchObject({ code })
  })

  it('gives up on a service that does not answer', async () => {
    const hang = vi.fn(
      (_url: string, init: RequestInit) =>
        new Promise((_resolve, reject) => {
          init.signal!.addEventListener('abort', () => reject(init.signal!.reason))
        })
    ) as unknown as Fetch
    const client = createOnlineClient({ address: 'https://s.test', fetch: hang, timeoutMs: 20 })
    expect(await client.me('t')).toMatchObject({ ok: false, error: { code: 'unreachable' } })
  })
})
