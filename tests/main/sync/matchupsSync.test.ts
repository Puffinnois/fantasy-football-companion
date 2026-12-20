import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Db } from '@main/db/connection'
import { listMatchups, replaceMatchupsWeek } from '@main/db/repos/matchups'
import { setNflState } from '@main/db/repos/state'
import type { SleeperClient } from '@main/sources/sleeper'
import type { SleeperMatchup } from '@main/sources/sleeper-types'
import {
  mapMatchups,
  MATCHUPS_PAST_FRESHNESS_MS,
  refreshMatchups,
  sourceMatchups
} from '@main/sync/matchupsSync'
import type { SyncDeps } from '@main/sync/step'
import { seedLeague, SEED_TS } from '../../fixtures/db'
import * as po from '../../fixtures/playoffs'
import * as fx from '../../fixtures/sleeper'

const T0 = new Date('2026-09-20T12:00:00.000Z')

function deps(db: Db, getMatchups: SleeperClient['getMatchups'], now = T0): SyncDeps {
  return { db, sleeper: { getMatchups } as unknown as SleeperClient, now: () => now }
}

const byWeek = vi.fn(async (_l: string, week: number) => fx.matchups(week))

describe('mapMatchups', () => {
  it('keeps slot order, defaults missing arrays and points', () => {
    const items: SleeperMatchup[] = [
      { roster_id: 3, matchup_id: null, starters: null, players: null, points: null },
      ...fx.matchups(1)
    ]
    expect(mapMatchups(items)[0]).toEqual({
      rosterId: 3,
      matchupId: null,
      starters: [],
      players: [],
      points: 0,
      playersPoints: null
    })
    expect(mapMatchups(items)[1]).toEqual({
      rosterId: 1,
      matchupId: 1,
      starters: ['4866', '6794', '0', 'LAR'],
      players: ['4866', '6794', '8259', 'LAR'],
      points: 101,
      playersPoints: null
    })
  })
})

describe('mapMatchups on a real playoff week', () => {
  it('keeps every roster, the two outside both brackets included, with player points', () => {
    const rows = mapMatchups(po.matchupsWeek15)
    expect(rows).toHaveLength(16)
    expect(rows.filter((r) => r.matchupId === null).map((r) => r.rosterId)).toEqual(
      expect.arrayContaining([7, 12])
    )
    expect(rows.find((r) => r.rosterId === 1)?.playersPoints).toMatchObject({
      '9753': 7.7,
      '13414': 9.1
    })
  })
})

