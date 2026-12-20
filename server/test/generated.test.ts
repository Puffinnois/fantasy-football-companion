import { describe, expect, it } from 'vitest'
import { bracketFromSleeper } from '../../src/main/playoffs/fromSleeper'
import { generateBracket } from '../../src/main/playoffs/generate'
import {
  DEFAULT_BRACKET_FORMAT,
  type Bracket,
  type GenerateOptions
} from '../../src/shared/playoffs'
import { ApiError } from '../src/errors'
import { bracketPayload as check, entryPicks } from '../src/validate'
import { bracketPayload, COMMISSIONER, harness, LEAGUE, SEASON } from './harness'

/** Brackets made by the app's own generator: whatever it makes must be publishable. */

const ids = (count: number, from = 1): number[] => Array.from({ length: count }, (_, i) => from + i)

const generate = (teams: number, over: Partial<GenerateOptions> = {}): Bracket =>
  generateBracket({
    id: 'b1',
    leagueId: LEAGUE,
    season: SEASON,
    name: 'Generated',
    rosterIds: ids(teams),
    startWeek: 11,
    weeksPerRound: Array(Math.ceil(Math.log2(teams))).fill(1),
    thirdPlace: false,
    consolation: 'none',
    format: DEFAULT_BRACKET_FORMAT,
    ...over
  })

const payloadOf = (bracket: Bracket) =>
  bracketPayload(
    {
      locks: bracket.rounds
        .filter((r) => r.section === 'main')
        .map((r) => ({ round: r.index, at: `2026-12-${10 + r.index}T18:00:00.000Z` }))
    },
    bracket
  )

const problem = (value: unknown): string | null => {
  try {
    check(value, 'payload')
    return null
  } catch (error) {
    if (error instanceof ApiError) return error.message
    throw error
  }
}

/** 16 teams, a points round 16 → 4, the twelve others in the consolation. */
const cutTo4 = (): Bracket =>
  generate(16, {
    startWeek: 14,
    weeksPerRound: [1, 1, 1],
    pointsRounds: { 1: 4 },
    consolation: 'firstRoundLosers'
  })
/** 8 → 4: the four others fit the consolation head to head, so its slots name ranks 5 to 8. */
const eightTo4 = (): Bracket =>
  generate(8, {
    weeksPerRound: [1, 1, 1],
    pointsRounds: { 1: 4 },
    consolation: 'firstRoundLosers'
  })
const lowestRank = (b: Bracket): number =>
  Math.max(
    ...b.matches
      .filter((m) => m.section === 'consolation')
      .flatMap((m) => [m.a, m.b])
      .map((s) => ('qualifier' in s ? s.qualifier.rank : 0))
  )

