import { describe, expect, it } from 'vitest'
import {
  acceptPickCode,
  allowedModes,
  challengeMatches,
  defaultChallengeSettings,
  houseEntry,
  isRoundLocked,
  leaderboard,
  validateEntry,
  type PickCodeContext
} from '@main/playoffs/challenge'
import { generateBracket } from '@main/playoffs/generate'
import {
  DEFAULT_BRACKET_FORMAT,
  type Bracket,
  type BracketMatch,
  type ChallengeEntry,
  type ChallengeSettings,
  type PicksPayload,
  type ResolvedBracket,
  type ResolvedMatch,
  type ResolvedSide
} from '@shared/playoffs'

// Roster id = seed × 10 throughout, so a pick of 60 is seed 6.

/** Six teams, two byes: q1 (3 v 6), q2 (4 v 5) → s1 (1 v q2), s2 (2 v q1) → f, and t for third. */
const six = (over: Partial<Bracket> = {}): Bracket => ({
  id: 'b1',
  leagueId: 'L1',
  season: 2026,
  name: 'Six',
  source: 'custom',
  official: true,
  entrants: [1, 2, 3, 4, 5, 6].map((n) => ({ rosterId: n * 10, seed: n })),
  rounds: [1, 2, 3].map((n) => ({ section: 'main', index: n, weeks: [14 + n], kind: 'h2h' })),
  matches: [
    { id: 'q1', section: 'main', round: 1, a: { seed: 3 }, b: { seed: 6 } },
    { id: 'q2', section: 'main', round: 1, a: { seed: 4 }, b: { seed: 5 } },
    { id: 's1', section: 'main', round: 2, a: { seed: 1 }, b: { winnerOf: 'q2' } },
    { id: 's2', section: 'main', round: 2, a: { seed: 2 }, b: { winnerOf: 'q1' } },
    {
      id: 'f',
      section: 'main',
      round: 3,
      a: { winnerOf: 's1' },
      b: { winnerOf: 's2' },
      place: 1
    },
    { id: 't', section: 'main', round: 3, a: { loserOf: 's1' }, b: { loserOf: 's2' }, place: 3 }
  ],
  format: DEFAULT_BRACKET_FORMAT,
  overrides: [],
  revision: 2,
  ...over
})

/** A points round 6 → 4, then semi-finals by rank and a final. Teams 7 and 8 are left out of it. */
const pointsFirst = (): Bracket => ({
  ...six(),
  entrants: [1, 2, 3, 4, 5, 6, 7, 8].map((n) => ({ rosterId: n * 10, seed: n })),
  rounds: [
    { section: 'main', index: 1, weeks: [15], kind: 'points', advance: 4 },
    { section: 'main', index: 2, weeks: [16], kind: 'h2h' },
    { section: 'main', index: 3, weeks: [17], kind: 'h2h' },
    { section: 'consolation', index: 1, weeks: [15], kind: 'h2h' }
  ],
  matches: [
    { id: 's1', section: 'main', round: 2, a: rank(1), b: rank(4) },
    { id: 's2', section: 'main', round: 2, a: rank(2), b: rank(3) },
    {
      id: 'f',
      section: 'main',
      round: 3,
      a: { winnerOf: 's1' },
      b: { winnerOf: 's2' },
      place: 1
    },
    { id: 'c1', section: 'consolation', round: 1, a: { seed: 7 }, b: { rosterId: 80 } }
  ]
})
function rank(n: number): BracketMatch['a'] {
  return { qualifier: { section: 'main', round: 1, rank: n } }
}

const side = (rosterId: number | null, over: Partial<ResolvedSide> = {}): ResolvedSide => ({
  rosterId,
  seed: rosterId === null ? null : rosterId / 10,
  score: null,
  projected: null,
  ...over
})

