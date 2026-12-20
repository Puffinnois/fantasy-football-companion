import { beforeEach, describe, expect, it } from 'vitest'
import type { Db } from '@main/db/connection'
import { replaceSleeperBracket } from '@main/db/repos/brackets'
import { saveChallengeEntry } from '@main/db/repos/challenges'
import type { PlayoffsApp } from '@main/playoffs/app'
import { bracketFromSleeper, sleeperBracketId } from '@main/playoffs/fromSleeper'
import { swapSeeds } from '@main/playoffs/generate'
import type { Bracket, ChallengeSettings, SharePayload } from '@shared/playoffs'
import { encodeShareCode } from '@shared/playoffsCodes'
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
  entry,
  four,
  KICKOFF,
  LEAGUE,
  SEASON,
  seedPlayoffs,
  setWeek,
  storeWeek,
  total
} from './appFixture'

const BEFORE = '2026-12-16T12:00:00.000Z'
const AFTER = '2026-12-18T12:00:00.000Z'

let db: Db
let app: PlayoffsApp
let clock: { now: string }
let bracket: Bracket
/** The match ids of the four-team bracket: 1 v 4, 2 v 3, the final. */
let ids: string[]

const settings = (over: Partial<ChallengeSettings> = {}): ChallengeSettings => ({
  bracketId: bracket.id,
  mode: 'full',
  roundPoints: [1, 2],
  upsetBonus: false,
  tiebreak: true,
  locks: [],
  ...over
})

beforeEach(() => {
  db = seedPlayoffs()
  clock = { now: BEFORE }
  app = appOn(db, clock)
  bracket = app.create(four()).bracket
  ids = bracket.matches.map((m) => m.id)
})

const picks = (...teams: number[]): Record<string, number> =>
  Object.fromEntries(teams.map((t, i) => [ids[i], t]))

const endWeek15 = (): void => {
  storeWeek(db, 15)
  setWeek(db, 16)
  app.invalidate()
}

describe('challenge settings', () => {
  it('is empty until one is saved', () => {
    expect(app.challenge(bracket.id)).toEqual({
      bracketId: bracket.id,
      settings: null,
      allowedModes: ['full', 'byRound'],
      entries: [],
      staleEntries: [],
      leaderboard: [],
      lockedRounds: []
    })
  })

  it('locks each round at the first kickoff of its week, whatever the screen sends', () => {
    const view = app.challengeSave(
      settings({ mode: 'byRound', locks: [{ round: 1, at: '2030-01-01T00:00:00.000Z' }] })
    )
    expect(view.settings?.locks).toEqual([
      { round: 1, at: KICKOFF[15] },
      { round: 2, at: KICKOFF[16] }
    ])
    expect(view.lockedRounds).toEqual([])
    clock.now = AFTER
    expect(app.challenge(bracket.id).lockedRounds).toEqual([1])
    app.challengeSave(settings())
    expect(app.challenge(bracket.id).lockedRounds).toEqual([1, 2])
  })

  it('gives every round points and refuses a mode the bracket does not allow', () => {
    expect(app.challengeSave(settings({ roundPoints: [3] })).settings?.roundPoints).toEqual([3, 6])
    expect(app.overview().brackets.find((b) => b.id === bracket.id)?.hasChallenge).toBe(true)
    const points = app.create(allIn()).bracket
    expect(() => app.challengeSave(settings({ bracketId: points.id }))).toThrow('round-by-round')
    expect(() => app.challengeSave(settings({ roundPoints: [-1] }))).toThrow('zero or more')
  })

  it('waits for Sleeper to publish its bracket', () => {
    const id = sleeperBracketId(LEAGUE, SEASON)
    expect(() => app.challengeSave(settings({ bracketId: id }))).toThrow('once Sleeper publishes')
  })

  it('is removed with its entries', () => {
    app.challengeSave(settings())
    app.entrySave(bracket.id, entry())
    app.challengeRemove(bracket.id)
    expect(app.challenge(bracket.id).settings).toBeNull()
    expect(app.challengeSave(settings()).entries.map((e) => e.house)).toEqual([true])
  })
})

