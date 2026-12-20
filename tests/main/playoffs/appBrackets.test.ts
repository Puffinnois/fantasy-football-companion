import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Db } from '@main/db/connection'
import { getBracket, replaceSleeperBracket } from '@main/db/repos/brackets'
import { createPlayoffsApp, type PlayoffsApp } from '@main/playoffs/app'
import { bracketFromSleeper, sleeperBracketId } from '@main/playoffs/fromSleeper'
import { swapSeeds } from '@main/playoffs/generate'
import { simulateOdds } from '@main/playoffs/odds'
import { DEFAULT_BRACKET_FORMAT, type Bracket, type BracketFormat } from '@shared/playoffs'
import { SEED_TS } from '../../fixtures/db'
import {
  losersBracket,
  playoffSettings,
  standings as fixtureStandings,
  winnersBracket
} from '../../fixtures/playoffs'
import {
  allIn,
  appOn,
  four,
  LEAGUE,
  ROSTERS,
  SEASON,
  seedPlayoffs,
  setWeek,
  storeWeek,
  total
} from './appFixture'

vi.mock('@main/playoffs/odds', () => ({ simulateOdds: vi.fn(() => []) }))

const SLEEPER = sleeperBracketId(LEAGUE, SEASON)

let db: Db
let app: PlayoffsApp
const clock = { now: '2026-12-16T12:00:00.000Z' }

beforeEach(() => {
  db = seedPlayoffs()
  app = appOn(db, clock)
})

const format = (over: Partial<BracketFormat>): BracketFormat => ({
  ...DEFAULT_BRACKET_FORMAT,
  ...over
})

function publish(): Bracket {
  const bracket = bracketFromSleeper({
    leagueId: LEAGUE,
    season: SEASON,
    settings: playoffSettings,
    winners: winnersBracket,
    losers: losersBracket,
    standings: fixtureStandings()
  })
  return replaceSleeperBracket(db, bracket, SEED_TS)
}

describe('overview and seeds', () => {
  it('is empty without a league', () => {
    const none = createPlayoffsApp({
      db,
      leagueId: () => null,
      lineup: () => {
        throw new Error('not needed')
      }
    })
    expect(none.overview()).toMatchObject({ leagueId: null, brackets: [], defaultBracketId: null })
    expect(() => none.bracket('x')).toThrow('No league imported')
  })

  it('lists teams, standings and the projected Sleeper bracket', () => {
    const o = app.overview()
    expect(o).toMatchObject({
      leagueId: LEAGUE,
      season: SEASON,
      nflWeek: 15,
      seasonComplete: false,
      defaultBracketId: SLEEPER,
      sleeper: { startWeek: 15, teams: 6, published: false }
    })
    expect(o.teams.find((t) => t.isMe)).toMatchObject({ rosterId: 3, name: 'Team 3' })
    expect(o.standings.map((s) => s.rosterId)).toEqual(ROSTERS)
    expect(o.standings[0]).toMatchObject({ wins: 14, losses: 0, pointsFor: 14 * total(1) })
    expect(o.brackets).toEqual([
      expect.objectContaining({ id: SLEEPER, source: 'sleeper', hasChallenge: false })
    ])
  })

  it('counts the median game only when the league plays it', () => {
    const median = appOn(seedPlayoffs({ league_average_match: 1 }), clock)
    expect(median.overview().standings[0]).toMatchObject({ wins: 28 })
  })

  it('leaves the week being played out of the standings', () => {
    setWeek(db, 14)
    expect(app.overview().standings[0].wins).toBe(13)
  })

  it('puts the official bracket first and opens on it', () => {
    publish()
    const a = app.create(four({ name: 'A' })).bracket.id
    const b = app.create(four({ name: 'B' })).bracket.id
    app.setOfficial(b)
    expect(app.overview().brackets.map((x) => x.id)).toEqual([b, SLEEPER, a])
    expect(app.overview()).toMatchObject({ defaultBracketId: b, sleeper: { published: true } })
    app.setOfficial(null)
    expect(app.overview().defaultBracketId).toBe(SLEEPER)
    expect(() => app.setOfficial(SLEEPER)).toThrow('cannot be made official')
  })

  it('seeds under other rules, strength from the lineup model', () => {
    for (const rule of ['record', 'pointsFor', 'allPlay', 'strength', 'manual'] as const)
      expect(app.seeds(rule).map((s) => s.rosterId)).toEqual(ROSTERS)
  })
})