type Sides = [number | null, number | null]
interface Result {
  winner?: number
  scores?: [number, number]
  projected?: [number | null, number | null]
}
/** A resolved match by hand: final when it has a winner. */
function played(bracket: Bracket, id: string, [a, b]: Sides, r: Result = {}): ResolvedMatch {
  const m = bracket.matches.find((x) => x.id === id)!
  const winner = r.winner ?? null
  return {
    id,
    section: m.section,
    round: m.round,
    weeks: [14 + m.round],
    state: winner === null ? 'scheduled' : 'final',
    a: side(a, { score: r.scores?.[0] ?? null, projected: r.projected?.[0] ?? null }),
    b: side(b, { score: r.scores?.[1] ?? null, projected: r.projected?.[1] ?? null }),
    winner,
    loser: winner === null ? null : winner === a ? b : a,
    decidedBy: winner === null ? null : 'score',
    place: m.place
  }
}
const state = (
  bracket: Bracket,
  matches: ResolvedMatch[],
  pointsRounds: ResolvedBracket['pointsRounds'] = []
): ResolvedBracket => ({
  bracketId: bracket.id,
  revision: bracket.revision,
  matches,
  pointsRounds,
  byes: [],
  places: []
})

const fresh = (b = six()): ResolvedBracket =>
  state(b, [
    played(b, 'q1', [30, 60]),
    played(b, 'q2', [40, 50]),
    played(b, 's1', [10, null]),
    played(b, 's2', [20, null]),
    played(b, 'f', [null, null]),
    played(b, 't', [null, null])
  ])
/** Round 1 over: 60 beat 30 and 40 beat 50. */
const afterOne = (b = six()): ResolvedBracket =>
  state(b, [
    played(b, 'q1', [30, 60], { winner: 60 }),
    played(b, 'q2', [40, 50], { winner: 40 }),
    played(b, 's1', [10, 40]),
    played(b, 's2', [20, 60]),
    played(b, 'f', [null, null]),
    played(b, 't', [null, null])
  ])
/** All over: 60 beat 10 in the final, 120.5 to 100; 40 took third. */
const over = (b = six()): ResolvedBracket =>
  state(b, [
    played(b, 'q1', [30, 60], { winner: 60 }),
    played(b, 'q2', [40, 50], { winner: 40 }),
    played(b, 's1', [10, 40], { winner: 10 }),
    played(b, 's2', [20, 60], { winner: 60 }),
    played(b, 'f', [10, 60], { winner: 60, scores: [100, 120.5] }),
    played(b, 't', [40, 20], { winner: 40 })
  ])

const LOCKS = [
  { round: 1, at: '2026-12-18T01:15:00.000Z' },
  { round: 2, at: '2026-12-25T01:15:00.000Z' },
  { round: 3, at: '2027-01-01T01:15:00.000Z' }
]
const BEFORE = '2026-12-17T12:00:00.000Z'
const IN_ROUND_1 = '2026-12-20T12:00:00.000Z'
const IN_ROUND_2 = '2026-12-27T12:00:00.000Z'

const rules = (o: Partial<ChallengeSettings> = {}): ChallengeSettings => ({
  bracketId: 'b1',
  mode: 'full',
  roundPoints: [1, 2, 4],
  upsetBonus: false,
  tiebreak: true,
  locks: LOCKS,
  ...o
})
const byRound = (o: Partial<ChallengeSettings> = {}): ChallengeSettings =>
  rules({ mode: 'byRound', ...o })

const entry = (picks: Record<string, number>, o: Partial<ChallengeEntry> = {}): ChallengeEntry => ({
  id: 'e1',
  name: 'Ana',
  sleeperUserId: null,
  picks,
  roundPicks: {},
  tiebreakGuess: null,
  lockedRounds: {},
  bracketRevision: 2,
  origin: 'local',
  house: false,
  lateAccepted: false,
  ...o
})
const CHALK = { q1: 30, q2: 40, s1: 10, s2: 20, f: 10 }
const RIGHT = { q1: 60, q2: 40, s1: 10, s2: 60, f: 60 }

describe('challenge settings (spec §6)', () => {
  it('allows a full bracket only when later pairings are known', () => {
    expect(allowedModes(six())).toEqual(['full', 'byRound'])
    expect(allowedModes(six({ format: { ...DEFAULT_BRACKET_FORMAT, reseed: true } }))).toEqual([
      'byRound'
    ])
    expect(allowedModes(pointsFirst())).toEqual(['byRound'])
  })

  it('defaults to 1, 2, 4, 8 and keeps doubling', () => {
    expect(defaultChallengeSettings(six(), LOCKS)).toEqual(rules())
    expect(defaultChallengeSettings(pointsFirst(), LOCKS).mode).toBe('byRound')
    const rounds = [1, 2, 3, 4, 5, 6].map((n) => ({ ...six().rounds[0], index: n }))
    expect(defaultChallengeSettings(six({ rounds }), []).roundPoints).toEqual([1, 2, 4, 8, 16, 32])
  })

  it('leaves placement and consolation games out', () => {
    expect(challengeMatches(six()).map((m) => m.id)).toEqual(['q1', 'q2', 's1', 's2', 'f'])
    expect(challengeMatches(pointsFirst()).map((m) => m.id)).toEqual(['s1', 's2', 'f'])
  })
})

