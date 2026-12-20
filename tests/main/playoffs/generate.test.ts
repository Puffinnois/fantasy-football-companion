import { describe, expect, it } from 'vitest'
import {
  generateBracket,
  mainField,
  replaceTeam,
  setRoundWeeks,
  swapSeeds,
  week18Warning
} from '@main/playoffs/generate'
import {
  DEFAULT_BRACKET_FORMAT,
  type Bracket,
  type BracketSection,
  type GenerateOptions,
  type Slot
} from '@shared/playoffs'

/** Roster ids 101, 102… in seed order. */
const ids = (count: number, from = 1): number[] =>
  Array.from({ length: count }, (_, i) => 100 + from + i)

const generate = (teams: number, over: Partial<GenerateOptions> = {}): Bracket =>
  generateBracket({
    id: 'b',
    leagueId: 'l',
    season: 2026,
    name: 'Test',
    rosterIds: ids(teams),
    startWeek: 14,
    weeksPerRound: new Array<number>(Math.ceil(Math.log2(teams))).fill(1),
    thirdPlace: false,
    consolation: 'none',
    format: DEFAULT_BRACKET_FORMAT,
    ...over
  })

const label = (s: Slot): string => {
  if ('seed' in s) return String(s.seed)
  if ('rosterId' in s) return `#${s.rosterId}`
  if ('winnerOf' in s) return `W ${s.winnerOf}`
  if ('loserOf' in s) return `L ${s.loserOf}`
  return `Q${s.qualifier.rank}`
}

const pairs = (b: Bracket, round: number, section: BracketSection = 'main'): string[] =>
  b.matches
    .filter((m) => m.section === section && m.round === round)
    .map((m) => `${label(m.a)} v ${label(m.b)}`)

