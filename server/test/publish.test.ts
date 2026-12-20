import { describe, expect, it } from 'vitest'
import type { DiscoverResponse } from '../src/api'
import {
  ANN,
  BOB,
  bracketPayload,
  COMMISSIONER,
  fourTeams,
  harness,
  LEAGUE,
  LOCK_1,
  LOCK_2,
  OTHER_LEAGUE
} from './harness'

describe('publish', () => {
  it('stores the bracket and gives an id and a join code', async () => {
    const h = harness()
    const token = await h.signIn(COMMISSIONER)
    const first = await h.publish(token)
    expect(first.body.joinCode).toMatch(/^[2-9A-HJ-NP-Z]{4}-[2-9A-HJ-NP-Z]{4}$/)
    const again = await h.publish(token, bracketPayload({ roundPoints: [2, 4] }))
    expect(again.body.publishedId).toBe(first.body.publishedId)
    expect(again.body.joinCode).toBe(first.body.joinCode)
    expect(again.body.revision).toBeGreaterThan(first.body.revision)
  })

  it('is for the commissioner of that league and season only', async () => {
    const h = harness()
    const { commissioner } = await h.published()
    const ann = await h.signIn(ANN)
    expect((await h.publish(ann)).code).toBe('not_commissioner')
    for (const [method, path, body] of [
      ['PATCH', '/settings', { joinCodeOnly: true }],
      ['POST', '/guests', { name: 'Dad' }],
      ['DELETE', `/league?leagueId=${LEAGUE}`, undefined]
    ] as const) {
      expect((await h.call(method, path, { token: ann, body })).code).toBe('not_commissioner')
    }
    const other = bracketPayload({}, fourTeams({ leagueId: OTHER_LEAGUE }))
    expect((await h.publish(commissioner, other)).code).toBe('invalid_request')
    const past = bracketPayload({}, fourTeams({ season: 2025 }))
    expect((await h.publish(commissioner, past)).code).toBe('invalid_request')
  })

  it('follows a change of commissioner on Sleeper', async () => {
    const h = harness()
    const { commissioner } = await h.published()
    const ann = await h.signIn(ANN)
    h.sleeper.find(COMMISSIONER).isCommissioner = false
    h.sleeper.find(ANN).isCommissioner = true
    expect((await h.publish(commissioner)).code).toBe('not_commissioner')
    expect((await h.publish(ann)).status).toBe(200)
    expect((await h.state(commissioner)).joinCode).toBeNull()
    expect((await h.state(ann)).joinCode).not.toBeNull()
  })

  it('signs out members who left, but not when Sleeper answers nothing', async () => {
    const h = harness()
    const { commissioner } = await h.published()
    const bob = await h.signIn(BOB)
    const all = h.sleeper.users.get(LEAGUE)!
    h.sleeper.users.set(LEAGUE, [])
    expect((await h.publish(commissioner)).code).toBe('league_not_found')
    expect((await h.call('GET', '/me', { token: bob })).status).toBe(200)
    h.sleeper.users.set(
      LEAGUE,
      all.filter((u) => u.userId !== BOB)
    )
    expect((await h.publish(commissioner)).status).toBe(200)
    expect((await h.call('GET', '/me', { token: bob })).code).toBe('unauthorized')
  })

  it('refuses an older revision of the bracket', async () => {
    const h = harness()
    const { commissioner } = await h.published(bracketPayload({}, fourTeams({ revision: 3 })))
    const answer = await h.publish(commissioner, bracketPayload({}, fourTeams({ revision: 2 })))
    expect([answer.status, answer.code, answer.details]).toEqual([
      409,
      'stale_bracket',
      { revision: 3 }
    ])
  })

  it('never opens a locked round again', async () => {
    const h = harness()
    const { commissioner } = await h.published()
    const later = bracketPayload({
      locks: [
        { round: 1, at: '2026-12-19T01:15:00Z' },
        { round: 2, at: LOCK_2 }
      ]
    })
    // Before the lock the time can move, and back.
    expect((await h.publish(commissioner, later)).status).toBe(200)
    expect((await h.publish(commissioner)).status).toBe(200)

    h.clock.now = Date.parse(LOCK_1)
    const refused = await h.publish(commissioner, later)
    expect([refused.code, refused.details]).toEqual(['round_locked', { rounds: [1] }])
    // Neither by dropping the challenge and bringing it back.
    expect((await h.publish(commissioner, bracketPayload(null))).status).toBe(200)
    expect((await h.publish(commissioner, later)).code).toBe('round_locked')
    expect((await h.publish(commissioner)).status).toBe(200)
  })

  it('asks before another bracket deletes the entries', async () => {
    const h = harness()
    const { commissioner } = await h.published()
    const ann = await h.signIn(ANN)
    await h.save(ann, { S1: 1 })
    h.clock.now = Date.parse(LOCK_1)
    await h.state(ann)

    const other = bracketPayload(
      { locks: [1, 2].map((round) => ({ round, at: LOCK_2 })) },
      fourTeams({ id: 'b2' })
    )
    expect((await h.publish(commissioner, other)).code).toBe('entries_exist')
    expect((await h.state(ann)).entries).toHaveLength(1)
    expect((await h.publish(commissioner, other, { replaceEntries: true })).status).toBe(200)
    const after = await h.state(ann)
    expect(after.entries).toEqual([])
    expect(after.rounds.map((r) => r.locked)).toEqual([false, false])
  })
})

describe('discover', () => {
  const find = (h: ReturnType<typeof harness>, query: string) =>
    h.call<DiscoverResponse>('GET', `/published?${query}`)

  it('finds a bracket by league and season, or by join code, without a token', async () => {
    const h = harness()
    const { joinCode } = await h.published()
    const byLeague = await find(h, `leagueId=${LEAGUE}&season=2026`)
    expect(byLeague.body.payload).toEqual(bracketPayload())
    // The join code would let anyone claim a member, so it is not part of the answer.
    expect(JSON.stringify(byLeague.body)).not.toContain(joinCode.slice(0, 4) + joinCode.slice(5))
    expect(byLeague.body).not.toHaveProperty('joinCode')
    const byCode = await find(h, `joinCode=${joinCode}`)
    expect(byCode.body.publishedId).toBe(byLeague.body.publishedId)
  })

  it('answers not_published for the rest', async () => {
    const h = harness()
    await h.signIn(COMMISSIONER)
    for (const query of [
      `leagueId=${LEAGUE}&season=2026`,
      `leagueId=${OTHER_LEAGUE}&season=2026`,
      'joinCode=ABCD-2345'
    ]) {
      const answer = await find(h, query)
      expect([answer.status, answer.code]).toEqual([404, 'not_published'])
    }
    await h.published()
    expect((await find(h, `leagueId=${LEAGUE}&season=2025`)).code).toBe('not_published')
    expect((await find(h, 'leagueId=x&season=2026')).code).toBe('invalid_request')
    expect((await find(h, `leagueId=${LEAGUE}`)).code).toBe('invalid_request')
  })
})
