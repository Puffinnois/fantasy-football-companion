import { describe, expect, it } from 'vitest'
import { ANN, bracketPayload, COMMISSIONER, fourTeams, harness, LEAGUE, LOCK_1 } from './harness'

describe('API version', () => {
  it('is needed on every request and refused when unsupported', async () => {
    const h = harness()
    const ask = (version: string | null) =>
      h.call('GET', `/published?leagueId=${LEAGUE}&season=2026`, { version })
    const old = await ask('0')
    expect([old.status, old.code, old.details]).toEqual([
      426,
      'update_required',
      { min: 1, max: 1 }
    ])
    expect((await ask(null)).code).toBe('version_required')
    expect((await ask('one')).code).toBe('version_required')
    expect((await ask('2')).code).toBe('version_unknown')
    expect((await ask('1')).code).toBe('not_published')
  })

  it('is checked before anything is written', async () => {
    const h = harness()
    const { commissioner } = await h.published()
    const before = (await h.state(commissioner)).revision
    const answer = await h.call('PUT', '/published', {
      token: commissioner,
      version: '0',
      body: { payload: bracketPayload() }
    })
    expect(answer.status).toBe(426)
    expect((await h.state(commissioner)).revision).toBe(before)
  })
})

describe('routing', () => {
  it('answers health without a version, and refuses unknown paths and methods', async () => {
    const h = harness()
    expect((await h.call('GET', '/health', { version: null })).body).toEqual({
      ok: true,
      apiVersion: 1
    })
    expect((await h.call('GET', '/nothing')).status).toBe(404)
    expect((await h.call('DELETE', '/state')).status).toBe(405)
    expect((await h.call('GET', '/health')).headers.get('cache-control')).toBe('no-store')
  })
})

describe('rate limits', () => {
  it('count per address', async () => {
    const h = harness()
    h.limiter.limits.address = 3
    const ask = (address: string) => h.call('GET', '/me', { address })
    for (let i = 0; i < 3; i++) expect((await ask('a')).status).toBe(401)
    const over = await ask('a')
    expect([over.status, over.code, over.headers.get('retry-after')]).toEqual([
      429,
      'rate_limited',
      '60'
    ])
    expect((await ask('b')).status).toBe(401)
    h.clock.now += 60_000
    expect((await ask('a')).status).toBe(401)
  })

  it('count per token, whatever the address', async () => {
    const h = harness()
    const ann = await h.signIn(ANN)
    const commissioner = await h.signIn(COMMISSIONER)
    h.limiter.limits.token = 2
    const ask = (token: string, address: string) => h.call('GET', '/me', { token, address })
    expect((await ask(ann, 'a')).status).toBe(200)
    expect((await ask(ann, 'b')).status).toBe(200)
    expect((await ask(ann, 'c')).code).toBe('rate_limited')
    expect((await ask(commissioner, 'c')).status).toBe(200)
  })

  it('are tighter for guessing and for calls that reach Sleeper', async () => {
    const h = harness()
    h.limiter.limits.sensitive = 4
    const guess = () => h.call('GET', '/published?joinCode=ABCD-2345')
    await h.call('POST', '/verify/start', { body: {} })
    await h.call('POST', '/verify/check', { body: {} })
    await h.call('POST', '/claims', { body: {} })
    expect((await guess()).code).toBe('not_published')
    expect((await guess()).code).toBe('rate_limited')
    expect((await h.call('POST', '/verify/start', { body: {} })).code).toBe('rate_limited')
    // Looking for the league's own bracket is what every page opening does.
    expect((await h.call('GET', `/published?leagueId=${LEAGUE}&season=2026`)).status).toBe(404)
  })
})

