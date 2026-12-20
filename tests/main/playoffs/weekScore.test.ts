import { describe, expect, it } from 'vitest'
import { teamWeekScore, type TeamWeekInput } from '@main/playoffs/weekScore'

const player = (id: string, position: string): TeamWeekInput['players'][number] => ({
  id,
  name: id,
  position
})

const input = (over: Partial<TeamWeekInput> = {}): TeamWeekInput => ({
  rosterId: 4,
  week: 15,
  starters: ['qb', 'rb1', 'wr1'],
  players: [
    player('qb', 'QB'),
    player('rb1', 'RB'),
    player('rb2', 'RB'),
    player('wr1', 'WR'),
    player('wr2', 'WR')
  ],
  points: { qb: 20.1, rb1: 5.2, rb2: 12, wr1: 9, wr2: 14.5 },
  rosterSlots: [
    { slot: 'QB', count: 1 },
    { slot: 'RB', count: 1 },
    { slot: 'FLEX', count: 1 },
    { slot: 'BN', count: 2 }
  ],
  lineup: 'starters',
  ...over
})

const STARTERS = { points: 34.3, benchPoints: 26.5, lineupUsed: 'starters' }
const OPTIMAL = { points: 46.6, benchPoints: 14.2, lineupUsed: 'optimal' }

describe('teamWeekScore', () => {
  it('sums the starters', () => {
    expect(teamWeekScore(input())).toEqual({ rosterId: 4, week: 15, projected: null, ...STARTERS })
  })

  it('keeps the starters rule with an empty slot', () => {
    expect(teamWeekScore(input({ starters: ['qb', '0', 'wr1'] }))).toMatchObject({
      points: 29.1,
      benchPoints: 31.7,
      lineupUsed: 'starters'
    })
  })

  it('places the best lineup over the roster slots', () => {
    expect(teamWeekScore(input({ lineup: 'optimal' }))).toMatchObject(OPTIMAL)
  })

  it('startersElseOptimal uses a lineup that is set', () => {
    const set = input({ lineup: 'startersElseOptimal', outAllWeek: new Set(['rb2']) })
    expect(teamWeekScore(set)).toMatchObject(STARTERS)
  })

  it.each([
    ['an empty slot', { starters: ['qb', '0', 'wr1'] }],
    ['a missing slot', { starters: ['qb', 'rb1'] }],
    ['no lineup at all', { starters: [] }],
    ['a starter who was out', { outAllWeek: new Set(['wr1']) }]
  ])('startersElseOptimal falls back on %s', (_, over) => {
    expect(teamWeekScore(input({ lineup: 'startersElseOptimal', ...over }))).toMatchObject(OPTIMAL)
  })

  it('takes the official points only when the starters count', () => {
    expect(teamWeekScore(input({ officialPoints: 36 }))).toMatchObject({ ...STARTERS, points: 36 })
    expect(teamWeekScore(input({ officialPoints: 36, lineup: 'optimal' }))).toMatchObject(OPTIMAL)
  })

  it('scores a player without points as 0 and passes the projection on', () => {
    expect(teamWeekScore(input({ points: {}, projected: 101.5 }))).toMatchObject({
      points: 0,
      benchPoints: 0,
      projected: 101.5
    })
  })
})