describe('locks', () => {
  it('locks each round at its own kickoff, round by round', () => {
    expect(isRoundLocked(byRound(), 1, BEFORE)).toBe(false)
    expect(isRoundLocked(byRound(), 1, LOCKS[0].at)).toBe(true)
    expect(isRoundLocked(byRound(), 2, IN_ROUND_1)).toBe(false)
    expect(isRoundLocked(byRound(), 2, IN_ROUND_2)).toBe(true)
  })

  it('locks a full bracket whole at round 1', () => {
    expect([1, 2, 3].map((r) => isRoundLocked(rules(), r, BEFORE))).toEqual([false, false, false])
    expect([1, 2, 3].map((r) => isRoundLocked(rules(), r, IN_ROUND_1))).toEqual([true, true, true])
  })

  it('compares instants, not text, and fails closed on an unreadable time', () => {
    expect(isRoundLocked(rules(), 1, '2026-12-17T20:15:00-05:00')).toBe(true)
    expect(isRoundLocked(rules(), 1, '2026-12-17T20:14:00-05:00')).toBe(false)
    expect(isRoundLocked(rules(), 1, 'soon')).toBe(true)
    expect(isRoundLocked(byRound({ locks: [] }), 1, IN_ROUND_1)).toBe(false)
  })
})