describe('entries', () => {
  it('saves picks, scores them and ranks the members above the house', () => {
    app.challengeSave(settings())
    const { view, problems } = app.entrySave(bracket.id, entry({ picks: picks(1, 3, 1) }))
    expect(problems).toEqual([])
    expect(view.entries.map((e) => e.name)).toEqual(['Ann', 'House'])
    endWeek15()
    clock.now = AFTER
    const after = app.challenge(bracket.id)
    expect(after.leaderboard).toMatchObject([
      { name: 'House', points: 2, rank: null, house: true },
      { name: 'Ann', points: 1, correct: 1, possible: 3, rank: 1 }
    ])
  })

  it('stores nothing when there is a problem', () => {
    app.challengeSave(settings())
    const wrong = app.entrySave(bracket.id, entry({ picks: picks(2) }))
    expect(wrong.problems).toEqual([
      {
        code: 'notInMatch',
        matchId: ids[0],
        round: 1,
        message: 'Round 1: A picked team cannot play in that match.'
      }
    ])
    expect(wrong.view.entries.map((e) => e.name)).toEqual(['House'])
    expect(app.entrySave(bracket.id, entry({ name: ' ' })).problems[0].code).toBe('noName')
    expect(app.entrySave(bracket.id, entry({ tiebreakGuess: -1 })).problems[0].code).toBe(
      'badGuess'
    )
  })

  it('refuses a change to a locked round and keeps picks that are left out', () => {
    app.challengeSave(settings({ mode: 'byRound' }))
    app.entrySave(bracket.id, entry({ picks: picks(1, 2) }))
    clock.now = AFTER
    const changed = app.entrySave(bracket.id, entry({ picks: picks(4, 2) }))
    expect(changed.problems.map((p) => p.code)).toEqual(['locked'])
    expect(app.entrySave(bracket.id, entry({ name: 'Anna' })).view.entries[0]).toMatchObject({
      name: 'Anna',
      picks: picks(1, 2)
    })
    expect(app.entrySave(bracket.id, entry({ id: 'late', picks: picks(1) })).problems).toHaveLength(
      1
    )
  })

  it('holds a member to a round they locked in, at main’s own time', () => {
    app.challengeSave(settings({ mode: 'byRound' }))
    const locked = entry({ picks: picks(1, 2), lockedRounds: { '1': '2020-01-01T00:00:00.000Z' } })
    const { view } = app.entrySave(bracket.id, locked)
    expect(view.entries[0].lockedRounds).toEqual({ '1': BEFORE })
    expect(app.entrySave(bracket.id, entry({ picks: picks(4, 2) })).problems[0].code).toBe('locked')
  })

  it('does not take main’s fields from the screen', () => {
    app.challengeSave(settings())
    const { view } = app.entrySave(
      bracket.id,
      entry({ id: '', origin: 'code', lateAccepted: true })
    )
    expect(view.entries[0]).toMatchObject({ origin: 'local', lateAccepted: false })
    expect(view.entries[0].id).not.toBe('')
    expect(() => app.entrySave(bracket.id, entry({ house: true }))).toThrow('made by the app')
  })

  it('sets entries of an older revision aside until they are made again', () => {
    app.challengeSave(settings())
    app.entrySave(bracket.id, entry({ picks: picks(1, 2, 1) }))
    app.save(swapSeeds(bracket, 1, 2))
    const view = app.challenge(bracket.id)
    expect(view.staleEntries.map((e) => e.name)).toEqual(['Ann'])
    expect(view.entries.map((e) => e.name)).toEqual(['House'])
    expect(view.leaderboard.map((r) => r.name)).toEqual(['House'])
    expect(app.entrySave(bracket.id, entry()).problems[0].code).toBe('oldRevision')
    const again = app.entrySave(bracket.id, entry({ picks: picks(2, 1, 2), bracketRevision: 2 }))
    expect(again.problems).toEqual([])
    expect(again.view.staleEntries).toEqual([])
  })

  it('removes a member but not the house', () => {
    app.challengeSave(settings())
    app.entrySave(bracket.id, entry())
    expect(app.entryRemove(bracket.id, 'e1').entries.map((e) => e.house)).toEqual([true])
    expect(() => app.entryRemove(bracket.id, `house:${bracket.id}`)).toThrow('cannot be removed')
  })

  it('keeps the house picks of a locked round', () => {
    app.challengeSave(settings({ mode: 'byRound' }))
    const house = app.challenge(bracket.id).entries[0]
    expect(house.picks).toEqual(picks(1, 2))
    // As if the projections had favoured team 4 before the lock.
    saveChallengeEntry(db, bracket.id, { ...house, picks: picks(4, 2) }, SEED_TS)
    expect(app.challenge(bracket.id).entries[0].picks).toEqual(picks(1, 2))
    saveChallengeEntry(db, bracket.id, { ...house, picks: picks(4, 2) }, SEED_TS)
    clock.now = AFTER
    endWeek15()
    expect(app.challenge(bracket.id).entries[0].picks).toEqual(picks(4, 2, 1))
  })

  it('picks the teams of a points round', () => {
    const points = app.create(allIn()).bracket
    app.challengeSave(settings({ bracketId: points.id, mode: 'byRound' }))
    const { view, problems } = app.entrySave(
      points.id,
      entry({ roundPicks: { '1': [1, 2, 3, 16] } })
    )
    expect(problems).toEqual([])
    expect(view.entries[1].roundPicks).toEqual({ '1': [1, 2, 3, 4] })
    endWeek15()
    expect(app.challenge(points.id).leaderboard.map((r) => r.points)).toEqual([4, 3])
  })
})

