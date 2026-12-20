import { beforeEach, describe, expect, it, vi } from 'vitest'
import { openDatabase, type Db } from '@main/db/connection'
import { migrate } from '@main/db/migrate'
import { getSleeperBracket } from '@main/db/repos/brackets'
import { upsertLeague } from '@main/db/repos/leagues'
import { SETTING_ACTIVE_LEAGUE, setSetting } from '@main/db/repos/settings'
import { setNflState } from '@main/db/repos/state'
import { replaceTeams } from '@main/db/repos/teams'
import type { SleeperClient } from '@main/sources/sleeper'
import type { SleeperBracketMatch, SleeperRoster } from '@main/sources/sleeper-types'
import { refreshBracket, sourceBracket, standingsFromTeams } from '@main/sync/bracketSync'
import { mapLeague, mapTeams } from '@main/sync/mappers'
import type { SyncLogEntry } from '@shared/types'
import * as po from '../../fixtures/playoffs'
import * as fx from '../../fixtures/sleeper'

const TS = '2026-12-19T12:00:00.000Z'

const rosters: SleeperRoster[] = po.standings().map((s) => ({
  ...fx.rosters[0],
  roster_id: s.rosterId,
  owner_id: null,
  settings: { wins: s.wins, losses: s.losses, fpts: s.pointsFor }
}))

describe('refreshBracket', () => {
  let db: Db
  const winners = vi.fn<() => Promise<SleeperBracketMatch[]>>()
  const losers = vi.fn<() => Promise<SleeperBracketMatch[]>>()

  const atWeek = (week: number, seasonType = 'regular'): void =>
    setNflState(db, { season: '2026', week, displayWeek: week, seasonType, fetchedAt: TS })
  const run = async (): Promise<SyncLogEntry> => {
    const sleeper = { getWinnersBracket: winners, getLosersBracket: losers }
    const { steps } = await refreshBracket({
      db,
      sleeper: sleeper as unknown as SleeperClient,
      now: () => new Date(TS)
    })
    return steps[0]
  }

  beforeEach(() => {
    db = openDatabase(':memory:')
    migrate(db)
    const settings = { ...fx.league.settings, ...po.playoffSettingsRaw }
    upsertLeague(db, mapLeague({ ...fx.league, settings }, TS), TS)
    replaceTeams(db, 'L1', mapTeams('L1', rosters, [], null), TS)
    setSetting(db, SETTING_ACTIVE_LEAGUE, 'L1')
    atWeek(15)
    winners.mockReset().mockResolvedValue(po.winnersBracket)
    losers.mockReset().mockResolvedValue(po.losersBracket)
  })

  it('stores both brackets with seeds from the league records', async () => {
    expect(await run()).toMatchObject({
      source: sourceBracket(2026),
      status: 'ok',
      rowsWritten: 19
    })
    const b = getSleeperBracket(db, 'L1', 2026)
    expect(b).toMatchObject({ seedsKnown: true, revision: 1 })
    expect(b?.entrants[0]).toEqual({ rosterId: 4, seed: 1 })
    expect(standingsFromTeams(db, 'L1').map((s) => s.rosterId)).toEqual(po.seedOrder)
  })

  it('fetches from one week before the playoffs, and in the NFL postseason', async () => {
    atWeek(13)
    expect(await run()).toMatchObject({ status: 'skipped', message: 'playoffs start in week 15' })
    expect(winners).not.toHaveBeenCalled()
    atWeek(14)
    expect((await run()).status).toBe('ok')
    atWeek(1, 'post')
    expect((await run()).status).toBe('ok')
  })

  it('an empty answer is not an error and keeps what is stored', async () => {
    winners.mockResolvedValue([])
    losers.mockResolvedValue([])
    expect(await run()).toMatchObject({ status: 'skipped', message: 'bracket not published yet' })
    expect(getSleeperBracket(db, 'L1', 2026)).toBeNull()
    winners.mockResolvedValue(po.winnersBracket)
    await run()
    winners.mockResolvedValue([])
    await run()
    expect(getSleeperBracket(db, 'L1', 2026)?.matches).toHaveLength(7)
  })

  it('brings results in on a later refresh without a new revision', async () => {
    await run()
    winners.mockResolvedValue(
      po.winnersBracket.map((m) =>
        m.m === 1 ? { ...m, w: 5, l: 3 } : m.m === 3 ? { ...m, t2: 5 } : m
      )
    )
    await run()
    expect(getSleeperBracket(db, 'L1', 2026)).toMatchObject({
      revision: 1,
      decided: [{ matchId: 'w1', winner: 5, loser: 3 }]
    })
  })

  it('skips a league without playoffs, logs a failure, and does nothing without a league', async () => {
    winners.mockRejectedValue(new Error('Sleeper 503'))
    expect(await run()).toMatchObject({ status: 'error', message: 'Sleeper 503' })
    const settings = { num_teams: 2 }
    upsertLeague(db, mapLeague({ ...fx.league, settings }, TS), TS)
    expect(await run()).toMatchObject({
      status: 'skipped',
      message: 'the league has no playoffs'
    })
    setSetting(db, SETTING_ACTIVE_LEAGUE, '')
    expect(await run()).toBeUndefined()
  })
})