describe('validating picks', () => {
  const check = (e: ChallengeEntry, s = rules(), b = six()): unknown => validateEntry(b, s, e)

  it('accepts a whole bracket, a part of one and an empty one', () => {
    expect(check(entry(CHALK))).toEqual([])
    expect(check(entry(RIGHT))).toEqual([])
    expect(check(entry({ q1: 60 }))).toEqual([])
    expect(check(entry({ f: 60 }))).toEqual([]) // nothing earlier contradicts it
    expect(check(entry({}))).toEqual([])
  })

  it('refuses another revision before looking at the picks', () => {
    expect(check(entry({ nope: 1 }, { bracketRevision: 1 }))).toEqual([{ code: 'oldRevision' }])
  })

  it('refuses unknown matches and rounds, placement games included', () => {
    expect(check(entry({ nope: 10, t: 40 }, { roundPicks: { '1': [10] } }))).toEqual([
      { code: 'unknownMatch', matchId: 'nope' },
      { code: 'unknownMatch', matchId: 't' },
      { code: 'unknownRound', round: 1 }
    ])
  })

  it('refuses a team that cannot be in the match', () => {
    expect(check(entry({ q1: 40, s1: 30, f: 99 }))).toEqual([
      { code: 'notInMatch', matchId: 'q1', round: 1 },
      { code: 'notInMatch', matchId: 's1', round: 2 },
      { code: 'notInMatch', matchId: 'f', round: 3 }
    ])
  })

  it('refuses a later pick the earlier ones rule out, in full mode only', () => {
    const e = entry({ q2: 40, s1: 50, f: 60, s2: 20 })
    expect(check(e)).toEqual([
      { code: 'inconsistent', matchId: 's1', round: 2 },
      { code: 'inconsistent', matchId: 'f', round: 3 }
    ])
    expect(check(e, byRound())).toEqual([])
  })

  it('holds round-by-round picks to the real pairings', () => {
    const resolved = afterOne()
    const run = (picks: Record<string, number>): unknown =>
      validateEntry(six(), byRound(), entry(picks), { resolved })
    expect(run({ q1: 30, s1: 40, s2: 60 })).toEqual([])
    expect(run({ s2: 30 })).toEqual([{ code: 'notInMatch', matchId: 's2', round: 2 }])
    expect(run({ f: 10 })).toEqual([{ code: 'notOpen', matchId: 'f', round: 3 }])
  })

  it('lets any main team into a re-seeded later round until it is paired', () => {
    const b = six({ format: { ...DEFAULT_BRACKET_FORMAT, reseed: true } })
    expect(check(entry({ s1: 30 }), byRound(), b)).toEqual([])
    expect(check(entry({ q1: 40 }), byRound(), b)).toHaveLength(1)
  })

  it('checks a points round: how many, no repeats, and only its teams', () => {
    const run = (ids: number[]): unknown =>
      check(entry({}, { roundPicks: { '1': ids } }), byRound(), pointsFirst())
    const wrongCount = { code: 'wrongCount', round: 1 }
    expect(run([10, 20, 30, 60])).toEqual([])
    expect(run([10, 20, 30])).toEqual([wrongCount])
    expect(run([10, 20, 30, 40, 50])).toEqual([wrongCount])
    expect(run([10, 20, 30, 30])).toEqual([wrongCount])
    // 70 is an entrant, but plays in the consolation section
    expect(run([10, 20, 30, 70])).toEqual([{ code: 'notInRound', round: 1 }])
  })

  it('takes a bye team, but no left-out team, in a points round after round 1', () => {
    // Six teams with two byes, then a points round; the ten left out open on points as well.
    const b = generateBracket({
      id: 'b1',
      leagueId: 'L1',
      season: 2026,
      name: 'Byes',
      rosterIds: [1, 2, 3, 4, 5, 6].map((n) => n * 10),
      startWeek: 15,
      weeksPerRound: [1, 1, 1],
      pointsRounds: { 2: 2 },
      thirdPlace: false,
      consolation: 'leftOut',
      leftOut: [7, 8, 9, 10, 11, 12, 13, 14, 15, 16].map((n) => n * 10),
      format: DEFAULT_BRACKET_FORMAT
    })
    const run = (picked: number[]): unknown =>
      check({ ...entry({}), roundPicks: { 2: picked }, bracketRevision: b.revision }, byRound(), b)
    expect(run([10, 40])).toEqual([])
    expect(run([10, 70])).toEqual([{ code: 'notInRound', round: 2 }])
  })

  it('refuses a points round whose teams are not settled', () => {
    const b = pointsFirst()
    const rows = [{ ...side(null), advanced: null }]
    const resolved = state(
      b,
      [],
      [{ section: 'main', round: 1, weeks: [15], state: 'scheduled', advance: 4, rows }]
    )
    const e = entry({}, { roundPicks: { '1': [10, 20, 30, 40] } })
    expect(validateEntry(b, byRound(), e, { resolved })).toEqual([{ code: 'notOpen', round: 1 }])
  })

  it('refuses picks for a locked round, except those already stored', () => {
    const run = (e: ChallengeEntry, previous?: ChallengeEntry, s = byRound()): unknown =>
      validateEntry(six(), s, e, { at: IN_ROUND_1, previous })
    const e = entry({ q1: 30, s1: 10 })
    expect(run(e)).toEqual([{ code: 'locked', matchId: 'q1', round: 1 }])
    expect(run(e, entry({ q1: 30 }))).toEqual([])
    expect(run(e, entry({ q1: 60 }))).toEqual([{ code: 'locked', matchId: 'q1', round: 1 }])
    expect(run(e, undefined, rules())).toHaveLength(2)
  })

  it('locks points rounds, and the tiebreak guess with the final', () => {
    const b = pointsFirst()
    const e = entry({}, { roundPicks: { '1': [10, 20, 30, 40] }, tiebreakGuess: 240 })
    const run = (at: string, previous?: ChallengeEntry, s = byRound()): unknown =>
      validateEntry(b, s, e, { at, previous })
    expect(run(BEFORE)).toEqual([])
    expect(run(IN_ROUND_1)).toEqual([{ code: 'locked', round: 1 }])
    const reordered = entry({}, { roundPicks: { '1': [40, 30, 20, 10] } })
    expect(run(IN_ROUND_1, reordered)).toEqual([])
    expect(run(LOCKS[2].at, reordered)).toEqual([{ code: 'locked', round: 3 }])
    expect(run(LOCKS[2].at, reordered, byRound({ tiebreak: false }))).toEqual([])
  })
})