describe('refreshMatchups', () => {
  let db: Db
  beforeEach(() => {
    db = seedLeague()
    setNflState(db, {
      season: '2026',
      week: 3,
      displayWeek: 3,
      seasonType: 'regular',
      fetchedAt: SEED_TS
    })
    byWeek.mockClear()
  })

  it('fetches all 18 weeks the first time, stores them and reports the counts', async () => {
    const getMatchups = vi.fn(async (_l: string, week: number) =>
      week <= 15 ? fx.matchups(week) : []
    )
    const entry = await refreshMatchups(deps(db, getMatchups), 'L1', false)
    expect(entry).toMatchObject({ source: sourceMatchups(2026), status: 'ok', rowsWritten: 18 })
    expect(entry.message).toBe('18 weeks fetched, 2 teams')
    expect(getMatchups).toHaveBeenCalledTimes(18)
    const rows = listMatchups(db, 'L1', 2026)
    expect(rows).toHaveLength(30)
    expect(rows.find((r) => r.week === 2 && r.rosterId === 1)).toMatchObject({
      points: 102,
      updatedAt: T0.toISOString()
    })
  })

  it('skips fresh past weeks, always refetches the current and future weeks', async () => {
    await refreshMatchups(deps(db, byWeek), 'L1', false)
    const second = vi.fn(async (_l: string, week: number) => fx.matchups(week))
    const later = new Date(T0.getTime() + 60 * 60 * 1000)
    const entry = await refreshMatchups(deps(db, second, later), 'L1', false)
    expect(second.mock.calls.map((c) => c[1])).toEqual([
      3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18
    ])
    expect(entry.message).toBe('16 weeks fetched, 2 teams')
    const stale = new Date(T0.getTime() + MATCHUPS_PAST_FRESHNESS_MS + 1)
    const third = vi.fn(async (_l: string, week: number) => fx.matchups(week))
    await refreshMatchups(deps(db, third, stale), 'L1', false)
    expect(third).toHaveBeenCalledTimes(18)
  })

  const atWeek = (week: number, displayWeek = week, seasonType = 'regular'): void =>
    setNflState(db, { season: '2026', week, displayWeek, seasonType, fetchedAt: SEED_TS })
  const weeksFetched = async (now: Date): Promise<number[]> => {
    const client = vi.fn(async (_l: string, week: number) => fx.matchups(week))
    await refreshMatchups(deps(db, client, now), 'L1', false)
    return client.mock.calls.map((c) => c[1])
  }
  const DAY = 24 * 60 * 60 * 1000

  it('refetches a week stored while it was being played once it is over, then keeps it', async () => {
    const partial = vi.fn(async (_l: string, week: number) =>
      fx.matchups(week).map((m) => ({ ...m, points: week === 3 ? 7 : m.points }))
    )
    await refreshMatchups(deps(db, partial), 'L1', false)
    atWeek(4)
    const full = vi.fn(async (_l: string, week: number) =>
      fx.matchups(week).map((m) => ({ ...m, points: 120 }))
    )
    await refreshMatchups(deps(db, full, new Date(T0.getTime() + 3 * DAY)), 'L1', false)
    expect(full.mock.calls.map((c) => c[1])[0]).toBe(3)
    const week3 = listMatchups(db, 'L1', 2026).filter((r) => r.week === 3)
    expect(week3.map((r) => r.points)).toEqual([120, 120])
    expect((await weeksFetched(new Date(T0.getTime() + 4 * DAY)))[0]).toBe(4)
  })

  it('refetches rows from before the final flag once', async () => {
    const ts = new Date(T0.getTime() - DAY).toISOString()
    for (const week of [1, 2])
      replaceMatchupsWeek(db, 'L1', 2026, week, mapMatchups(fx.matchups(week)), ts)
    expect((await weeksFetched(T0)).slice(0, 3)).toEqual([1, 2, 3])
    expect((await weeksFetched(T0))[0]).toBe(3)
  })

  it('does not call a week over while Sleeper still displays it', async () => {
    atWeek(3, 2)
    await weeksFetched(T0)
    atWeek(3)
    expect((await weeksFetched(T0)).slice(0, 2)).toEqual([2, 3])
  })

  it('treats every week as over in the NFL postseason, which counts from week 1', async () => {
    atWeek(1, 1, 'post')
    expect(await weeksFetched(T0)).toHaveLength(18)
    expect(await weeksFetched(T0)).toEqual([])
  })

  it('force refetches everything and an empty answer clears a stored week', async () => {
    await refreshMatchups(deps(db, byWeek), 'L1', false)
    const empty = vi.fn(async (_l: string, week: number) => (week === 1 ? [] : fx.matchups(week)))
    await refreshMatchups(deps(db, empty), 'L1', true)
    expect(empty).toHaveBeenCalledTimes(18)
    expect(listMatchups(db, 'L1', 2026).some((r) => r.week === 1)).toBe(false)
  })

  it('records a failed step and keeps what was stored so far', async () => {
    const failing = vi.fn(async (_l: string, week: number) => {
      if (week === 4) throw new Error('boom')
      return fx.matchups(week)
    })
    const entry = await refreshMatchups(deps(db, failing), 'L1', false)
    expect(entry.status).toBe('error')
    expect(entry.message).toBe('boom')
    expect(listMatchups(db, 'L1', 2026).map((r) => r.week)).toEqual([1, 1, 2, 2, 3, 3])
  })
})