describe('the Sleeper bracket', () => {
  it('is projected from standings and settings until Sleeper publishes it', () => {
    const view = app.bracket(SLEEPER)
    expect(view.projected).toBe(true)
    expect(view.bracket.source).toBe('sleeper')
    expect(view.resolved.byes.map((b) => b.rosterId)).toEqual([1, 2])
    expect(view.resolved.matches.find((m) => m.id === 'main-r1-m1')).toMatchObject({
      state: 'live',
      a: { rosterId: 4, projected: total(4) + 4 },
      b: { rosterId: 5 }
    })
    // Six play, the next eight are in the consolation, two are in neither.
    expect(view.bracket.entrants).toHaveLength(14)
    expect(getBracket(db, SLEEPER)).toBeNull()
  })

  it('is Sleeper’s own once stored', () => {
    publish()
    const view = app.bracket(SLEEPER)
    expect(view.projected).toBe(false)
    expect(view.resolved.matches.find((m) => m.id === 'w1')).toMatchObject({
      a: { rosterId: 3 },
      b: { rosterId: 5 }
    })
    expect(view.changes).toEqual([])
  })

  it('is missing without playoff settings', () => {
    const none = appOn(seedPlayoffs({ playoff_week_start: 0, playoff_teams: 0 }), clock)
    expect(none.overview()).toMatchObject({
      brackets: [],
      defaultBracketId: null,
      sleeper: { startWeek: null, teams: null, published: false }
    })
    expect(() => none.bracket(SLEEPER)).toThrow('does not exist')
  })

  it('cannot be edited, deleted or overridden', () => {
    const bracket = publish()
    expect(() => app.save({ ...bracket, source: 'custom' })).toThrow('cannot be edited')
    expect(() => app.remove(SLEEPER)).toThrow('cannot be deleted')
    expect(() => app.setOverride(SLEEPER, 'w1', 3, '')).toThrow('cannot be given other results')
  })
})

describe('a 16-team custom bracket', () => {
  it('is scored from the stored weeks', () => {
    const id = app.create(allIn({ format: format({ lineup: 'starters' }) })).bracket.id
    // Week 15: team 16 has the week of its life.
    storeWeek(db, 15, { 16: { points: 99 } })
    storeWeek(db, 16)
    setWeek(db, 17)
    app.invalidate()
    const { resolved } = app.bracket(id)
    expect(resolved.pointsRounds[0].rows).toHaveLength(16)
    expect(resolved.pointsRounds[0].rows.slice(0, 5)).toMatchObject([
      { rosterId: 16, score: 99, advanced: true },
      { rosterId: 1, score: total(1), advanced: true },
      { rosterId: 2, advanced: true },
      { rosterId: 3, advanced: true },
      { rosterId: 4, advanced: false }
    ])
    const [semiA, semiB, final] = resolved.matches
    expect(semiA).toMatchObject({ a: { rosterId: 16 }, b: { rosterId: 3 }, winner: 3 })
    expect(semiB).toMatchObject({ a: { rosterId: 1 }, b: { rosterId: 2 }, winner: 1 })
    expect(final).toMatchObject({ state: 'live', winner: null })
  })

  it('shows projections for the weeks to come', () => {
    const { resolved } = app.create(allIn())
    // The lineup model works with the app's rules, where a catch is worth 2.
    expect(resolved.pointsRounds[0].rows[0].projected).toBe(total(1) + 4)
  })

  it('names no winner from a week stored while it was being played', () => {
    const id = app.create(four({ startWeek: 15 })).bracket.id
    storeWeek(db, 15, {}, { final: false })
    setWeek(db, 16)
    app.invalidate()
    expect(app.bracket(id).resolved.matches[0]).toMatchObject({ state: 'live', winner: null })
    storeWeek(db, 15)
    app.invalidate()
    expect(app.bracket(id).resolved.matches[0]).toMatchObject({ state: 'final', winner: 1 })
  })

  it('finishes in the NFL postseason, when Sleeper counts weeks from 1 again', () => {
    const id = app.create(four()).bracket.id
    storeWeek(db, 15)
    storeWeek(db, 16)
    setWeek(db, 1, 'post')
    app.invalidate()
    expect(app.overview().seasonComplete).toBe(true)
    expect(app.bracket(id).resolved.places[0]).toEqual({ section: 'main', place: 1, rosterId: 1 })
  })
})

