import { describe, expect, it } from 'vitest'
import { generateBracket } from '@main/playoffs/generate'
import { simulateOdds, type OddsInput } from '@main/playoffs/odds'
import {
  DEFAULT_BRACKET_FORMAT,
  type Bracket,
  type BracketFormat,
  type GenerateOptions,
  type ResolveContext,
  type TeamOdds,
  type TeamWeekScore
} from '@shared/playoffs'

const START = 15
const WEEKS = [15, 16, 17, 18]

/** Roster id = seed, so expectations read as seeds. */
const generate = (
  teams: number,
  over: Partial<GenerateOptions> = {},
  format: Partial<BracketFormat> = {}
): Bracket =>
  generateBracket({
    id: 'b',
    leagueId: 'l',
    season: 2026,
    name: 'Test',
    rosterIds: Array.from({ length: teams }, (_, i) => i + 1),
    startWeek: START,
    weeksPerRound: new Array<number>(Math.ceil(Math.log2(teams))).fill(1),
    thirdPlace: false,
    consolation: 'none',
    format: { ...DEFAULT_BRACKET_FORMAT, ...format },
    ...over
  })

const row = (
  rosterId: number,
  week: number,
  points: number,
  projected: number | null = null
): TeamWeekScore => ({
  rosterId,
  week,
  points,
  benchPoints: 0,
  projected,
  lineupUsed: 'starters'
})

/** The same projection every playoff week, by roster id. */
const projections = (means: Record<number, number>, weeks = WEEKS): TeamWeekScore[] =>
  weeks.flatMap((w) => Object.entries(means).map(([id, mean]) => row(Number(id), w, 0, mean)))

const level = (teams: number, mean = 110): Record<number, number> =>
  Object.fromEntries(Array.from({ length: teams }, (_, i) => [i + 1, mean]))

const spreads = (teams: number, sd = 20): Record<number, number> => level(teams, sd)

const ctx = (nflWeek: number, over: Partial<ResolveContext> = {}): ResolveContext => ({
  nflWeek,
  seasonComplete: false,
  seasonPoints: {},
  ...over
})