describe('scoring', () => {
  const row = (
    e: ChallengeEntry,
    resolved: ResolvedBracket,
    s = rules(),
    b = six()
  ): { points: number; correct: number; possible: number } => {
    const [{ points, correct, possible }] = leaderboard(b, resolved, s, [e])
    return { points, correct, possible }
  }

  it('gives each right pick its round points', () => {
    expect(row(entry(RIGHT), over())).toEqual({ points: 10, correct: 5, possible: 10 })
    expect(row(entry(CHALK), over())).toEqual({ points: 3, correct: 2, possible: 3 })
    expect(row(entry({}), over())).toEqual({ points: 0, correct: 0, possible: 0 })
  })

  it('does not score placement games, even when picked', () => {
    expect(row(entry({ t: 40 }), over())).toEqual({ points: 0, correct: 0, possible: 0 })
  })

  it('extends round points that are too short for the bracket', () => {
    expect(row(entry(RIGHT), over(), rules({ roundPoints: [3] })).points).toBe(3 + 3 + 6 + 6 + 12)
  })

  it('adds the seed difference for a right upset only', () => {
    const s = rules({ upsetBonus: true })
    // q1: 6 over 3 (+3), s2: 6 over 2 (+4), f: 6 over 1 (+5); q2 and s1 went to the higher seed
    expect(row(entry(RIGHT), over(), s).points).toBe(10 + 3 + 4 + 5)
    expect(row(entry(CHALK), over(), s).points).toBe(3)
    const unseeded = six({ seedsKnown: false })
    expect(row(entry(RIGHT), over(unseeded), s, unseeded).points).toBe(10)
  })

  it('counts everything picked as possible before the start', () => {
    expect(row(entry(CHALK), fresh()).possible).toBe(10)
    expect(row(entry({ q1: 30, f: 10 }), fresh()).possible).toBe(5)
  })

  it('drops every later pick of a team that is out', () => {
    const e = entry({ q1: 30, q2: 40, s1: 10, s2: 30, f: 30 })
    // q1 lost with 30, and s2 and f went with it; q2 is in, s1 can still come
    expect(row(e, afterOne())).toEqual({ points: 1, correct: 1, possible: 3 })
    expect(row(entry(CHALK), afterOne())).toEqual({ points: 1, correct: 1, possible: 9 })
    expect(row(entry({ s1: 30, f: 30 }), afterOne(), byRound()).possible).toBe(0)
  })

  it('counts the upset bonus still within reach, against the opponents that fit the picks', () => {
    const s = rules({ upsetBonus: true })
    // q1 +3, s2 +4 against seed 2, f against seed 1 +5
    expect(row(entry(RIGHT), fresh(), s).possible).toBe(10 + 3 + 4 + 5)
    // 60 in the final: against seed 1 (+5) the s1 pick of 50 is lost (2 + 4); keeping it gives +1
    const rival = entry({ q1: 60, q2: 50, s1: 50, s2: 60, f: 60 })
    // q1 1+3, q2 1+1, s1 2+4, s2 2+4, f 4+1
    expect(row(rival, fresh(), s).possible).toBe(4 + 2 + 6 + 6 + 5)
    // once 10 is through, the final's opponent is known
    const b = six()
    const r = afterOne(b)
    r.matches[2] = played(b, 's1', [10, 40], { winner: 10 })
    r.matches[4] = played(b, 'f', [10, null])
    expect(row(entry({ f: 60 }), r, s).possible).toBe(4 + 5)
  })

  it('never lets possible fall below the points, nor rise as results come in', () => {
    for (const picks of [CHALK, RIGHT, { q1: 60, s2: 20, f: 20 }])
      for (const s of [rules(), rules({ upsetBonus: true })]) {
        const steps = [fresh(), afterOne(), over()].map((r) => row(entry(picks), r, s))
        expect(steps[1].possible).toBeLessThanOrEqual(steps[0].possible)
        expect(steps[2].possible).toBeLessThanOrEqual(steps[1].possible)
        expect(steps[2].possible).toBe(steps[2].points)
        for (const x of steps) expect(x.possible).toBeGreaterThanOrEqual(x.points)
      }
  })

  it('follows a result set by hand against the score', () => {
    const b = six()
    const r = afterOne(b)
    // the commissioner sent 30 on, although the fed match says 60
    r.matches[3] = played(b, 's2', [20, 30])
    expect(row(entry({ q1: 60, s2: 30 }), r)).toEqual({ points: 1, correct: 1, possible: 3 })
  })

  describe('points rounds', () => {
    const round = (advanced: (id: number) => boolean | null): ResolvedBracket['pointsRounds'] => [
      {
        section: 'main',
        round: 1,
        weeks: [15],
        state: 'final',
        advance: 4,
        rows: [10, 20, 30, 40, 50, 60].map((id) => ({ ...side(id), advanced: advanced(id) }))
      }
    ]
    const e = entry({ s1: 10, s2: 50 }, { roundPicks: { '1': [10, 20, 50, 60] } })
    const b = pointsFirst()
    const nobody: ResolvedMatch[] = ['s1', 's2', 'f'].map((id) => played(b, id, [null, null]))

    it('gives one point per team that went through, whatever the round is worth', () => {
      const r = state(
        b,
        nobody,
        round((id) => id <= 40)
      )
      const s = byRound({ roundPoints: [10, 2, 4] })
      // 10 and 20 went through; 50 is cut, so only s1 can still score
      expect(row(e, r, s, b)).toEqual({ points: 2, correct: 2, possible: 4 })
    })

    it('counts every pick as possible while the round is open', () => {
      const r = state(
        b,
        nobody,
        round(() => null)
      )
      expect(row(e, r, byRound(), b)).toEqual({ points: 0, correct: 0, possible: 8 })
      const twice = entry({}, { roundPicks: { '1': [10, 10, 10, 10] } })
      expect(row(twice, r, byRound(), b).possible).toBe(1)
    })
  })
})