describe('scoring and lineups', () => {
  /** Team 4's week 15 under a format, after the week. */
  const scoreOf = (
    over: Partial<BracketFormat>,
    week: Parameters<typeof storeWeek>[2] = {},
    options: Parameters<typeof storeWeek>[3] = {}
  ): number | null => {
    const { bracket } = app.create(four({ format: format(over) }))
    storeWeek(db, 15, week, options)
    setWeek(db, 16)
    app.invalidate()
    return app.bracket(bracket.id).resolved.matches[0].b.score
  }
  const qb = total(4) - 10

  it('takes Sleeper’s total for the starters, corrections included', () => {
    expect(scoreOf({ lineup: 'starters' }, { 4: { points: 60.5 } })).toBe(60.5)
  })

  it.each([
    ['ppr', 10],
    ['half', 8],
    ['standard', 6]
  ] as const)('scores the stat lines again under %s', (preset, catches) => {
    expect(scoreOf({ lineup: 'starters', scoring: { kind: 'preset', preset } })).toBe(qb + catches)
  })

  it('scores under the app’s rules', () => {
    expect(scoreOf({ lineup: 'starters', scoring: { kind: 'rules' } })).toBe(qb + 14)
  })

  it('places the best lineup from Sleeper’s player points', () => {
    const week = { 4: { starters: ['q4', 'b4'], points: qb + 5 } }
    expect(scoreOf({ lineup: 'optimal' }, week)).toBe(qb + 10)
  })

  it('scores a week stored without player points again', () => {
    expect(scoreOf({ lineup: 'optimal' }, { 4: { playersPoints: null } })).toBe(qb + 10)
  })

  it('replaces a lineup with a starter who did not play', () => {
    const week = {
      4: { points: qb, playersPoints: { q4: qb, a4: 0, b4: 5 } }
    }
    expect(scoreOf({ lineup: 'startersElseOptimal' }, week, { idle: ['a4'] })).toBe(qb + 5)
  })

  it('keeps a starter who played and scored nothing', () => {
    const week = { 4: { points: qb, playersPoints: { q4: qb, a4: 0, b4: 5 } } }
    expect(scoreOf({ lineup: 'startersElseOptimal' }, week)).toBe(qb)
  })
})

describe('matchDetail', () => {
  it('lists both lineups of a finished week', () => {
    const { bracket } = app.create(four())
    storeWeek(db, 15, { 4: { starters: ['q4', '0'], points: total(4) - 10 } })
    setWeek(db, 16)
    app.invalidate()
    const [week] = app.matchDetail(bracket.id, bracket.matches[0].id).weeks
    expect(week.week).toBe(15)
    expect(week.a?.score).toMatchObject({ lineupUsed: 'starters', points: total(1) })
    expect(week.a?.players.map((p) => [p.playerId, p.slot, p.points, p.counted])).toEqual([
      ['q1', 'QB', 39, true],
      ['a1', 'RB', 10, true],
      ['b1', 'BN', 5, false]
    ])
    // An empty slot: the best lineup counts instead.
    expect(week.b?.score).toMatchObject({ lineupUsed: 'optimal', points: total(4) })
    expect(week.b?.players[1]).toMatchObject({ name: 'Player a4', nflTeam: 'PHI', counted: true })
  })

  it('shows the model’s lineup for a week to come, and nobody for an unknown team', () => {
    const { bracket } = app.create(four({ startWeek: 16 }))
    const [first, , final] = bracket.matches
    const a = app.matchDetail(bracket.id, first.id).weeks[0].a
    expect(a?.players[0]).toMatchObject({ playerId: 'q1', slot: 'QB', points: null, projected: 39 })
    expect(a?.score?.projected).toBe(total(1) + 4)
    expect(app.matchDetail(bracket.id, final.id).weeks).toEqual([{ week: 17, a: null, b: null }])
    expect(() => app.matchDetail(bracket.id, 'nope')).toThrow('not in the bracket')
  })
})