describe('brackets from the app', () => {
  it('publish with a consolation fed by a points round', async () => {
    const h = harness()
    const token = await h.signIn(COMMISSIONER)
    expect(lowestRank(eightTo4())).toBe(8)
    for (const bracket of [eightTo4(), { ...cutTo4(), revision: 2 }]) {
      const answer = await h.publish(token, payloadOf(bracket))
      expect([answer.status, answer.code]).toEqual([200, undefined])
      expect((await h.state(token)).payload.bracket).toEqual(bracket)
    }
  })

  it('may name every team of a points round, and none beyond', () => {
    const long = generate(16, {
      weeksPerRound: [1, 1, 1, 1, 1],
      pointsRounds: { 1: 9 },
      consolation: 'firstRoundLosers'
    })
    expect(lowestRank(long)).toBe(16)
    expect(problem(payloadOf(long))).toBeNull()

    const withRank = (rank: number, section: 'main' | 'consolation', b = eightTo4()): unknown => {
      const match = b.matches.find((m) => m.section === section && 'qualifier' in m.a)!
      match.a = { qualifier: { section: 'main', round: 1, rank } }
      return payloadOf(b)
    }
    expect(problem(withRank(8, 'consolation'))).toBeNull()
    expect(problem(withRank(9, 'consolation'))).toMatch('first 8 places')
    // The main section goes on with the teams that got through.
    expect(problem(withRank(4, 'main'))).toBeNull()
    expect(problem(withRank(5, 'main'))).toMatch('first 4 places')
  })

  it('count the field of a later points round, and leave out teams that never entered', () => {
    const at = (b: Bracket, round: number, rank: number): unknown => {
      const weeks = [17]
      b.rounds.push({ section: 'consolation', index: 9, weeks, kind: 'h2h' })
      const slot = (n: number) => ({ qualifier: { section: 'main' as const, round, rank: n } })
      b.matches.push({ id: 'X', section: 'consolation', round: 9, a: slot(1), b: slot(rank) })
      return payloadOf(b)
    }
    // 12 teams with four byes: eight are left after round 1.
    const later = () => generate(12, { weeksPerRound: [1, 1, 1], pointsRounds: { 2: 2 } })
    expect(problem(at(later(), 2, 8))).toBeNull()
    expect(problem(at(later(), 2, 9))).toMatch('first 8 places')
    // Ten teams play, two more were left out.
    const left = () =>
      generate(10, {
        weeksPerRound: [1, 1, 1],
        pointsRounds: { 1: 4 },
        consolation: 'leftOut',
        leftOut: ids(2, 11)
      })
    expect(problem(at(left(), 1, 10))).toBeNull()
    expect(problem(at(left(), 1, 11))).toMatch('first 10 places')
  })

  it('pass for every field and option the generator takes', () => {
    let made = 0
    for (let teams = 2; teams <= 16; teams++) {
      for (const cut of [undefined, { 1: 2 }, { 1: 4 }, { 1: 6 }, { 2: 2 }, { 2: 4 }]) {
        for (const rounds of [1, 2, 3, 4, 5]) {
          for (const consolation of ['none', 'firstRoundLosers', 'leftOut'] as const) {
            for (const [thirdPlace, reseed] of [
              [false, false],
              [true, false],
              [true, true]
            ]) {
              for (const length of [1, 2]) {
                let bracket: Bracket
                try {
                  bracket = generate(teams, {
                    startWeek: 9,
                    weeksPerRound: Array(rounds).fill(length),
                    pointsRounds: cut as Record<number, number> | undefined,
                    thirdPlace,
                    consolation,
                    leftOut: ids(Math.max(2, 18 - teams), teams + 1),
                    format: { ...DEFAULT_BRACKET_FORMAT, reseed }
                  })
                } catch {
                  continue // a format the generator itself refuses
                }
                made++
                const payload = payloadOf(bracket)
                expect([teams, cut, rounds, consolation, problem(payload)]).toEqual([
                  teams,
                  cut,
                  rounds,
                  consolation,
                  null
                ])
                expect(check(payload, 'payload').bracket).toEqual(bracket)
              }
            }
          }
        }
      }
    }
    expect(made).toBeGreaterThan(300)
  })

  it('pass when they come from Sleeper, two-week rounds and losers bracket included', () => {
    const bracket = bracketFromSleeper({
      leagueId: LEAGUE,
      season: SEASON,
      settings: { playoffStartWeek: 13, playoffRoundType: 2, playoffSeedType: 1 },
      winners: [
        { r: 1, m: 1, t1: 4, t2: 5, w: 4, l: 5 },
        { r: 1, m: 2, t1: 3, t2: 6, w: null, l: null },
        { r: 2, m: 3, t1: 1, t2: 4, t2_from: { w: 1 }, w: null, l: null },
        { r: 2, m: 4, t1: 2, t2: null, t2_from: { w: 2 }, w: null, l: null },
        { r: 3, m: 5, t1: null, t2: null, t1_from: { w: 3 }, t2_from: { w: 4 }, p: 1 },
        { r: 3, m: 6, t1: null, t2: null, t1_from: { l: 3 }, t2_from: { l: 4 }, p: 3 }
      ] as never,
      losers: [
        { r: 1, m: 1, t1: 7, t2: 8, w: null, l: null },
        { r: 2, m: 2, t1: null, t2: 9, t1_from: { w: 1 }, w: null, l: null, p: 1 }
      ] as never,
      standings: ids(9).map((n) => ({ rosterId: n, seed: n })) as never
    })
    expect(bracket.matches).toHaveLength(8)
    expect(problem(payloadOf(bracket))).toBeNull()
  })

  it('take the longest names, notes and points the app can save', () => {
    const bracket = generate(4)
    bracket.name = 'x'.repeat(200)
    bracket.overrides = [
      { matchId: 'main-r1-m1', winner: 1, note: `late\tswap ${'x'.repeat(900)}` }
    ]
    const payload = payloadOf(bracket)
    payload.challenge!.roundPoints = [50_000, 100_000]
    expect(problem(payload)).toBeNull()
  })

  it('allow any team in a round that re-seeding pairs afresh', () => {
    // Nine teams: round 2 has matches whose slots both name a seed, such as 4 v 5.
    const pick = (reseed: boolean) => {
      const bracket = generate(9, { format: { ...DEFAULT_BRACKET_FORMAT, reseed } })
      const match = bracket.matches.find((m) => m.round === 2 && 'seed' in m.a && 'seed' in m.b)!
      const body = {
        bracketRevision: 1,
        picks: { [match.id]: 9 },
        roundPicks: {},
        tiebreakGuess: null
      }
      return entryPicks(body, bracket).picks
    }
    expect(Object.values(pick(true))).toEqual([9])
    expect(() => pick(false)).toThrow(ApiError)
  })
})