describe('generateBracket', () => {
  it.each(Array.from({ length: 15 }, (_, i) => i + 2))(
    'makes a whole bracket for %i teams',
    (n) => {
      const b = generate(n)
      const rounds = Math.ceil(Math.log2(n))
      expect(b.rounds.map((r) => r.weeks)).toEqual(
        Array.from({ length: rounds }, (_, i) => [14 + i])
      )
      expect(b.matches).toHaveLength(n - 1)
      const seeds = b.matches.flatMap((m) =>
        [m.a, m.b].flatMap((s) => ('seed' in s ? [s.seed] : []))
      )
      expect(seeds.sort((x, y) => x - y)).toEqual(Array.from({ length: n }, (_, i) => i + 1))
      // The teams missing from round 1 are the top seeds.
      const byes = 2 ** rounds - n
      expect(pairs(b, 1)).toHaveLength((n - byes) / 2)
      const first = b.matches.filter((m) => m.round === 1).flatMap((m) => [m.a, m.b])
      expect(first.every((s) => 'seed' in s && s.seed > byes)).toBe(true)
      expect(b.matches.filter((m) => m.place === 1)).toHaveLength(1)
    }
  )

  it('gives six teams two byes', () => {
    const b = generate(6)
    expect(pairs(b, 1)).toEqual(['4 v 5', '3 v 6'])
    expect(pairs(b, 2)).toEqual(['1 v W main-r1-m1', '2 v W main-r1-m2'])
    expect(pairs(b, 3)).toEqual(['W main-r2-m1 v W main-r2-m2'])
  })

  it('keeps the top two seeds apart until the final', () => {
    expect(pairs(generate(8), 1)).toEqual(['1 v 8', '4 v 5', '2 v 7', '3 v 6'])
    expect(pairs(generate(16), 1)).toHaveLength(8)
  })

  it('opens 16 teams with a points round 16 → 4 (spec §4.2)', () => {
    const b = generate(16, { startWeek: 15, weeksPerRound: [1, 1, 1], pointsRounds: { 1: 4 } })
    expect(b.rounds).toEqual([
      { section: 'main', index: 1, weeks: [15], kind: 'points', advance: 4 },
      { section: 'main', index: 2, weeks: [16], kind: 'h2h' },
      { section: 'main', index: 3, weeks: [17], kind: 'h2h' }
    ])
    expect(pairs(b, 2)).toEqual(['Q1 v Q4', 'Q2 v Q3'])
    expect(b.matches.find((m) => m.round === 3)?.place).toBe(1)
  })

  it('plays a points round between head-to-head rounds', () => {
    const b = generate(16, { weeksPerRound: [1, 1, 1, 1], pointsRounds: { 2: 3 } })
    expect(b.rounds.map((r) => r.kind)).toEqual(['h2h', 'points', 'h2h', 'h2h'])
    expect(pairs(b, 3)).toEqual(['Q2 v Q3'])
    expect(pairs(b, 4)).toEqual(['Q1 v W main-r3-m1'])
  })

  it('gives rounds one or two weeks', () => {
    const b = generate(4, { startWeek: 15, weeksPerRound: [1, 2] })
    expect(b.rounds.map((r) => r.weeks)).toEqual([[15], [16, 17]])
  })

  it('adds a third-place match beside the final', () => {
    const b = generate(6, { thirdPlace: true })
    expect(b.matches.at(-1)).toEqual({
      id: 'main-r3-third',
      section: 'main',
      round: 3,
      a: { loserOf: 'main-r2-m1' },
      b: { loserOf: 'main-r2-m2' },
      place: 3
    })
  })

  describe('consolation', () => {
    it('pairs the first-round losers from the second round on', () => {
      const b = generate(8, { consolation: 'firstRoundLosers', thirdPlace: true })
      expect(b.rounds.filter((r) => r.section === 'consolation').map((r) => r.weeks)).toEqual([
        [15],
        [16]
      ])
      // Expected losers are 5, 6, 7, 8: best against worst.
      expect(pairs(b, 1, 'consolation')).toEqual([
        'L main-r1-m2 v L main-r1-m1',
        'L main-r1-m4 v L main-r1-m3'
      ])
      expect(b.matches.at(-1)?.place).toBe(1)
    })

    it('opens with a points round when the weeks left are too few', () => {
      const b = generate(16, {
        weeksPerRound: [1, 1, 1],
        pointsRounds: { 1: 4 },
        consolation: 'firstRoundLosers'
      })
      expect(b.rounds.slice(3)).toEqual([
        { section: 'consolation', index: 1, weeks: [15], kind: 'points', advance: 2 },
        { section: 'consolation', index: 2, weeks: [16], kind: 'h2h' }
      ])
      expect(pairs(b, 2, 'consolation')).toEqual(['Q1 v Q2'])
      expect(b.matches.at(-1)?.place).toBe(1)
      expect(mainField(b)).toEqual(ids(16))
    })

    it('feeds the eliminated teams of a points round by rank', () => {
      const b = generate(8, {
        weeksPerRound: [1, 1, 1],
        pointsRounds: { 1: 4 },
        consolation: 'firstRoundLosers'
      })
      expect(pairs(b, 1, 'consolation')).toEqual(['Q5 v Q8', 'Q6 v Q7'])
    })

    it('seeds the teams left out after the field', () => {
      const b = generate(6, { consolation: 'leftOut', leftOut: ids(4, 7) })
      expect(b.entrants).toHaveLength(10)
      expect(pairs(b, 1, 'consolation')).toEqual(['7 v 10', '8 v 9'])
      expect(b.rounds.filter((r) => r.section === 'consolation')).toHaveLength(2)
      expect(b.matches.at(-1)?.place).toBe(1)
      expect(mainField(b)).toEqual(ids(6))
    })

    it('tells the field from the teams left out when the field opens on points', () => {
      const b = generate(8, {
        weeksPerRound: [1, 1, 1],
        pointsRounds: { 1: 4 },
        consolation: 'leftOut',
        leftOut: ids(3, 9)
      })
      expect(mainField(b)).toEqual(ids(8))
    })
  })

  describe('mainField with byes into a points round', () => {
    const options = { weeksPerRound: [1, 1, 1], pointsRounds: { 2: 2 } }

    it('keeps the teams with a bye', () => {
      expect(mainField(generate(12, options))).toEqual(ids(12))
    })

    it('leaves out the teams of the consolation, with or without slots there', () => {
      const few = generate(12, { ...options, consolation: 'leftOut', leftOut: ids(4, 13) })
      expect(pairs(few, 1, 'consolation')).toHaveLength(2)
      expect(mainField(few)).toEqual(ids(12))
      // Ten teams need four rounds, so their consolation opens on points and names nobody.
      const many = generate(6, { ...options, consolation: 'leftOut', leftOut: ids(10, 7) })
      expect(many.rounds.find((r) => r.section === 'consolation')?.kind).toBe('points')
      expect(mainField(many)).toEqual(ids(6))
    })

    it('follows swapped seeds', () => {
      const b = generate(6, { ...options, consolation: 'leftOut', leftOut: ids(2, 7) })
      expect(mainField(swapSeeds(b, 1, 8))).toEqual([108, 102, 103, 104, 105, 106])
    })
  })

  it.each<[string, number, Partial<GenerateOptions>, RegExp]>([
    ['a single team', 1, {}, /at least two teams/],
    ['a team twice', 2, { rosterIds: [1, 1] }, /twice/],
    ['a format past week 18', 16, { startWeek: 16 }, /ends in week 19, past week 18/],
    ['too few rounds of weeks', 8, { weeksPerRound: [1, 1] }, /has 3 rounds.*given for 2/],
    ['a three-week round', 2, { weeksPerRound: [3] }, /one or two weeks/],
    ['a start week of 0', 2, { startWeek: 0 }, /start week/],
    ['a points round that cuts nobody', 8, { pointsRounds: { 1: 8 } }, /between 2 and 7, not 8/],
    ['a points round with one survivor', 8, { pointsRounds: { 1: 1 } }, /not 1/],
    ['a points round beyond the final', 4, { pointsRounds: { 3: 2 } }, /no round 3/],
    ['third place without semi-finals', 3, { thirdPlace: true }, /semi-finals/],
    ['a consolation of one team', 3, { consolation: 'firstRoundLosers' }, /at least two teams/],
    [
      'the semi-final losers playing twice',
      4,
      { thirdPlace: true, consolation: 'firstRoundLosers' },
      /already play for third/
    ],
    [
      'two points openings with teams left out',
      6,
      { weeksPerRound: [1, 1], pointsRounds: { 1: 2 }, consolation: 'leftOut', leftOut: ids(6, 7) },
      /need 3 rounds, but there are only 2/
    ]
  ])('refuses %s', (_, teams, over, message) => {
    expect(() => generate(teams, over)).toThrow(message)
  })

  it('warns about week 18 only', () => {
    expect(week18Warning(generate(4, { startWeek: 16 }))).toBeNull()
    expect(week18Warning(generate(4, { startWeek: 17 }))).toMatch(/week 18/)
  })
})