describe('custom brackets', () => {
  it('previews without saving and passes the generator’s refusals on', () => {
    expect(app.preview(four()).resolved.matches).toHaveLength(3)
    expect(app.overview().brackets).toHaveLength(1)
    expect(() => app.preview(four({ weeksPerRound: [1] }))).toThrow('This format has 2 rounds')
    expect(() => app.preview(four({ rosterIds: [1, 99] }))).toThrow()
  })

  it('fills in the teams left out', () => {
    const { bracket } = app.create(
      four({
        rosterIds: [1, 2, 3, 4, 5, 6, 7, 8],
        weeksPerRound: [1, 1, 1],
        consolation: 'leftOut'
      })
    )
    expect(bracket.entrants.map((e) => e.rosterId)).toEqual(ROSTERS)
  })

  it('warns about week 18', () => {
    expect(app.create(four({ startWeek: 17 })).week18Warning).toContain('week 18')
  })

  it('labels the differences from the Sleeper bracket', () => {
    const view = app.create(
      allIn({
        rosterIds: [1, 2, 5, 4, 3, ...ROSTERS.slice(5)],
        format: format({ seedBonus: 3, scoring: { kind: 'preset', preset: 'half' } })
      })
    )
    expect(view.changes).toEqual([
      '16 teams',
      'no byes',
      'round 1: top 4 by points',
      'half-PPR',
      'best lineup if unset',
      '+3 to the higher seed',
      'seeds 3 ↔ 5'
    ])
  })

  it('copies the Sleeper bracket into an editable one', () => {
    publish()
    const { bracket, changes } = app.copy(SLEEPER, 'Ours')
    expect(bracket).toMatchObject({ name: 'Ours', source: 'custom', official: false, revision: 1 })
    expect(bracket.id).not.toBe(SLEEPER)
    expect(changes).toEqual([])
    expect(bracket.matches[0].a).toHaveProperty('seed')
    expect(app.save(swapSeeds(bracket, 3, 4)).changes).toEqual(['seeds 3 ↔ 4'])
  })

  it('bumps the revision on a structural edit only, and ignores `official`', () => {
    const { bracket } = app.create(four())
    const renamed = app.save({ ...bracket, name: 'New name', official: true, revision: 9 }).bracket
    expect(renamed).toMatchObject({ name: 'New name', official: false, revision: 1 })
    const other = app.save({ ...renamed, format: format({ seedBonus: 5 }) }).bracket
    expect(other.revision).toBe(1)
    expect(app.save(swapSeeds(other, 1, 2)).bracket.revision).toBe(2)
    const rounds = other.rounds.map((r) => ({ ...r, weeks: [r.weeks[0] + 1] }))
    expect(app.save({ ...other, rounds }).bracket.revision).toBe(3)
  })

  it('refuses brackets that do not fit together', () => {
    const { bracket } = app.create(four())
    const [first, second] = bracket.rounds
    expect(() => app.save({ ...bracket, rounds: [first, { ...second, weeks: [15] }] })).toThrow(
      'not over before it'
    )
    expect(() => app.save({ ...bracket, entrants: bracket.entrants.slice(1) })).toThrow('seed 1')
    expect(() => app.save({ ...bracket, name: ' ' })).toThrow('name')
    expect(() => app.save({ ...bracket, id: 'gone' })).toThrow('does not exist')
  })

  it('overrides a result and takes it back', () => {
    const { bracket } = app.create(four())
    const [first, , final] = bracket.matches
    const view = app.setOverride(bracket.id, first.id, 4, ' forfeit ')
    expect(view.bracket.revision).toBe(1)
    expect(view.resolved.matches[0]).toMatchObject({
      winner: 4,
      decidedBy: 'override',
      overrideNote: 'forfeit'
    })
    expect(() => app.setOverride(bracket.id, first.id, 2, '')).toThrow('does not play')
    expect(() => app.setOverride(bracket.id, final.id, 1, '')).toThrow('not known yet')
    expect(app.setOverride(bracket.id, first.id, null, '').resolved.matches[0].winner).toBeNull()
  })

  it('deletes a bracket', () => {
    const { bracket } = app.create(four())
    app.remove(bracket.id)
    expect(() => app.bracket(bracket.id)).toThrow('does not exist')
  })
})

describe('odds', () => {
  it('passes the scores, the season and each team’s spread on', () => {
    storeWeek(db, 1, { 1: { points: total(1) + 14 } })
    const { bracket } = app.create(four())
    vi.mocked(simulateOdds).mockReturnValueOnce([{ rosterId: 1, advance: [1, 1], title: 1 }])
    expect(app.odds(bracket.id)).toEqual([{ rosterId: 1, advance: [1, 1], title: 1 }])
    const input = vi.mocked(simulateOdds).mock.lastCall![0]
    expect(input.bracket.id).toBe(bracket.id)
    expect(input.ctx).toMatchObject({ nflWeek: 15, seasonComplete: false })
    expect(input.ctx.seasonPoints[2]).toBe(14 * total(2))
    expect(input.scores).toContainEqual(
      expect.objectContaining({ rosterId: 2, week: 16, projected: total(2) + 4 })
    )
    // One of 14 weeks is 14 above the rest: the sample deviation is √14.
    expect(input.spread[1]).toBeCloseTo(Math.sqrt(14), 2)
    expect(input.spread[2]).toBe(0)
  })
})
