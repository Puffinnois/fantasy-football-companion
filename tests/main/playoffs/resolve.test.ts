import { describe, expect, it } from 'vitest'
import { generateBracket } from '@main/playoffs/generate'
import { resolveBracket } from '@main/playoffs/resolve'
import {
  DEFAULT_BRACKET_FORMAT,
  type Bracket,
  type BracketFormat,
  type GenerateOptions,
  type ResolveContext,
  type ResolvedBracket,
  type ResolvedMatch,
  type TeamWeekScore
} from '@shared/playoffs'

const START = 15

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
  over: Partial<TeamWeekScore> = {}
): TeamWeekScore => ({
  rosterId,
  week,
  points,
  benchPoints: 0,
  projected: null,
  lineupUsed: 'starters',
  ...over
})

/** Points by roster id for one week. */
const week = (n: number, points: Record<number, number>): TeamWeekScore[] =>
  Object.entries(points).map(([id, p]) => row(Number(id), n, p))

/** Every team scores 200 minus its seed, every week: the better seed always wins. */
const chalk = (teams: number): TeamWeekScore[] =>
  [15, 16, 17, 18].flatMap((w) =>
    Array.from({ length: teams }, (_, i) => row(i + 1, w, 200 - (i + 1)))
  )

const ctx = (nflWeek: number, over: Partial<ResolveContext> = {}): ResolveContext => ({
  nflWeek,
  seasonComplete: false,
  seasonPoints: {},
  ...over
})

const match = (r: ResolvedBracket, id: string): ResolvedMatch => r.matches.find((m) => m.id === id)!
const teams = (m: ResolvedMatch): (number | null)[] => [m.a.rosterId, m.b.rosterId]

describe('states', () => {
  const b = generate(4)
  const scores = [
    ...week(15, { 1: 50, 2: 60, 3: 70, 4: 40 }),
    row(1, 16, 0, { projected: 110 }),
    row(3, 16, 0, { projected: 105.5 })
  ]

  it('shows a scheduled round with projections and no scores', () => {
    const projected = [1, 4].map((id) => row(id, 15, 0, { projected: 100 + id }))
    const m = match(resolveBracket(b, projected, ctx(14)), 'main-r1-m1')
    expect(m).toMatchObject({ state: 'scheduled', winner: null, decidedBy: null })
    expect(m.a).toEqual({ rosterId: 1, seed: 1, score: null, projected: 101 })
  })

  it('shows a live round without a winner', () => {
    const r = resolveBracket(b, scores, ctx(15))
    expect(match(r, 'main-r1-m1')).toMatchObject({
      state: 'live',
      a: { score: 50 },
      b: { score: 40 },
      winner: null,
      loser: null
    })
    expect(teams(match(r, 'main-r2-m1'))).toEqual([null, null])
  })

  it('decides a final round and feeds the next one', () => {
    const r = resolveBracket(b, scores, ctx(16))
    expect(match(r, 'main-r1-m1')).toMatchObject({
      state: 'final',
      winner: 1,
      loser: 4,
      decidedBy: 'score'
    })
    expect(match(r, 'main-r2-m1')).toMatchObject({
      state: 'live',
      place: 1,
      a: { rosterId: 1, projected: 110 },
      b: { rosterId: 3, projected: 105.5 }
    })
    expect(r.places).toEqual([])
  })

  it('closes the last round when the season is complete', () => {
    const full = [...scores.slice(0, 4), ...week(16, { 1: 90, 3: 91 })]
    const r = resolveBracket(b, full, ctx(16, { seasonComplete: true }))
    expect(r.places).toEqual([
      { section: 'main', place: 1, rosterId: 3 },
      { section: 'main', place: 2, rosterId: 1 }
    ])
    expect(match(r, 'main-r2-m1').a.projected).toBeNull()
  })

  it('names no winner when a score is missing', () => {
    const r = resolveBracket(b, week(15, { 1: 50, 2: 60, 3: 70 }), ctx(16))
    expect(match(r, 'main-r1-m1')).toMatchObject({ state: 'final', winner: null })
    expect(match(r, 'main-r1-m1').b.score).toBeNull()
  })
})

