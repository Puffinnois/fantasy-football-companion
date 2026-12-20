import { describe, expect, it } from 'vitest'
import { computeStandings, seedBy, type Standing, type WeeklyRow } from '@main/playoffs/standings'

/** One week: pairs of [rosterId, points] that played each other. */
const week = (n: number, ...games: [number, number][][]): WeeklyRow[] =>
  games.flatMap((game, i) =>
    game.map(([rosterId, points]) => ({ week: n, rosterId, matchupId: i + 1, points }))
  )

const OPTIONS = { playoffStartWeek: 15, medianGame: false }

const team = (rosterId: number, over: Partial<Standing> = {}): Standing => ({
  rosterId,
  wins: 0,
  losses: 0,
  ties: 0,
  pointsFor: 0,
  pointsAgainst: 0,
  allPlayWins: 0,
  allPlayLosses: 0,
  ...over
})

const order = (rows: { rosterId: number }[]): number[] => rows.map((r) => r.rosterId)

describe('computeStandings', () => {
  const rows = [
    ...week(1, [[1, 100.1], [2, 90]], [[3, 80], [4, 80]]), // prettier-ignore
    ...week(2, [[1, 70.2], [3, 95]], [[2, 110], [4, 60]]) // prettier-ignore
  ]

  it('counts results, points and all-play, ties included', () => {
    expect(computeStandings(rows, OPTIONS)).toEqual([
      team(1, { wins: 1, losses: 1, pointsFor: 170.3, pointsAgainst: 185, allPlayWins: 4, allPlayLosses: 2 }), // prettier-ignore
      team(2, { wins: 1, losses: 1, pointsFor: 200, pointsAgainst: 160.1, allPlayWins: 5, allPlayLosses: 1 }), // prettier-ignore
      team(3, { wins: 1, ties: 1, pointsFor: 175, pointsAgainst: 150.2, allPlayWins: 2, allPlayLosses: 3 }), // prettier-ignore
      team(4, { losses: 1, ties: 1, pointsFor: 140, pointsAgainst: 190, allPlayLosses: 5 })
    ])
  })

  it('adds one result a week against the median', () => {
    const record = computeStandings(rows, { ...OPTIONS, medianGame: true }).map((t) => [
      t.wins,
      t.losses,
      t.ties
    ])
    // Medians: 85 in week 1, 82.6 in week 2.
    expect(record).toEqual([
      [2, 2, 0],
      [3, 1, 0],
      [2, 1, 1],
      [0, 3, 1]
    ])
  })

  it('ties a score equal to the median', () => {
    const odd = week(1, [[1, 100], [2, 80]], [[3, 90]]) // prettier-ignore
    expect(computeStandings(odd, { ...OPTIONS, medianGame: true })[2]).toMatchObject({
      wins: 0,
      losses: 0,
      ties: 1
    })
  })

  it('ignores playoff weeks and weeks nobody has played', () => {
    const extra = [...rows, ...week(3, [[1, 0], [2, 0]]), ...week(15, [[1, 200], [2, 10]])] // prettier-ignore
    expect(computeStandings(extra, OPTIONS)).toEqual(computeStandings(rows, OPTIONS))
  })

  it('counts points and all-play, but no result, for a team without an opponent', () => {
    const idle: WeeklyRow[] = [1, 2].map((rosterId) => ({
      week: 1,
      rosterId,
      matchupId: null,
      points: rosterId * 50
    }))
    expect(computeStandings(idle, OPTIONS)).toEqual([
      team(1, { pointsFor: 50, allPlayLosses: 1 }),
      team(2, { pointsFor: 100, allPlayWins: 1 })
    ])
  })
})

describe('seedBy', () => {
  const table = [
    team(1, { wins: 8, pointsFor: 1500, allPlayWins: 80, allPlayLosses: 60 }),
    team(2, { wins: 9, pointsFor: 1400, allPlayWins: 70, allPlayLosses: 70 }),
    team(3, { wins: 8, pointsFor: 1600, allPlayWins: 80, allPlayLosses: 59 })
  ]

  it('seeds under each rule', () => {
    expect(order(seedBy('record', table))).toEqual([2, 3, 1])
    expect(order(seedBy('pointsFor', table))).toEqual([3, 1, 2])
    expect(order(seedBy('allPlay', table))).toEqual([3, 1, 2])
    expect(order(seedBy('strength', table, { 1: 5, 2: 7 }))).toEqual([2, 1, 3])
    expect(order(seedBy('manual', table))).toEqual([1, 2, 3])
  })

  it('numbers seeds from 1 and leaves the input alone', () => {
    const before = structuredClone(table)
    expect(seedBy('record', table).map((r) => r.seed)).toEqual([1, 2, 3])
    expect(table).toEqual(before)
  })

  it('needs strengths to seed by strength', () => {
    expect(() => seedBy('strength', table)).toThrow(/strength/)
  })
})
