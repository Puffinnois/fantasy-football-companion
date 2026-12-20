import { createScheduledController } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'
import { createD1Store } from '../src/d1Store'
import worker, { type Env } from '../src/index'
import { createHttpSleeper, SleeperUnavailable } from '../src/sleeper'
import type { EntryGuard } from '../src/store'
import { ANN, harness, LEAGUE, SEASON } from './harness'
import { testEnv } from './setup'

describe('Sleeper over HTTP', () => {
  const answering = (status: number, body: string, seen: string[] = []) =>
    createHttpSleeper('https://sleeper.test/v1', async (input) => {
      seen.push(String(input))
      return new Response(body, { status })
    })

  it('reads league users, with a new address each time to pass the cache', async () => {
    const seen: string[] = []
    const sleeper = answering(
      200,
      JSON.stringify([
        { user_id: '1', display_name: 'Cam', is_owner: true, metadata: { team_name: 'Kings' } },
        { user_id: '2', display_name: 'Ann', is_owner: null, metadata: null },
        { display_name: 'no id' },
        null
      ]),
      seen
    )
    expect(await sleeper.getLeagueUsers('1000')).toEqual([
      { userId: '1', displayName: 'Cam', teamName: 'Kings', isCommissioner: true },
      { userId: '2', displayName: 'Ann', teamName: null, isCommissioner: false }
    ])
    await sleeper.getLeagueUsers('1000')
    expect(seen[0]).toMatch(/^https:\/\/sleeper\.test\/v1\/league\/1000\/users\?fresh=/)
    expect(seen[1]).not.toBe(seen[0])
  })

  it('tells a missing league from a failure', async () => {
    expect(await answering(404, 'null').getLeague('1')).toBeNull()
    expect(await answering(200, 'null').getLeague('1')).toBeNull()
    expect(await answering(200, '[]').getLeagueUsers('1')).toEqual([])
    expect(await answering(200, '{"season":"2026"}').getLeague('1')).toEqual({
      leagueId: '1',
      season: 2026
    })
    for (const bad of [answering(500, ''), answering(429, ''), answering(200, '<html>')]) {
      await expect(bad.getLeague('1')).rejects.toThrow(SleeperUnavailable)
      await expect(bad.getLeagueUsers('1')).rejects.toThrow(SleeperUnavailable)
    }
    const offline = createHttpSleeper('https://sleeper.test', () => Promise.reject(new Error('x')))
    await expect(offline.getLeague('1')).rejects.toThrow(SleeperUnavailable)
  })
})

