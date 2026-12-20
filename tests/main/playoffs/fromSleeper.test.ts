import { describe, expect, it } from 'vitest'
import { bracketFromSleeper, type SleeperBracketInput } from '@main/playoffs/fromSleeper'
import type { SleeperBracketMatch } from '@main/sources/sleeper-types'
import type { Bracket } from '@shared/playoffs'
import * as po from '../../fixtures/playoffs'

const build = (over: Partial<SleeperBracketInput> = {}): Bracket =>
  bracketFromSleeper({
    leagueId: 'L1',
    season: 2026,
    settings: po.playoffSettings,
    winners: po.winnersBracket,
    losers: po.losersBracket,
    standings: po.standings(),
    ...over
  })

const weeksOf = (b: Bracket): number[][] =>
  b.rounds.filter((r) => r.section === 'main').map((r) => r.weeks)

/** The winners bracket with results and the teams they send on. */
const played = (patch: Record<number, Partial<SleeperBracketMatch>>): SleeperBracketMatch[] =>
  po.winnersBracket.map((m) => ({ ...m, ...patch[m.m] }))

describe('bracketFromSleeper', () => {
  it('maps the real 16-team league: two sections, slots, places and weeks', () => {
    const b = build()
    expect(b).toMatchObject({
      id: 'sleeper:L1:2026',
      source: 'sleeper',
      official: false,
      seedsKnown: true,
      decided: [],
      overrides: [],
      format: { reseed: false, lineup: 'starters', scoring: { kind: 'league' } }
    })
    expect(b.matches).toHaveLength(7 + 12)
    const match = (id: string): unknown => b.matches.find((m) => m.id === id)
    expect(match('w1')).toEqual({
      id: 'w1',
      section: 'main',
      round: 1,
      a: { rosterId: 3 },
      b: { rosterId: 5 }
    })
    expect(match('w3')).toMatchObject({ round: 2, a: { rosterId: 4 }, b: { winnerOf: 'w1' } })
    expect(match('w5')).toMatchObject({ a: { loserOf: 'w1' }, b: { loserOf: 'w2' }, place: 5 })
    expect(match('w6')).toMatchObject({ a: { winnerOf: 'w3' }, b: { winnerOf: 'w4' }, place: 1 })
    expect(match('l9')).toMatchObject({
      section: 'consolation',
      a: { winnerOf: 'l5' },
      b: { winnerOf: 'l6' },
      place: 1
    })
    expect(b.rounds.map((r) => [r.section, r.index, r.weeks, r.kind])).toEqual([
      ['main', 1, [15], 'h2h'],
      ['main', 2, [16], 'h2h'],
      ['main', 3, [17], 'h2h'],
      ['consolation', 1, [15], 'h2h'],
      ['consolation', 2, [16], 'h2h'],
      ['consolation', 3, [17], 'h2h']
    ])
    // 14 entrants in seed order; 7 and 12 (seeds 7 and 8) are in no bracket.
    expect(b.entrants.map((e) => e.rosterId)).toEqual(
      po.seedOrder.filter((id) => id !== 7 && id !== 12)
    )
    expect(b.entrants[6]).toEqual({ rosterId: 15, seed: 9 })
  })

  it('every slot points at an entrant or an earlier match of its own section', () => {
    const b = build()
    const byId = new Map(b.matches.map((m) => [m.id, m]))
    const entrants = new Set(b.entrants.map((e) => e.rosterId))
    expect(byId.size).toBe(b.matches.length)
    for (const m of b.matches)
      for (const slot of [m.a, m.b]) {
        if ('rosterId' in slot) expect(entrants.has(slot.rosterId)).toBe(true)
        else {
          const feed = 'winnerOf' in slot ? slot.winnerOf : 'loserOf' in slot ? slot.loserOf : ''
          expect(byId.get(feed)).toMatchObject({ section: m.section })
          expect(byId.get(feed)!.round).toBeLessThan(m.round)
        }
      }
  })

  it('spreads the weeks by playoff round type', () => {
    const settings = { ...po.playoffSettings, playoffStartWeek: 13 }
    expect(weeksOf(build({ settings: { ...settings, playoffRoundType: 1 } }))).toEqual([
      [13],
      [14],
      [15, 16]
    ])
    expect(weeksOf(build({ settings: { ...settings, playoffRoundType: 2 } }))).toEqual([
      [13, 14],
      [15, 16],
      [17, 18]
    ])
  })

  it('takes results from w and l, and keeps the feeds once Sleeper fills the teams in', () => {
    const b = build({ winners: played({ 1: { w: 5, l: 3 }, 3: { t2: 5 }, 5: { t1: 3 } }) })
    expect(b.decided).toEqual([{ matchId: 'w1', winner: 5, loser: 3 }])
    expect(b.matches).toEqual(build().matches)
  })

  it('trusts the team Sleeper placed over the feed (re-seeded or overridden)', () => {
    const b = build({ winners: played({ 1: { w: 5, l: 3 }, 3: { t2: 3 } }) })
    expect(b.matches.find((m) => m.id === 'w3')?.b).toEqual({ rosterId: 3 })
  })

  it('reads the documented { w } form in t1 and leaves out a match with an unknown side', () => {
    const inline = played({ 6: { t1: { w: 3 }, t1_from: null } })
    expect(build({ winners: inline }).matches).toEqual(build().matches)
    const unknown = build({ winners: played({ 7: { t1_from: null } }) })
    expect(unknown.matches.some((m) => m.id === 'w7')).toBe(false)
  })

  it('marks a re-seeding league', () => {
    const settings = { ...po.playoffSettings, playoffSeedType: 1 }
    expect(build({ settings }).format.reseed).toBe(true)
  })

  it('hides seeds that do not fit the shape', () => {
    const known = (order: number[]): boolean | undefined =>
      build({ standings: po.standings(order) }).seedsKnown
    const rest = po.seedOrder.slice(6)
    // a bye team that is not a top seed
    expect(known([4, 2, 14, 5, 3, 13, ...rest])).toBe(false)
    // a team outside the field above one inside it
    expect(known([4, 14, 2, 5, 3, 7, 13, ...rest.slice(1)])).toBe(false)
    // round 1 not paired best against worst
    expect(known([4, 14, 2, 13, 3, 5, ...rest])).toBe(false)
    // the byes swapped still fit
    expect(known([14, 4, 2, 5, 3, 13, ...rest])).toBe(true)
    const none = build({ standings: [] })
    expect(none.seedsKnown).toBe(false)
    expect(new Set(none.entrants.map((e) => e.seed)).size).toBe(14)
  })

  it('works without a losers bracket and refuses a league without playoffs', () => {
    expect(build({ losers: [] }).rounds).toHaveLength(3)
    expect(() => build({ settings: {} })).toThrow(/playoff start week/)
  })
})