describe('two-week rounds', () => {
  const b = generate(2, { weeksPerRound: [2] })
  const scores = [
    ...week(15, { 1: 100.1, 2: 90 }),
    row(1, 16, 0, { projected: 80 }),
    row(2, 16, 0, { projected: 95 })
  ]

  it('stays live in between and projects from the points already scored', () => {
    const m = resolveBracket(b, scores, ctx(16)).matches[0]
    expect(m).toMatchObject({ state: 'live', winner: null })
    expect(m.a).toMatchObject({ score: 100.1, projected: 180.1 })
    expect(m.b).toMatchObject({ score: 90, projected: 185 })
  })

  it('adds both weeks', () => {
    const full = [...scores.slice(0, 2), ...week(16, { 1: 80.2, 2: 95 })]
    const m = resolveBracket(b, full, ctx(17)).matches[0]
    expect(m).toMatchObject({ a: { score: 180.3 }, b: { score: 185 }, winner: 2 })
  })

  it('adds the seed bonus once per round, to the higher seed', () => {
    const withBonus = generate(2, { weeksPerRound: [2] }, { seedBonus: 5 })
    const full = [...scores.slice(0, 2), ...week(16, { 1: 80.2, 2: 95 })]
    const m = resolveBracket(withBonus, full, ctx(17)).matches[0]
    expect(m).toMatchObject({ a: { score: 185.3 }, b: { score: 185 }, winner: 1 })
  })
})

describe('tiebreakers', () => {
  const play = (
    tiebreakers: BracketFormat['tiebreakers'],
    bench: [number, number],
    seasonPoints: Record<number, number> = {}
  ): ResolvedMatch =>
    resolveBracket(
      generate(2, {}, { tiebreakers }),
      [row(1, 15, 100, { benchPoints: bench[0] }), row(2, 15, 100, { benchPoints: bench[1] })],
      ctx(16, { seasonPoints })
    ).matches[0]

  it('bench: more points left out wins', () => {
    expect(play(['bench', 'higherSeed'], [10, 12])).toMatchObject({
      winner: 2,
      loser: 1,
      decidedBy: 'tiebreak',
      tiebreaker: 'bench'
    })
  })

  it('seasonPoints: more regular-season points wins', () => {
    expect(play(['seasonPoints'], [0, 0], { 1: 1400, 2: 1500 })).toMatchObject({
      winner: 2,
      tiebreaker: 'seasonPoints'
    })
  })

  it('higherSeed: the better seed wins, before any later tiebreaker', () => {
    expect(play(['higherSeed', 'bench'], [0, 50])).toMatchObject({
      winner: 1,
      tiebreaker: 'higherSeed'
    })
  })

  it('goes down the list, then to the higher seed', () => {
    expect(play(['bench', 'seasonPoints'], [5, 5], { 1: 1, 2: 2 }).tiebreaker).toBe('seasonPoints')
    expect(play(['bench', 'seasonPoints'], [5, 5])).toMatchObject({
      winner: 1,
      tiebreaker: 'higherSeed'
    })
    expect(play([], [0, 9])).toMatchObject({ winner: 1, tiebreaker: 'higherSeed' })
  })
})

describe('overrides', () => {
  it('replace the computed winner and feed the next round', () => {
    const b = generate(4)
    b.overrides = [{ matchId: 'main-r1-m1', winner: 4, note: 'Forfeit' }]
    const r = resolveBracket(b, chalk(4), ctx(17))
    expect(match(r, 'main-r1-m1')).toMatchObject({
      winner: 4,
      loser: 1,
      decidedBy: 'override',
      overrideNote: 'Forfeit'
    })
    expect(teams(match(r, 'main-r2-m1'))).toEqual([4, 2])
  })

  it('are ignored when the team is not in the match', () => {
    const b = generate(4)
    b.overrides = [{ matchId: 'main-r1-m1', winner: 3, note: '' }]
    expect(match(resolveBracket(b, chalk(4), ctx(17)), 'main-r1-m1')).toMatchObject({
      winner: 1,
      decidedBy: 'score'
    })
  })
})