describe('guarded writes of the D1 store', () => {
  async function saved() {
    const h = harness()
    await h.published()
    await h.save(await h.signIn(ANN), { S1: 1 })
    const store = createD1Store(testEnv.DB)
    const league = (await store.getLeague(LEAGUE))!
    const [entry] = await store.listEntries(LEAGUE)
    const guard: EntryGuard = {
      publishRevision: league.publishRevision,
      version: entry.version,
      rounds: [1]
    }
    return { store, league, entry: { ...entry, picks: { S1: 4 } }, guard }
  }

  it('write nothing and bump nothing when something moved', async () => {
    const { store, league, entry, guard } = await saved()
    expect(await store.saveEntry(entry, { ...guard, version: guard.version! - 1 })).toBe(false)
    expect(await store.saveEntry(entry, { ...guard, publishRevision: 99 })).toBe(false)
    expect(await store.saveEntry({ ...entry, id: 'new' }, { ...guard, version: null })).toBe(false)
    const locks = [{ round: 2, at: 'now' }]
    expect(await store.lockEntry({ ...entry, version: 99 }, locks, guard.publishRevision)).toBe(
      false
    )
    expect(await store.lockEntry(entry, locks, 99)).toBe(false)
    await store.settleLocks(LEAGUE, 99, [{ round: 1, at: 'now' }])
    const write = {
      leagueId: LEAGUE,
      publishedId: 'p',
      joinCode: 'J',
      payload: league.published!.payload,
      reset: true,
      reopen: true
    }
    expect(await store.publish({ ...write, expected: 99 })).toBe(false)
    expect(await store.getLeague(LEAGUE)).toEqual(league)
    expect((await store.listEntries(LEAGUE))[0].picks).toEqual({ S1: 1 })
  })

  it('refuse a round settled between the read and the write', async () => {
    const { store, league, entry, guard } = await saved()
    await store.settleLocks(LEAGUE, guard.publishRevision, [{ round: 1, at: 'now' }])
    await store.settleLocks(LEAGUE, guard.publishRevision, [{ round: 1, at: 'again' }])
    const after = (await store.getLeague(LEAGUE))!
    expect(after.revision).toBe(league.revision + 1)
    expect(after.settled).toEqual([{ round: 1, at: 'now' }])
    expect(await store.saveEntry(entry, guard)).toBe(false)
    expect(await store.lockEntry(entry, [{ round: 1, at: 'x' }], guard.publishRevision)).toBe(false)
    expect(await store.saveEntry(entry, { ...guard, rounds: [2] })).toBe(true)
  })

  it('gives a token once per verification and per claim', async () => {
    const { store } = await saved()
    const grant = (tokenHash: string, userId: string, method: 'sleeper' | 'joinCode') => ({
      tokenHash,
      leagueId: LEAGUE,
      season: SEASON,
      purgeAt: 1,
      member: {
        sleeperUserId: userId,
        displayName: 'X',
        teamName: null,
        commissioner: false,
        method
      },
      now: 1
    })
    const claims = await Promise.all(
      ['c1', 'c2'].map((t) => store.grantByJoinCode(grant(t, '77', 'joinCode')))
    )
    expect(claims.filter(Boolean)).toHaveLength(1)
    const v = { idHash: 'v', leagueId: LEAGUE, season: SEASON, userId: '88', code: 'FC-1234' }
    expect(await store.addVerification({ ...v, createdAt: 1, expiresAt: 2 })).toBe(true)
    expect(await store.addVerification({ ...v, idHash: 'w', createdAt: 1, expiresAt: 2 })).toBe(
      false
    )
    const proofs = await Promise.all(
      ['p1', 'p2'].map((t) => store.grantByProof('v', grant(t, '88', 'sleeper')))
    )
    expect(proofs.filter(Boolean)).toHaveLength(1)
  })
})

describe('the Worker', () => {
  const bindings = env as unknown as Env
  const ask = (path: string, headers: Record<string, string> = {}) =>
    worker.fetch!(
      new Request(`https://service.test${path}`, { headers }) as never,
      bindings
    ) as Promise<Response>

  it('answers with the real bindings', async () => {
    expect(await (await ask('/health')).json()).toEqual({ ok: true, apiVersion: 1 })
    expect((await ask('/me')).status).toBe(400)
    expect((await ask('/me', { 'x-ffc-api-version': '1' })).status).toBe(401)
  })

  it('limits an address through the Cloudflare binding', async () => {
    const headers = { 'x-ffc-api-version': '1', 'cf-connecting-ip': '198.51.100.9' }
    const statuses: number[] = []
    // Twice the limit and a bit, in case the minute turns on the way.
    for (let i = 0; i < 45; i++) {
      statuses.push((await ask('/published?joinCode=ABCD-2345', headers)).status)
    }
    expect(statuses[0]).toBe(404)
    expect(statuses).toContain(429)
  })

  it('purges on its schedule', async () => {
    await testEnv.DB.prepare(
      "INSERT INTO leagues (league_id, season, purge_at) VALUES ('5', 2020, 1), ('6', 2090, 9e15)"
    ).run()
    await worker.scheduled!(createScheduledController(), bindings)
    const { results } = await testEnv.DB.prepare('SELECT league_id FROM leagues').all()
    expect(results).toEqual([{ league_id: '6' }])
  })
})