describe('leaderboard', () => {
  const named = (
    name: string,
    picks: Record<string, number>,
    tiebreakGuess: number | null = null,
    house = false
  ): ChallengeEntry => entry(picks, { id: name, name, tiebreakGuess, house })
  const table = (
    entries: ChallengeEntry[],
    resolved = over(),
    s = rules()
  ): [string, number | null, number | null][] =>
    leaderboard(six(), resolved, s, entries).map((r) => [r.name, r.rank, r.tiebreakDiff])

  it('ranks by points; equal rows share a rank and the next is skipped', () => {
    const entries = [named('Dee', {}), named('Cy', CHALK), named('Bo', CHALK), named('Al', RIGHT)]
    expect(table(entries)).toEqual([
      ['Al', 1, null],
      ['Bo', 2, null],
      ['Cy', 2, null],
      ['Dee', 4, null]
    ])
  })

  it('splits ties by the closest guess once the final is over, no guess last', () => {
    // the final was 100 + 120.5
    const entries = [
      named('None', CHALK),
      named('Over', CHALK, 230.5),
      named('Under', CHALK, 210.5),
      named('Near', CHALK, 220.1)
    ]
    expect(table(entries)).toEqual([
      ['Near', 1, 0.4],
      ['Over', 2, 10],
      ['Under', 2, 10],
      ['None', 4, null]
    ])
    expect(table(entries, afterOne()).map(([, rank, diff]) => [rank, diff])).toEqual(
      Array(4).fill([1, null])
    )
    expect(table(entries, over(), rules({ tiebreak: false })).map(([, rank]) => rank)).toEqual([
      1, 1, 1, 1
    ])
  })

  it('never lets the tiebreak beat points', () => {
    expect(table([named('Low', CHALK, 220.5), named('High', RIGHT, 1)])[0][0]).toBe('High')
  })

  it('waits for the final to be over, even when its winner is set', () => {
    const r = over()
    r.matches[4] = { ...r.matches[4], state: 'live' }
    expect(table([named('A', CHALK, 220)], r)).toEqual([['A', 1, null]])
  })

  it('lists the house entry in place, without taking a rank', () => {
    const entries = [named('Al', CHALK), named('House', RIGHT, null, true), named('Bo', CHALK)]
    const rows = leaderboard(six(), over(), rules(), entries)
    expect(rows.map((r) => [r.name, r.rank, r.house])).toEqual([
      ['House', null, true],
      ['Al', 1, false],
      ['Bo', 1, false]
    ])
    // between two tied members it does not split them
    expect(table([named('A', CHALK), named('B', CHALK, null, true), named('C', CHALK)])).toEqual([
      ['A', 1, null],
      ['B', null, null],
      ['C', 1, null]
    ])
  })
})