/** Repeatable uniform numbers (mulberry32). */
const seeded = (seed = 1): (() => number) => {
  let state = seed
  return () => {
    state = (state + 0x6d2b79f5) | 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const odds = (
  bracket: Bracket,
  scores: TeamWeekScore[],
  nflWeek = 14,
  over: Partial<OddsInput> = {}
): Record<number, TeamOdds> =>
  Object.fromEntries(
    simulateOdds({
      bracket,
      scores,
      ctx: ctx(nflWeek),
      spread: spreads(16),
      random: seeded(),
      ...over
    }).map((o) => [o.rosterId, o])
  )

const total = (o: Record<number, TeamOdds>, of: (t: TeamOdds) => number): number =>
  Object.values(o).reduce((sum, t) => sum + of(t), 0)

/** Four standard errors of a share of one half over the default runs. */
const NEAR = 0.032
const expectNear = (actual: number, expected: number): void => {
  expect(Math.abs(actual - expected)).toBeLessThan(NEAR)
}

describe('known answers', () => {
  it('gives two equal teams an even chance', () => {
    const o = odds(generate(2), projections(level(2)))
    expectNear(o[1].title, 0.5)
    expect(o[1].title + o[2].title).toBeCloseTo(1, 10)
    expect(o[1].advance).toEqual([o[1].title])
  })

  it('matches the normal model for unequal teams', () => {
    // A gap of 20 against a spread of 20·√2: Φ(0.707) = 0.760.
    expectNear(odds(generate(2), projections({ 1: 120, 2: 100 }))[1].title, 0.76)
    // A wider spread on one side: Φ(20 / √(20² + 40²)) = Φ(0.447) = 0.673.
    const wide = odds(generate(2), projections({ 1: 120, 2: 100 }), 14, {
      spread: { 1: 20, 2: 40 }
    })
    expectNear(wide[1].title, 0.673)
  })

  it('makes a much stronger team all but certain', () => {
    const o = odds(generate(4), projections({ 1: 100, 2: 100, 3: 100, 4: 250 }))
    expect(o[4].title).toBeGreaterThan(0.99)
  })

  it('shares each round out exactly, with a third-place match and a consolation', () => {
    const b = generate(8, { thirdPlace: true, consolation: 'firstRoundLosers' })
    const o = odds(b, projections(level(8)))
    expect(Object.keys(o)).toHaveLength(8)
    expect(total(o, (t) => t.advance[0])).toBeCloseTo(4, 10)
    expect(total(o, (t) => t.advance[1])).toBeCloseTo(2, 10)
    expect(total(o, (t) => t.advance[2])).toBeCloseTo(1, 10)
    expect(total(o, (t) => t.title)).toBeCloseTo(1, 10)
    for (const t of Object.values(o)) {
      expectNear(t.title, 1 / 8)
      expect(t.advance[2]).toBe(t.title)
    }
  })

  it('leaves out teams that are only in the consolation', () => {
    const b = generate(4, { consolation: 'leftOut', leftOut: [5, 6] })
    expect(Object.keys(odds(b, projections(level(6))))).toEqual(['1', '2', '3', '4'])
  })
})

describe('the real rules', () => {
  it('sends a bye through round 1', () => {
    const o = odds(generate(6), projections(level(6)))
    expect([o[1].advance[0], o[2].advance[0]]).toEqual([1, 1])
    expectNear(o[3].advance[0], 0.5)
    expectNear(o[1].title, 0.25)
    expectNear(o[3].title, 0.125)
  })

  it('adds the seed bonus', () => {
    const o = odds(generate(2, {}, { seedBonus: 20 }), projections(level(2)))
    expectNear(o[1].title, 0.76)
  })

  it('re-seeds', () => {
    // Teams 1, 4, 6 and 7 always win round 1.
    const means = { 1: 400, 2: 100, 3: 100, 4: 400, 5: 100, 6: 400, 7: 400, 8: 100 }
    const scores = [
      ...projections(means, [15]),
      // Round 2: by lines 1–4 and 7–6; re-seeded 1–7 and 4–6.
      ...projections({ 1: 400, 4: 250, 6: 100, 7: 100 }, [16, 17])
    ]
    expect(odds(generate(8), scores)[4].advance[1]).toBeLessThan(0.01)
    expect(odds(generate(8, {}, { reseed: true }), scores)[4].advance[1]).toBeGreaterThan(0.99)
  })

  it('cuts a points round to its top scorers', () => {
    const b = generate(8, { pointsRounds: { 1: 4 } })
    const even = odds(b, projections(level(8)))
    expect(total(even, (t) => t.advance[0])).toBeCloseTo(4, 10)
    for (const t of Object.values(even)) expectNear(t.advance[0], 0.5)
    expect(total(even, (t) => t.title)).toBeCloseTo(1, 10)

    const strong = odds(b, projections({ ...level(8, 100), 8: 300 }))
    expect(strong[8].advance[0]).toBeGreaterThan(0.99)
  })

  it('counts the week already played of a two-week round', () => {
    const b = generate(2, { weeksPerRound: [2] })
    const scores = [row(1, 15, 130), row(2, 15, 110), row(1, 16, 0, 110), row(2, 16, 0, 110)]
    // 20 ahead with one week to play, and only that week's spread left.
    expectNear(odds(b, scores, 16)[1].title, 0.76)
    // Before it starts both weeks are drawn: level.
    expectNear(odds(b, projections(level(2)))[1].title, 0.5)
  })
})

describe('results already decided', () => {
  const played = [row(1, 15, 90), row(2, 15, 120), row(3, 15, 80), row(4, 15, 100)]

  it('keeps finished rounds and gives teams that are out nothing', () => {
    const o = odds(generate(4), [...played, ...projections(level(4), [16])], 16)
    expect(o[1]).toEqual({ rosterId: 1, advance: [0, 0], title: 0 })
    expect(o[3]).toEqual({ rosterId: 3, advance: [0, 0], title: 0 })
    expect([o[2].advance[0], o[4].advance[0]]).toEqual([1, 1])
    expectNear(o[2].title, 0.5)
  })

  it('gives a champion certainty', () => {
    const o = odds(generate(4), [...played, row(2, 16, 100), row(4, 16, 101)], 17)
    expect(o[4]).toEqual({ rosterId: 4, advance: [1, 1], title: 1 })
    expect(o[2]).toEqual({ rosterId: 2, advance: [1, 0], title: 0 })
  })

  it('honours an override, before and after the round', () => {
    const b: Bracket = {
      ...generate(4),
      overrides: [{ matchId: 'main-r1-m1', winner: 1, note: 'ruling' }]
    }
    const before = odds(b, projections({ 1: 50, 2: 100, 3: 100, 4: 250 }))
    expect([before[1].advance[0], before[4].advance[0]]).toEqual([1, 0])
    const after = odds(b, [...played, ...projections(level(4), [16])], 16)
    expect([after[1].advance[0], after[4].advance[0]]).toEqual([1, 0])
  })

  it('draws a past week whose score is missing', () => {
    const o = odds(generate(2), [row(1, 15, 100)], 16)
    expect(total(o, (t) => t.title)).toBeCloseTo(1, 10)
    expect(o[2].title).toBeGreaterThan(0)
  })
})

describe('a Sleeper bracket', () => {
  /** Six teams: 1 and 2 have byes; 3–6 and 4–5 open; a fifth-place match for the round-1 losers. */
  const sleeper = (over: Partial<Bracket> = {}): Bracket => ({
    ...generate(6),
    source: 'sleeper',
    matches: [
      { id: 'w1', section: 'main', round: 1, a: { rosterId: 4 }, b: { rosterId: 5 } },
      { id: 'w2', section: 'main', round: 1, a: { rosterId: 3 }, b: { rosterId: 6 } },
      { id: 'w3', section: 'main', round: 2, a: { rosterId: 1 }, b: { winnerOf: 'w1' } },
      { id: 'w4', section: 'main', round: 2, a: { rosterId: 2 }, b: { winnerOf: 'w2' } },
      { id: 'w5', section: 'main', round: 2, a: { loserOf: 'w1' }, b: { loserOf: 'w2' }, place: 5 },
      {
        id: 'w6',
        section: 'main',
        round: 3,
        a: { winnerOf: 'w3' },
        b: { winnerOf: 'w4' },
        place: 1
      },
      { id: 'w7', section: 'main', round: 3, a: { loserOf: 'w3' }, b: { loserOf: 'w4' }, place: 3 }
    ],
    decided: [],
    ...over
  })

  it('plays undecided matches out by score', () => {
    const o = odds(sleeper(), projections(level(6)))
    expect(o[1].advance[0]).toBe(1)
    expectNear(o[1].title, 0.25)
    expectNear(o[6].title, 0.125)
    expect(total(o, (t) => t.advance[1])).toBeCloseTo(2, 10)
    expect(total(o, (t) => t.title)).toBeCloseTo(1, 10)
  })

  it("keeps Sleeper's results, even against the scores and with re-seeding on", () => {
    const base = sleeper()
    const b: Bracket = {
      ...base,
      format: { ...base.format, reseed: true },
      decided: [
        { matchId: 'w1', winner: 5, loser: 4 },
        { matchId: 'w2', winner: 6, loser: 3 },
        { matchId: 'w3', winner: 5, loser: 1 }
      ]
    }
    const first = [3, 4, 5, 6].map((id) => row(id, 15, 200 - 10 * id))
    const o = odds(b, [...first, ...projections(level(6), [16, 17])], 16)
    expect(o[4]).toEqual({ rosterId: 4, advance: [0, 0, 0], title: 0 })
    expect(o[1].advance).toEqual([1, 0, 0])
    expect(o[5].advance.slice(0, 2)).toEqual([1, 1])
    expectNear(o[5].title, 0.5)
    expectNear(o[6].title, 0.25)
  })

  it('gives its decided champion certainty', () => {
    const decided = [
      { matchId: 'w1', winner: 4, loser: 5 },
      { matchId: 'w2', winner: 3, loser: 6 },
      { matchId: 'w3', winner: 1, loser: 4 },
      { matchId: 'w4', winner: 2, loser: 3 },
      { matchId: 'w6', winner: 2, loser: 1 }
    ]
    expect(odds(sleeper({ decided }), [], 18)[2]).toEqual({
      rosterId: 2,
      advance: [1, 1, 1],
      title: 1
    })
  })
})

describe('missing numbers', () => {
  it("uses a team's season average when it has no projection", () => {
    const season = [row(1, 13, 110), row(1, 14, 130)]
    // 120 on average against a projected 100.
    expectNear(odds(generate(2), [...season, row(2, 15, 0, 100)], 15)[1].title, 0.76)
  })

  it('uses the league average of the projections when it has no scores either', () => {
    const o = odds(generate(4), projections({ 1: 120, 2: 100, 3: 80 }))
    // Team 4 counts as 100 against team 1's 120.
    expectNear(o[1].advance[0], 0.76)
  })

  it('still answers with no scores at all', () => {
    expectNear(odds(generate(2), [], 14, { spread: {} })[1].title, 0.5)
  })

  it('replaces a missing spread with the league average and lifts a tiny one', () => {
    const scores = projections({ 1: 120, 2: 100 })
    expectNear(odds(generate(2), scores, 14, { spread: { 1: 20 } })[1].title, 0.76)
    expectNear(odds(generate(2), scores, 14, { spread: { 1: 20, 2: NaN } })[1].title, 0.76)
    // Floor 10 on both sides: Φ(10 / (10·√2)) = 0.760, where a spread of 1 would be certain.
    const close = projections({ 1: 110, 2: 100 })
    expectNear(odds(generate(2), close, 14, { spread: { 1: 1, 2: 1 } })[1].title, 0.76)
  })
})

describe('the simulation itself', () => {
  it('repeats with the same random source and leaves its input alone', () => {
    const b = generate(8)
    const scores = projections(level(8))
    const before = structuredClone({ b, scores })
    expect(odds(b, scores)).toEqual(odds(b, scores))
    expect(odds(b, scores, 14, { random: seeded(2) })).not.toEqual(odds(b, scores))
    expect({ b, scores }).toEqual(before)
  })

  it('takes the number of runs', () => {
    const o = odds(generate(4), projections(level(4)), 14, { runs: 10 })
    for (const t of Object.values(o)) expect(t.title * 10).toBeCloseTo(Math.round(t.title * 10), 8)
  })
})
