import { describe, expect, it } from 'vitest'
import {
  ANN,
  BOB,
  bracketPayload,
  COMMISSIONER,
  fourTeams,
  harness,
  LEAGUE,
  LOCK_1,
  OTHER_LEAGUE
} from './harness'
import { testEnv } from './setup'

const TABLES = [
  'leagues',
  'members',
  'tokens',
  'verifications',
  'entries',
  'round_locks',
  'entry_locks'
]

async function rows(leagueId: string): Promise<Record<string, number>> {
  const counts: Record<string, number> = {}
  for (const table of TABLES) {
    const where =
      table === 'entry_locks'
        ? 'entry_id IN (SELECT id FROM entries WHERE league_id = ?1)'
        : 'league_id = ?1'
    counts[table] = (await testEnv.DB.prepare(`SELECT count(*) AS n FROM ${table} WHERE ${where}`)
      .bind(leagueId)
      .first<number>('n'))!
  }
  return counts
}

/** A league with a row in every table. */
async function full() {
  const h = harness()
  const { commissioner } = await h.published()
  const ann = await h.signIn(ANN)
  await h.save(ann, { S1: 1, F: 1 })
  await h.call('POST', '/entry/lock', { token: ann, body: { round: 2 } })
  const other = await h.signIn(COMMISSIONER, OTHER_LEAGUE)
  await h.publish(other, bracketPayload({}, fourTeams({ leagueId: OTHER_LEAGUE })))
  h.clock.now = Date.parse(LOCK_1)
  await h.state(ann)
  for (const n of Object.values(await rows(LEAGUE))) expect(n).toBeGreaterThan(0)
  return { h, commissioner, ann, other }
}
const orphans = async (): Promise<number> =>
  (await testEnv.DB.prepare(
    'SELECT count(*) AS n FROM entry_locks WHERE entry_id NOT IN (SELECT id FROM entries)'
  ).first<number>('n'))!

const EMPTY = Object.fromEntries(TABLES.map((t) => [t, 0]))

describe('deleting a league', () => {
  it('removes every row of it and nothing else', async () => {
    const { h, commissioner, ann, other } = await full()
    const path = `/league?leagueId=${LEAGUE}`
    expect((await h.call('DELETE', path, { token: ann })).code).toBe('not_commissioner')
    expect((await h.call('DELETE', path, { token: other })).code).toBe('invalid_request')
    expect((await h.call('DELETE', '/league', { token: commissioner })).code).toBe(
      'invalid_request'
    )
    expect((await h.call('DELETE', path, { token: commissioner })).status).toBe(200)
    expect(await rows(LEAGUE)).toEqual(EMPTY)
    expect(await orphans()).toBe(0)
    expect((await h.call('GET', '/me', { token: ann })).code).toBe('unauthorized')
    expect((await h.state(other)).payload.leagueId).toBe(OTHER_LEAGUE)
  })

  it('works while Sleeper is down or has dropped the league, for the known commissioner', async () => {
    for (const lose of [
      (h: ReturnType<typeof harness>) => (h.sleeper.down = true),
      (h: ReturnType<typeof harness>) => h.sleeper.users.delete(LEAGUE)
    ]) {
      const h = harness()
      const { commissioner } = await h.published()
      const bob = await h.signIn(BOB)
      lose(h)
      const path = `/league?leagueId=${LEAGUE}`
      expect((await h.call('DELETE', path, { token: bob })).status).toBeGreaterThan(400)
      expect((await h.publish(commissioner)).status).toBeGreaterThan(400)
      expect((await h.call('DELETE', path, { token: commissioner })).status).toBe(200)
      expect(await rows(LEAGUE)).toEqual(EMPTY)
    }
  })
})

describe('purge', () => {
  it('removes a league six months after its season, not before', async () => {
    const { h } = await full()
    h.clock.now = Date.parse('2027-07-31T23:59:59Z')
    expect(await h.service.purge()).toEqual({ leagues: 0 })
    expect((await rows(LEAGUE)).entries).toBe(1)
    h.clock.now = Date.parse('2027-08-01T00:00:00Z')
    expect(await h.service.purge()).toEqual({ leagues: 2 })
    expect(await rows(LEAGUE)).toEqual(EMPTY)
    expect(await orphans()).toBe(0)
  })

  it('removes verifications after thirty days', async () => {
    const h = harness()
    await h.signIn(ANN)
    h.clock.now += 30 * 24 * 3_600_000
    await h.service.purge()
    expect((await rows(LEAGUE)).verifications).toBe(1)
    h.clock.now += 1
    await h.service.purge()
    expect(await rows(LEAGUE)).toMatchObject({ verifications: 0, leagues: 1, tokens: 1 })
  })
})