describe('house entry', () => {
  it('takes the higher projection, the higher seed when unknown or equal', () => {
    const b = six()
    const resolved = fresh(b)
    resolved.matches[0] = played(b, 'q1', [30, 60], { projected: [100, 110] })
    resolved.matches[1] = played(b, 'q2', [40, 50], { projected: [null, 130] })
    const house = houseEntry(b, resolved, byRound())
    expect(house).toMatchObject({ picks: { q1: 60, q2: 40 }, house: true, bracketRevision: 2 })
    resolved.matches[1] = played(b, 'q2', [50, 40], { projected: [99, 99] })
    expect(houseEntry(b, resolved, byRound()).picks.q2).toBe(40)
  })

  it('fills a full bracket along its own picks, with a guess for the final', () => {
    const points: Record<number, number> = { 10: 100, 20: 90, 30: 80, 40: 85, 50: 95, 60: 120 }
    const projection = (id: number, round: number): number => points[id] + round
    const house = houseEntry(six(), fresh(), rules(), { projection })
    expect(house.picks).toEqual({ q1: 60, q2: 50, s1: 10, s2: 60, f: 60 })
    expect(house.tiebreakGuess).toBe(226)
    expect(validateEntry(six(), rules(), house)).toEqual([])
    expect(houseEntry(six(), fresh(), rules()).picks).toEqual(CHALK)
    expect(houseEntry(six(), fresh(), rules({ tiebreak: false }), { projection })).toMatchObject({
      tiebreakGuess: null
    })
  })

  it('takes the best projected teams of a points round, by seed when one is unknown', () => {
    const b = pointsFirst()
    const pick = (projected: (number | null)[]): number[] =>
      houseEntry(
        b,
        state(
          b,
          [],
          [
            {
              section: 'main',
              round: 1,
              weeks: [15],
              state: 'scheduled',
              advance: 4,
              rows: projected.map((p, i) => ({
                ...side((i + 1) * 10, { projected: p }),
                advanced: null
              }))
            }
          ]
        ),
        byRound()
      ).roundPicks['1']
    expect(pick([90, 80, 120, 110, 100, 70])).toEqual([30, 40, 50, 10])
    expect(pick([90, 80, null, 110, 100, 70])).toEqual([10, 20, 30, 40])
  })

  it('keeps its stored picks for locked rounds', () => {
    const previous = entry({ q1: 60, q2: 50 }, { house: true })
    const house = houseEntry(six(), afterOne(), byRound(), { at: IN_ROUND_1, previous })
    expect(house.picks).toEqual({ q1: 60, q2: 50, s1: 10, s2: 20 })
    const full = houseEntry(six(), afterOne(), rules(), {
      at: IN_ROUND_1,
      previous: entry(RIGHT, { tiebreakGuess: 200 })
    })
    expect(full).toMatchObject({ picks: RIGHT, tiebreakGuess: 200 })
  })
})