describe('payload checks', () => {
  it('refuse bodies over the limit, with or without a length header', async () => {
    const h = harness()
    const { commissioner } = await h.published()
    const entry = await h.call('PUT', '/entry', { token: commissioner, body: 'x'.repeat(17_000) })
    expect([entry.status, entry.code]).toEqual([413, 'payload_too_large'])
    const bracket = await h.call('PUT', '/published', {
      token: commissioner,
      body: 'x'.repeat(66_000)
    })
    expect(bracket.status).toBe(413)

    const stream = new Blob(['x'.repeat(17_000)]).stream()
    const response = await h.service.handle(
      new Request('https://service.test/entry', {
        method: 'PUT',
        headers: { 'x-ffc-api-version': '1', authorization: `Bearer ${commissioner}` },
        body: stream
      })
    )
    expect(response.status).toBe(413)
  })

  it('accept a Sleeper bracket with its own fields and drop unknown ones', async () => {
    const h = harness()
    const sleeper = fourTeams({
      source: 'sleeper',
      official: false,
      entrants: [1, 2, 3, 4].map((rosterId) => ({ rosterId, seed: 0 })),
      matches: [
        { id: '1', section: 'main', round: 1, a: { rosterId: 1 }, b: { rosterId: 4 } },
        { id: '2', section: 'main', round: 1, a: { rosterId: 2 }, b: { rosterId: 3 } },
        {
          id: '3',
          section: 'main',
          round: 2,
          a: { winnerOf: '1' },
          b: { winnerOf: '2' },
          place: 1
        },
        { id: '4', section: 'main', round: 2, a: { loserOf: '1' }, b: { loserOf: '2' }, place: 3 }
      ],
      decided: [{ matchId: '1', winner: 1, loser: 4 }],
      seedsKnown: false
    })
    const payload = bracketPayload({}, sleeper)
    const token = await h.signIn(COMMISSIONER)
    const extra = { ...payload, junk: 'x', bracket: { ...payload.bracket, email: 'a@b.c' } }
    expect((await h.publish(token, extra)).status).toBe(200)
    expect((await h.state(token)).payload).toEqual(payload)
  })

  const edit = (change: (p: ReturnType<typeof bracketPayload>) => void): unknown => {
    const payload = structuredClone(bracketPayload())
    change(payload)
    return payload
  }
  const broken: [string, unknown][] = [
    ['another kind', { ...bracketPayload(), kind: 'picks' }],
    ['another version', { ...bracketPayload(), v: 2 }],
    ['no challenge field', { ...bracketPayload(), challenge: undefined }],
    ['a league that is not the bracket league', { ...bracketPayload(), leagueId: '2000' }],
    ['a season that is not the bracket season', { ...bracketPayload(), season: 2025 }],
    ['one team', edit((p) => (p.bracket.entrants = p.bracket.entrants.slice(0, 1)))],
    ['a team twice', edit((p) => (p.bracket.entrants[1].rosterId = 1))],
    ['a seed twice', edit((p) => (p.bracket.entrants[1].seed = 1))],
    ['a match id twice', edit((p) => (p.bracket.matches[1].id = 'S1'))],
    ['an id that is not one', edit((p) => (p.bracket.matches[1].id = '__proto__'))],
    ['a match in no round', edit((p) => (p.bracket.matches[0].round = 3))],
    ['an unknown seed', edit((p) => (p.bracket.matches[0].a = { seed: 9 }))],
    ['a match fed by itself', edit((p) => (p.bracket.matches[2].a = { winnerOf: 'F' }))],
    ['an unknown slot', edit((p) => (p.bracket.matches[0].a = {} as never))],
    ['week 19', edit((p) => (p.bracket.rounds[0].weeks = [19]))],
    ['three weeks', edit((p) => (p.bracket.rounds[0].weeks = [14, 15, 16]))],
    ['a points round without a cut', edit((p) => (p.bracket.rounds[0].kind = 'points'))],
    ['a long name', edit((p) => (p.bracket.name = 'x'.repeat(201)))],
    ['a control character', edit((p) => (p.bracket.name = 'a\u0000b'))],
    ['a text for a number', edit((p) => (p.bracket.revision = '1' as never))],
    ['an unknown lineup rule', edit((p) => (p.bracket.format.lineup = 'best' as never))],
    ['65 matches', edit((p) => (p.bracket.matches = Array(65).fill(p.bracket.matches[0])))],
    [
      'an override for an unknown match',
      edit((p) => (p.bracket.overrides = [{ matchId: 'X', winner: 1, note: '' }]))
    ],
    ['a challenge on another bracket', edit((p) => (p.challenge!.bracketId = 'b9'))],
    ['a round without a lock', edit((p) => p.challenge!.locks.pop())],
    ['a lock for no round', edit((p) => (p.challenge!.locks[1].round = 7))],
    ['a lock without a zone', edit((p) => (p.challenge!.locks[0].at = '2026-12-18T01:15:00'))],
    ['negative points', edit((p) => (p.challenge!.roundPoints = [-1]))],
    [
      'a full bracket that re-seeds',
      edit((p) => {
        p.challenge!.mode = 'full'
        p.bracket.format = { ...p.bracket.format, reseed: true }
      })
    ]
  ]
  it('refuse a malformed bracket', async () => {
    const h = harness()
    const token = await h.signIn(COMMISSIONER)
    for (const [what, payload] of broken) {
      const answer = await h.publish(token, payload as never)
      expect([what, answer.status, answer.code]).toEqual([what, 400, 'invalid_request'])
      expect(typeof answer.details?.path).toBe('string')
    }
    expect((await h.call('GET', `/published?leagueId=${LEAGUE}&season=2026`)).status).toBe(404)
  })

  it('store lock times in UTC', async () => {
    const h = harness()
    const token = await h.signIn(COMMISSIONER)
    const payload = bracketPayload({
      mode: 'full',
      locks: [{ round: 1, at: '2026-12-17T20:15:00-05:00' }]
    })
    await h.publish(token, payload)
    expect((await h.state(token)).rounds.map((r) => r.at)).toEqual([LOCK_1, LOCK_1])
  })
})