describe('share codes', () => {
  /** The same league on another computer. */
  const other = (): { app: PlayoffsApp; clock: { now: string } } => {
    const time = { now: BEFORE }
    return { app: appOn(seedPlayoffs(), time), clock: time }
  }
  const pickCode = async (member: PlayoffsApp, teams: number[]): Promise<string> => {
    const { problems } = member.entrySave(
      bracket.id,
      entry({ id: 'bob', name: 'Bob', sleeperUserId: 'u7', picks: picks(...teams) })
    )
    expect(problems).toEqual([])
    return member.exportCode('picks', bracket.id, 'bob')
  }

  it('brings a bracket and its challenge to another computer', async () => {
    app.setOfficial(bracket.id)
    app.challengeSave(settings())
    const there = other().app
    expect(await there.importCode(await app.exportCode('bracket', bracket.id))).toEqual({
      ok: true,
      kind: 'bracket',
      bracketId: bracket.id
    })
    expect(there.bracket(bracket.id).bracket).toEqual({ ...bracket, official: false })
    expect(there.challenge(bracket.id).settings).toEqual(app.challenge(bracket.id).settings)
  })

  it('updates a bracket only from a newer revision', async () => {
    const there = other().app
    const first = await app.exportCode('bracket', bracket.id)
    await there.importCode(first)
    const swapped = app.save(swapSeeds(bracket, 1, 2)).bracket
    expect(await there.importCode(await app.exportCode('bracket', bracket.id))).toMatchObject({
      ok: true
    })
    expect(there.bracket(bracket.id).bracket).toEqual(swapped)
    expect(await there.importCode(first)).toMatchObject({ ok: false, reason: 'olderRevision' })
    there.save({ ...swapped, name: 'Mine' })
    expect(await there.importCode(await app.exportCode('bracket', bracket.id))).toMatchObject({
      ok: true
    })
    app.save({ ...swapped, format: { ...swapped.format, seedBonus: 5 } })
    expect(await there.importCode(await app.exportCode('bracket', bracket.id))).toMatchObject({
      ok: false,
      reason: 'sameRevision'
    })
  })

  it('adds a challenge sent later on the same revision', async () => {
    const there = other().app
    await there.importCode(await app.exportCode('bracket', bracket.id))
    app.challengeSave(settings())
    await there.importCode(await app.exportCode('bracket', bracket.id))
    expect(there.challenge(bracket.id).settings).not.toBeNull()
  })

  it('takes a pick code before the lock, and after it only when accepted late', async () => {
    app.challengeSave(settings())
    const member = other()
    await member.app.importCode(await app.exportCode('bracket', bracket.id))
    const code = await pickCode(member.app, [4, 2, 2])
    clock.now = AFTER
    const refused = await app.importCode(code)
    expect(refused).toMatchObject({ ok: false, reason: 'locked', canAcceptLate: true })
    expect(!refused.ok && refused.problems[0].message).toContain('locked')
    expect(app.challenge(bracket.id).entries).toHaveLength(1)

    expect(await app.importCode(code, true)).toEqual({
      ok: true,
      kind: 'picks',
      bracketId: bracket.id
    })
    expect(app.challenge(bracket.id).entries[0]).toMatchObject({
      name: 'Bob',
      origin: 'code',
      lateAccepted: true,
      picks: picks(4, 2, 2)
    })
  })

  it('keeps one entry per league user', async () => {
    app.challengeSave(settings())
    app.entrySave(bracket.id, entry({ id: 'typed', name: 'Bob', sleeperUserId: 'u7' }))
    const member = other()
    await member.app.importCode(await app.exportCode('bracket', bracket.id))
    await app.importCode(await pickCode(member.app, [1, 2, 1]))
    const { entries } = app.challenge(bracket.id)
    expect(entries.map((e) => e.id)).toEqual(['typed', `house:${bracket.id}`])
    expect(entries[0].picks).toEqual(picks(1, 2, 1))
  })

  it('refuses picks of another revision, and picks without a bracket or challenge', async () => {
    app.challengeSave(settings())
    const member = other().app
    await member.importCode(await app.exportCode('bracket', bracket.id))
    const code = await pickCode(member, [1, 2, 1])
    expect(await other().app.importCode(code)).toMatchObject({ reason: 'otherBracket' })
    app.save(swapSeeds(bracket, 1, 2))
    expect(await app.importCode(code)).toMatchObject({
      reason: 'olderRevision',
      canAcceptLate: false
    })
    app.challengeRemove(bracket.id)
    expect(await app.importCode(code)).toMatchObject({ reason: 'noChallenge' })
  })

  it('replaces the entries with the commissioner’s standings', async () => {
    app.challengeSave(settings())
    const member = other().app
    await member.importCode(await app.exportCode('bracket', bracket.id))
    member.entrySave(bracket.id, entry({ id: 'mine', name: 'Mine' }))
    app.entrySave(bracket.id, entry({ picks: picks(1, 2, 1) }))
    expect(await member.importCode(await app.exportCode('standings', bracket.id))).toMatchObject({
      ok: true,
      kind: 'standings'
    })
    expect(member.challenge(bracket.id).entries).toEqual(app.challenge(bracket.id).entries)
  })

  it('refuses unreadable codes and codes of another league or season', async () => {
    expect(await app.importCode('hello')).toMatchObject({
      ok: false,
      reason: 'malformed',
      problems: []
    })
    const payload = (leagueId: string, season: number): SharePayload => ({
      v: 1,
      kind: 'bracket',
      leagueId,
      season,
      bracket: { ...bracket, leagueId, season },
      challenge: null
    })
    const otherLeague = await encodeShareCode(payload('L2', SEASON))
    expect(await app.importCode(otherLeague)).toMatchObject({ reason: 'otherLeague' })
    const otherSeason = await encodeShareCode(payload(LEAGUE, 2025))
    expect(await app.importCode(otherSeason)).toMatchObject({ reason: 'otherSeason' })
    const stranger = payload(LEAGUE, SEASON) as Extract<SharePayload, { kind: 'bracket' }>
    stranger.bracket = {
      ...stranger.bracket,
      id: 'x',
      entrants: [{ rosterId: 77, seed: 1 }, ...bracket.entrants.slice(1)]
    }
    expect(await app.importCode(await encodeShareCode(stranger))).toMatchObject({
      reason: 'invalid',
      message: 'A team of this bracket is not in the league.'
    })
  })

  it('shares a challenge on the Sleeper bracket without touching the bracket', async () => {
    const publish = (on: Db): Bracket =>
      replaceSleeperBracket(
        on,
        bracketFromSleeper({
          leagueId: LEAGUE,
          season: SEASON,
          settings: playoffSettings,
          winners: winnersBracket,
          losers: losersBracket,
          standings: fixtureStandings()
        }),
        SEED_TS
      )
    const { id } = publish(db)
    app.challengeSave(settings({ bracketId: id, roundPoints: [1, 2, 4] }))
    const code = await app.exportCode('bracket', id)
    const thereDb = seedPlayoffs()
    const there = appOn(thereDb, { now: BEFORE })
    expect(await there.importCode(code)).toMatchObject({ reason: 'notPublished' })
    publish(thereDb)
    expect(await there.importCode(code)).toMatchObject({ ok: true, bracketId: id })
    expect(there.bracket(id).bracket.source).toBe('sleeper')
    expect(there.challenge(id).settings?.roundPoints).toEqual([1, 2, 4])
  })

  it('explains what cannot be exported', async () => {
    const projected = sleeperBracketId(LEAGUE, SEASON)
    await expect(app.exportCode('bracket', projected)).rejects.toThrow('only a projection')
    await expect(app.exportCode('standings', bracket.id)).rejects.toThrow('no challenge')
    app.challengeSave(settings())
    await expect(app.exportCode('picks', bracket.id, 'nobody')).rejects.toThrow('no such entry')
  })
})

it('guesses the final from the projections', () => {
  const view = app.challengeSave(settings())
  expect(view.entries[0].tiebreakGuess).toBe(total(1) + total(2) + 8)
})