describe('accepting a pick code', () => {
  const code = (
    picks: Record<string, number>,
    o: Partial<PicksPayload> = {},
    e: Partial<ChallengeEntry> = {}
  ): PicksPayload => ({
    v: 1,
    kind: 'picks',
    leagueId: 'L1',
    season: 2026,
    bracketId: 'b1',
    revision: 2,
    entry: entry(picks, { id: 'code-id', ...e }),
    createdAt: BEFORE,
    ...o
  })
  const ctx = (o: Partial<PickCodeContext> = {}): PickCodeContext => ({
    bracket: six(),
    settings: rules(),
    importedAt: BEFORE,
    ...o
  })

  it('stores a code imported in time', () => {
    const result = acceptPickCode(code(CHALK, {}, { tiebreakGuess: 200 }), ctx())
    expect(result).toEqual({
      ok: true,
      entry: entry(CHALK, { id: 'code-id', origin: 'code', tiebreakGuess: 200 })
    })
  })

  it.each([
    ['otherLeague', { leagueId: 'L2' }],
    ['otherSeason', { season: 2025 }],
    ['otherBracket', { bracketId: 'b2' }],
    ['olderRevision', { revision: 1 }],
    ['newerRevision', { revision: 3 }]
  ])('refuses %s, override or not', (reason, o) => {
    for (const commissionerOverride of [false, true])
      expect(acceptPickCode(code(CHALK, o), ctx({ commissionerOverride }))).toMatchObject({
        ok: false,
        reason
      })
  })

  it('refuses picks that do not fit, override or not', () => {
    const bad = code({ q1: 40 })
    for (const commissionerOverride of [false, true])
      expect(acceptPickCode(bad, ctx({ importedAt: IN_ROUND_1, commissionerOverride }))).toEqual({
        ok: false,
        reason: 'invalid',
        problems: [{ code: 'notInMatch', matchId: 'q1', round: 1 }]
      })
    const mislabelled = code(CHALK, {}, { bracketRevision: 1 })
    expect(acceptPickCode(mislabelled, ctx())).toMatchObject({ reason: 'invalid' })
  })

  it('refuses a late code unless the commissioner overrides, and marks it', () => {
    const late = code(CHALK)
    const importedAt = IN_ROUND_1
    const refused = acceptPickCode(late, ctx({ importedAt }))
    expect(refused).toMatchObject({ ok: false, reason: 'locked' })
    expect(!refused.ok && refused.problems).toHaveLength(5)
    expect(acceptPickCode(late, ctx({ importedAt, commissionerOverride: true }))).toMatchObject({
      ok: true,
      entry: { picks: CHALK, lateAccepted: true }
    })
  })

  it('judges lateness by the import time, whatever the code says', () => {
    const early = code(CHALK, { createdAt: BEFORE })
    expect(acceptPickCode(early, ctx({ importedAt: LOCKS[0].at }))).toMatchObject({
      ok: false,
      reason: 'locked'
    })
    const postdated = code(CHALK, { createdAt: IN_ROUND_2 })
    expect(acceptPickCode(postdated, ctx({ importedAt: BEFORE }))).toMatchObject({
      ok: true,
      entry: { lateAccepted: false }
    })
  })

  it('does not mark a code imported in time under the override', () => {
    expect(acceptPickCode(code(CHALK), ctx({ commissionerOverride: true }))).toMatchObject({
      entry: { lateAccepted: false }
    })
  })

  it('ignores what a code claims about itself', () => {
    const claims = { house: true, lateAccepted: true, origin: 'service' } as const
    expect(acceptPickCode(code(CHALK, {}, claims), ctx())).toMatchObject({
      entry: { house: false, lateAccepted: false, origin: 'code' }
    })
  })

  describe('round by round', () => {
    const open = (o: Partial<PickCodeContext> = {}): PickCodeContext =>
      ctx({ settings: byRound(), importedAt: IN_ROUND_1, resolved: afterOne(), ...o })
    const existing = entry({ q1: 30, q2: 40 })

    it('takes the next round from a member whose first round is stored', () => {
      const whole = code({ q1: 30, q2: 40, s1: 10, s2: 60 })
      const only = code({ s1: 10, s2: 60 })
      for (const c of [whole, only])
        expect(acceptPickCode(c, open({ existing }))).toMatchObject({
          ok: true,
          entry: { id: 'e1', picks: { q1: 30, q2: 40, s1: 10, s2: 60 }, lateAccepted: false }
        })
    })

    it('refuses first-round picks changed or first sent after the lock', () => {
      const changed = code({ q1: 60, q2: 40, s1: 10 })
      expect(acceptPickCode(changed, open({ existing }))).toEqual({
        ok: false,
        reason: 'locked',
        problems: [{ code: 'locked', matchId: 'q1', round: 1 }]
      })
      expect(acceptPickCode(changed, open())).toMatchObject({ reason: 'locked' })
      expect(acceptPickCode(changed, open({ existing, commissionerOverride: true }))).toMatchObject(
        { entry: { picks: { q1: 60, q2: 40, s1: 10 }, lateAccepted: true } }
      )
    })

    it('keeps the late mark on a later code', () => {
      const marked = { ...existing, lateAccepted: true }
      const next = code({ s1: 10 })
      expect(acceptPickCode(next, open({ existing: marked }))).toMatchObject({
        entry: { lateAccepted: true }
      })
    })

    it('replaces picks of an open round, dropped ones included', () => {
      const stored = entry({ q1: 30, s1: 10, s2: 20 })
      const next = code({ s1: 40 })
      const result = acceptPickCode(next, open({ existing: stored }))
      expect(result.ok && result.entry.picks).toEqual({ q1: 30, s1: 40 })
    })

    it('carries nothing over from picks made on another revision', () => {
      const old = entry({ q1: 30 }, { bracketRevision: 1 })
      const next = code({ s1: 10 })
      const result = acceptPickCode(next, open({ existing: old }))
      expect(result.ok && result.entry.picks).toEqual({ s1: 10 })
    })
  })

  it('replaces a full bracket whole when it is accepted late', () => {
    const late = code({ q1: 60, s2: 60 })
    const result = acceptPickCode(
      late,
      ctx({ importedAt: IN_ROUND_1, existing: entry(CHALK), commissionerOverride: true })
    )
    expect(result.ok && result.entry.picks).toEqual({ q1: 60, s2: 60 })
  })
})