describe('Sleeper brackets', () => {
  const b: Bracket = { ...generate(4, { thirdPlace: true }), source: 'sleeper' }

  it("take Sleeper's winners, never the scores or overrides", () => {
    const r = resolveBracket(
      {
        ...b,
        decided: [{ matchId: 'main-r1-m1', winner: 4, loser: 1 }],
        overrides: [{ matchId: 'main-r1-m2', winner: 3, note: '' }]
      },
      chalk(4),
      ctx(16)
    )
    expect(match(r, 'main-r1-m1')).toMatchObject({ winner: 4, loser: 1, decidedBy: 'sleeper' })
    expect(match(r, 'main-r1-m1').a.score).toBe(199)
    expect(match(r, 'main-r1-m2')).toMatchObject({ state: 'final', winner: null, decidedBy: null })
    expect(teams(match(r, 'main-r2-m1'))).toEqual([4, null])
    expect(teams(match(r, 'main-r2-third'))).toEqual([1, null])
  })

  it('hide seeds that do not fit', () => {
    const r = resolveBracket({ ...b, seedsKnown: false }, [], ctx(14))
    expect(match(r, 'main-r1-m1').a).toMatchObject({ rosterId: 1, seed: null })
  })
})

describe('byes and places', () => {
  it('lists the top two seeds of six, once', () => {
    const b = generate(6, { thirdPlace: true })
    const byes = [1, 2].map((rosterId) => ({ section: 'main', round: 1, rosterId }))
    expect(resolveBracket(b, [], ctx(14)).byes).toEqual(byes)
    const r = resolveBracket(b, chalk(6), ctx(18))
    expect(r.byes).toEqual(byes)
    expect(r.places.map((p) => p.rosterId)).toEqual([1, 2, 3, 4])
  })

  it('has none for 16 teams', () => {
    expect(resolveBracket(generate(16), chalk(16), ctx(18)).byes).toEqual([])
  })

  it('numbers places within each section, main first', () => {
    const place = (section: string, n: number, rosterId: number): object => ({
      section,
      place: n,
      rosterId
    })
    const losers = generate(8, { thirdPlace: true, consolation: 'firstRoundLosers' })
    const a = resolveBracket(losers, chalk(8), ctx(18))
    expect(a.places).toEqual([
      ...[1, 2, 3, 4].map((n) => place('main', n, n)),
      place('consolation', 1, 5),
      place('consolation', 2, 6)
    ])

    const leftOut = generate(4, { consolation: 'leftOut', leftOut: [5, 6, 7] })
    const c = resolveBracket(leftOut, chalk(7), ctx(17))
    expect(c.byes).toEqual([{ section: 'consolation', round: 1, rosterId: 5 }])
    expect(c.places).toEqual([
      place('main', 1, 1),
      place('main', 2, 2),
      place('consolation', 1, 5),
      place('consolation', 2, 6)
    ])
  })
})

describe('points rounds', () => {
  const b = generate(16, {
    weeksPerRound: [1, 1, 1],
    pointsRounds: { 1: 4 },
    consolation: 'firstRoundLosers'
  })
  // Seeds 16, 15, 14, 13 score the most.
  const upset = week(15, Object.fromEntries(Array.from({ length: 16 }, (_, i) => [i + 1, 90 + i])))

  it('lists the field in seed order before it starts', () => {
    const r = resolveBracket(b, [], ctx(14))
    expect(r.pointsRounds[0]).toMatchObject({ state: 'scheduled', advance: 4 })
    expect(r.pointsRounds[0].rows.map((x) => x.rosterId)).toEqual(b.entrants.map((e) => e.rosterId))
    expect(teams(match(r, 'main-r2-m1'))).toEqual([null, null])
    // The consolation's field is known in size only.
    expect(r.pointsRounds[1].rows).toHaveLength(12)
    expect(r.pointsRounds[1].rows[0]).toMatchObject({ rosterId: null, advanced: null })
  })

  it('ranks by score while live, with no cut yet', () => {
    const r = resolveBracket(b, upset, ctx(15))
    expect(r.pointsRounds[0].rows[0]).toMatchObject({ rosterId: 16, score: 105, advanced: null })
  })

  it('sends the top four to the semi-finals, best against worst (spec §4.2)', () => {
    const r = resolveBracket(b, upset, ctx(16))
    expect(r.pointsRounds[0].rows.map((x) => x.advanced)).toEqual(
      Array.from({ length: 16 }, (_, i) => i < 4)
    )
    expect(teams(match(r, 'main-r2-m1'))).toEqual([16, 13])
    expect(teams(match(r, 'main-r2-m2'))).toEqual([15, 14])
    expect(r.byes).toEqual([])
    expect(
      r.pointsRounds[1].rows.map((x) => x.rosterId).sort((x, y) => Number(x) - Number(y))
    ).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12])
  })

  it('plays through to a champion and a consolation winner', () => {
    const r = resolveBracket(b, [...upset, ...chalk(16).filter((s) => s.week > 15)], ctx(18))
    expect(r.places).toEqual([
      { section: 'main', place: 1, rosterId: 13 },
      { section: 'main', place: 2, rosterId: 14 },
      { section: 'consolation', place: 1, rosterId: 1 },
      { section: 'consolation', place: 2, rosterId: 2 }
    ])
  })

  it('settles the cut by the tiebreakers', () => {
    const small = generate(4, { weeksPerRound: [1, 1], pointsRounds: { 1: 2 } })
    const r = resolveBracket(
      small,
      [row(1, 15, 80), row(2, 15, 90), row(3, 15, 80, { benchPoints: 5 }), row(4, 15, 80)],
      ctx(16)
    )
    expect(r.pointsRounds[0].rows.map((x) => x.rosterId)).toEqual([2, 3, 1, 4])
    expect(teams(match(r, 'main-r2-m1'))).toEqual([2, 3])
  })

  it('makes no cut while a score is missing', () => {
    const r = resolveBracket(b, upset.slice(1), ctx(16))
    expect(r.pointsRounds[0].rows.every((x) => x.advanced === null)).toBe(true)
    expect(teams(match(r, 'main-r2-m1'))).toEqual([null, null])
  })

  it('gives byes to the best qualifiers', () => {
    const six = generate(12, { startWeek: 14, weeksPerRound: [1, 1, 1, 1], pointsRounds: { 1: 6 } })
    const points = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [i + 1, 90 + i]))
    const r = resolveBracket(six, week(14, points), ctx(15))
    expect(r.byes).toEqual([
      { section: 'main', round: 2, rosterId: 11 },
      { section: 'main', round: 2, rosterId: 12 }
    ])
  })
})