describe('editing', () => {
  it('swaps two seeds', () => {
    const b = generate(4)
    const edited = swapSeeds(b, 1, 3)
    expect(edited.entrants.map((e) => e.rosterId)).toEqual([103, 102, 101, 104])
    expect(edited.revision).toBe(2)
    expect(b).toEqual(generate(4))
    expect(() => swapSeeds(b, 1, 9)).toThrow(/no seed 9/)
  })

  it('swaps and replaces teams placed by roster id (a copy of the Sleeper bracket)', () => {
    const b = generate(2)
    b.matches[0] = { ...b.matches[0], a: { rosterId: 101 }, b: { rosterId: 102 } }
    expect(pairs(swapSeeds(b, 1, 2), 1)).toEqual(['#102 v #101'])
    expect(pairs(replaceTeam(b, 102, 200), 1)).toEqual(['#101 v #200'])
  })

  it('replaces a team and drops the results given to it', () => {
    const b = generate(4)
    b.overrides = [{ matchId: 'main-r1-m1', winner: 104, note: '' }]
    const edited = replaceTeam(b, 104, 110)
    expect(edited.entrants[3]).toEqual({ rosterId: 110, seed: 4 })
    expect(edited.overrides).toEqual([])
    expect(edited.revision).toBe(2)
    expect(() => replaceTeam(b, 104, 101)).toThrow(/already in/)
    expect(() => replaceTeam(b, 999, 110)).toThrow(/not in/)
  })

  it('changes the weeks of a round', () => {
    const b = generate(4, { startWeek: 15 })
    const edited = setRoundWeeks(b, 'main', 2, [16, 17])
    expect(edited.rounds[1].weeks).toEqual([16, 17])
    expect(edited.revision).toBe(2)
    expect(b.rounds[1].weeks).toEqual([16])
  })

  it('refuses weeks that overlap, skip, or run past the season', () => {
    const b = generate(4, { startWeek: 15 })
    expect(() => setRoundWeeks(b, 'main', 1, [15, 16])).toThrow(/Round 2 cannot start in week 16/)
    expect(() => setRoundWeeks(b, 'main', 2, [16, 18])).toThrow(/in a row/)
    expect(() => setRoundWeeks(b, 'main', 2, [])).toThrow(/in a row/)
    expect(() => setRoundWeeks(b, 'main', 2, [18, 19])).toThrow(/past week 18/)
    expect(() => setRoundWeeks(b, 'main', 3, [18])).toThrow(/no round 3/)
  })

  it('keeps the consolation after the main round that feeds it', () => {
    const h2h = generate(8, { consolation: 'firstRoundLosers' })
    expect(() => setRoundWeeks(h2h, 'consolation', 1, [14])).toThrow(/cannot start/)
    const points = generate(16, {
      weeksPerRound: [1, 1, 1],
      pointsRounds: { 1: 4 },
      consolation: 'firstRoundLosers'
    })
    expect(() => setRoundWeeks(points, 'consolation', 1, [14])).toThrow(/cannot start/)
  })

  it('never edits the Sleeper bracket', () => {
    const b: Bracket = { ...generate(4), source: 'sleeper' }
    expect(() => swapSeeds(b, 1, 2)).toThrow(/Sleeper/)
    expect(() => replaceTeam(b, 101, 110)).toThrow(/Sleeper/)
    expect(() => setRoundWeeks(b, 'main', 2, [17])).toThrow(/Sleeper/)
  })
})