describe('byes into a points round', () => {
  const options = { weeksPerRound: [1, 1, 1], pointsRounds: { 2: 2 } }
  const byesOf = (r: ResolvedBracket, section: string, round: number): number[] =>
    r.byes.filter((x) => x.section === section && x.round === round).map((x) => x.rosterId)
  const rowsOf = (r: ResolvedBracket, i = 0): (number | null)[] =>
    r.pointsRounds[i].rows.map((x) => x.rosterId)

  it('has the bye teams join the first-round winners', () => {
    const r = resolveBracket(generate(12, options), chalk(12), ctx(18))
    expect(byesOf(r, 'main', 1)).toEqual([1, 2, 3, 4])
    expect(r.byes).toHaveLength(4)
    expect(rowsOf(r)).toEqual([1, 2, 3, 4, 5, 6, 7, 8])
    expect(r.pointsRounds[0].rows.filter((x) => x.advanced)).toHaveLength(2)
    expect(teams(match(r, 'main-r3-m1'))).toEqual([1, 2])
    expect(r.places.map((p) => p.rosterId)).toEqual([1, 2])
  })

  it('knows the size of the points round before the winners', () => {
    const r = resolveBracket(generate(12, options), [], ctx(15))
    expect(byesOf(r, 'main', 1)).toEqual([1, 2, 3, 4])
    expect(rowsOf(r)).toEqual(new Array(8).fill(null))
  })

  it('gives new byes when head-to-head play follows', () => {
    // 12 teams → 8 → top 6 by points → two byes → 4 → 2 (weeks 14 to 18).
    const b = generate(12, {
      startWeek: 14,
      weeksPerRound: [1, 1, 1, 1, 1],
      pointsRounds: { 2: 6 }
    })
    const first = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [i + 1, 100 - i]))
    const cut = { 1: 10, 2: 20, 3: 30, 4: 40, 5: 50, 6: 60, 7: 70, 8: 80 }
    const r = resolveBracket(b, [...week(14, first), ...week(15, cut)], ctx(16))
    expect(rowsOf(r)).toEqual([8, 7, 6, 5, 4, 3, 2, 1])
    expect(byesOf(r, 'main', 1)).toEqual([1, 2, 3, 4])
    expect(byesOf(r, 'main', 3)).toEqual([7, 8])
    expect(teams(match(r, 'main-r3-m1'))).toEqual([5, 4])
    expect(teams(match(r, 'main-r3-m2'))).toEqual([6, 3])
  })

  it('re-seeds after the points round', () => {
    const b = generate(
      12,
      { startWeek: 14, weeksPerRound: [1, 1, 1, 1], pointsRounds: { 2: 4 } },
      { reseed: true }
    )
    const first = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [i + 1, 100 - i]))
    const cut = { 1: 10, 2: 20, 3: 30, 4: 80, 5: 70, 6: 60, 7: 5, 8: 50 }
    const r = resolveBracket(b, [...week(14, first), ...week(15, cut)], ctx(16))
    expect(teams(match(r, 'main-r3-m1'))).toEqual([4, 8])
    expect(teams(match(r, 'main-r3-m2'))).toEqual([5, 6])
  })

  it('keeps a left-out consolation apart, whether it opens on matches or on points', () => {
    const matches = generate(12, {
      ...options,
      consolation: 'leftOut',
      leftOut: [13, 14, 15]
    })
    const a = resolveBracket(matches, chalk(15), ctx(18))
    expect(rowsOf(a)).toEqual([1, 2, 3, 4, 5, 6, 7, 8])
    expect(byesOf(a, 'main', 1)).toEqual([1, 2, 3, 4])
    expect(byesOf(a, 'consolation', 1)).toEqual([13])

    const leftOut = Array.from({ length: 10 }, (_, i) => i + 7)
    const points = generate(6, { ...options, consolation: 'leftOut', leftOut })
    const c = resolveBracket(points, chalk(16), ctx(18))
    expect(byesOf(c, 'main', 1)).toEqual([1, 2])
    expect(rowsOf(c)).toEqual([1, 2, 3, 4])
    expect(rowsOf(c, 1)).toEqual(leftOut)
  })

  it('feeds a consolation that opens on points with the round-1 losers only', () => {
    // Six losers and two weeks left: 6 → 2 by points, then a final.
    const b = generate(14, { ...options, consolation: 'firstRoundLosers' })
    const r = resolveBracket(b, chalk(14), ctx(18))
    expect(byesOf(r, 'main', 1)).toEqual([1, 2])
    expect(rowsOf(r, 1)).toEqual([9, 10, 11, 12, 13, 14])
  })
})

describe('re-seeding', () => {
  // Seed 6 beats 3 and seed 4 beats 5: a fixed bracket would send 4 to seed 1.
  const first = week(15, { 1: 0, 2: 0, 3: 80, 4: 100, 5: 90, 6: 120 })

  it('pairs the best seed left with the worst', () => {
    const fixed = resolveBracket(generate(6), first, ctx(16))
    expect(teams(match(fixed, 'main-r2-m1'))).toEqual([1, 4])
    const r = resolveBracket(generate(6, {}, { reseed: true }), first, ctx(16))
    expect(teams(match(r, 'main-r2-m1'))).toEqual([1, 6])
    expect(teams(match(r, 'main-r2-m2'))).toEqual([2, 4])
    expect(r.byes.map((x) => x.rosterId)).toEqual([1, 2])
  })

  it('leaves later rounds undecided until the round is final', () => {
    const b = generate(6, {}, { reseed: true })
    b.overrides = [
      { matchId: 'main-r1-m1', winner: 4, note: '' },
      { matchId: 'main-r1-m2', winner: 6, note: '' }
    ]
    expect(teams(match(resolveBracket(b, first, ctx(15)), 'main-r2-m1'))).toEqual([null, null])
    expect(teams(match(resolveBracket(b, first, ctx(16)), 'main-r2-m1'))).toEqual([1, 6])
  })

  it('plays to the end with a third-place match', () => {
    const b = generate(6, { thirdPlace: true }, { reseed: true })
    const later = chalk(6).filter((s) => s.week > 15)
    const r = resolveBracket(b, [...first, ...later], ctx(18))
    expect(r.places.map((p) => p.rosterId)).toEqual([1, 2, 4, 6])
  })

  it('pairs the survivors of a points round by seed, not by score', () => {
    const options = { weeksPerRound: [1, 1, 1], pointsRounds: { 1: 4 } }
    const scores = week(15, { 1: 91, 2: 92, 3: 93, 4: 94, 5: 1, 6: 2 })
    const r = resolveBracket(generate(6, options, { reseed: true }), scores, ctx(16))
    expect(teams(match(r, 'main-r2-m1'))).toEqual([1, 4])
    expect(teams(match(r, 'main-r2-m2'))).toEqual([2, 3])
  })
})
