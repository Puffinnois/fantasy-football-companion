import { beforeEach, describe, expect, it } from 'vitest'
import type { Db } from '@main/db/connection'
import {
  deleteBracket,
  getBracket,
  getSleeperBracket,
  listBrackets,
  replaceSleeperBracket,
  saveBracket,
  setOfficialBracket
} from '@main/db/repos/brackets'
import {
  deleteChallengeEntry,
  getChallenge,
  listChallengeEntries,
  saveChallenge,
  saveChallengeEntry
} from '@main/db/repos/challenges'
import {
  DEFAULT_BRACKET_FORMAT,
  type Bracket,
  type ChallengeEntry,
  type ChallengeSettings
} from '@shared/playoffs'
import { seedLeague } from '../../fixtures/db'

const T1 = '2026-12-19T10:00:00.000Z'
const T2 = '2026-12-19T11:00:00.000Z'

const bracket = (id: string, over: Partial<Bracket> = {}): Bracket => ({
  id,
  leagueId: 'L1',
  season: 2026,
  name: id,
  source: 'custom',
  official: false,
  entrants: [
    { rosterId: 1, seed: 1 },
    { rosterId: 2, seed: 2 }
  ],
  rounds: [{ section: 'main', index: 1, weeks: [15], kind: 'h2h' }],
  matches: [{ id: 'm1', section: 'main', round: 1, a: { seed: 1 }, b: { seed: 2 }, place: 1 }],
  format: DEFAULT_BRACKET_FORMAT,
  overrides: [],
  revision: 1,
  ...over
})

describe('brackets repo', () => {
  let db: Db
  beforeEach(() => {
    db = seedLeague()
  })

  it('saves, updates, lists per league and season, and deletes', () => {
    saveBracket(db, bracket('a'), T1)
    saveBracket(db, bracket('b'), T2)
    saveBracket(db, bracket('old', { season: 2025 }), T1)
    expect(getBracket(db, 'a')).toEqual(bracket('a'))
    saveBracket(db, bracket('a', { name: 'All in', revision: 2 }), T2)
    expect(listBrackets(db, 'L1', 2026).map((b) => [b.id, b.name, b.revision])).toEqual([
      ['a', 'All in', 2],
      ['b', 'b', 1]
    ])
    expect(deleteBracket(db, 'a')).toBe(true)
    expect(deleteBracket(db, 'a')).toBe(false)
    expect(getBracket(db, 'a')).toBeNull()
  })

  it('keeps one official bracket per league and season', () => {
    for (const id of ['a', 'b']) saveBracket(db, bracket(id), T1)
    saveBracket(db, bracket('s', { source: 'sleeper' }), T1)
    const official = (): string[] =>
      listBrackets(db, 'L1', 2026)
        .filter((b) => b.official)
        .map((b) => b.id)
    setOfficialBracket(db, 'L1', 2026, 'a')
    setOfficialBracket(db, 'L1', 2026, 'b')
    expect(official()).toEqual(['b'])
    expect(listBrackets(db, 'L1', 2026).map((b) => b.id)).toEqual(['b', 's', 'a'])
    // an edit of the official bracket does not lose the mark
    saveBracket(db, bracket('b', { revision: 2 }), T2)
    expect(official()).toEqual(['b'])
    expect(() => db.exec("UPDATE brackets SET official = 1 WHERE id = 'a'")).toThrow(/UNIQUE/)
    expect(() => setOfficialBracket(db, 'L1', 2026, 's')).toThrow(/No custom bracket/)
    setOfficialBracket(db, 'L1', 2026, null)
    expect(official()).toEqual([])
  })

  it('replaces the Sleeper bracket in place; only a structural change raises the revision', () => {
    const s = bracket('s', { source: 'sleeper', decided: [], seedsKnown: true })
    expect(replaceSleeperBracket(db, s, T1).revision).toBe(1)
    const decided = { ...s, id: 'other', decided: [{ matchId: 'm1', winner: 1, loser: 2 }] }
    expect(replaceSleeperBracket(db, decided, T2)).toMatchObject({ id: 's', revision: 1 })
    expect(getSleeperBracket(db, 'L1', 2026)?.decided).toEqual(decided.decided)
    const reseeded = { ...s, entrants: [...s.entrants].reverse().map((e) => ({ ...e, seed: 9 })) }
    expect(replaceSleeperBracket(db, reseeded, T2).revision).toBe(1)
    const moved = { ...s, rounds: [{ ...s.rounds[0], weeks: [16] }] }
    expect(replaceSleeperBracket(db, moved, T2).revision).toBe(2)
    expect(replaceSleeperBracket(db, moved, T2).revision).toBe(2)
    expect(listBrackets(db, 'L1', 2026)).toHaveLength(1)
    expect(getSleeperBracket(db, 'L1', 2025)).toBeNull()
  })
})

describe('challenges repo', () => {
  const settings: ChallengeSettings = {
    bracketId: 'a',
    mode: 'full',
    roundPoints: [1, 2, 4],
    upsetBonus: true,
    tiebreak: false,
    locks: [{ round: 1, at: '2026-12-17T01:15:00.000Z' }]
  }
  const entry = (id: string, over: Partial<ChallengeEntry> = {}): ChallengeEntry => ({
    id,
    name: id,
    sleeperUserId: null,
    picks: { m1: 2 },
    roundPicks: { '1': [1, 2] },
    tiebreakGuess: 231.5,
    lockedRounds: { '1': T1 },
    bracketRevision: 1,
    origin: 'local',
    house: false,
    lateAccepted: false,
    ...over
  })

  let db: Db
  beforeEach(() => {
    db = seedLeague()
    saveBracket(db, bracket('a'), T1)
    saveBracket(db, bracket('b'), T1)
  })

  it('round-trips the settings, one challenge per bracket', () => {
    expect(getChallenge(db, 'a')).toBeNull()
    saveChallenge(db, settings, T1)
    expect(getChallenge(db, 'a')).toEqual(settings)
    saveChallengeEntry(db, 'a', entry('e1'), T1)
    saveChallenge(db, { ...settings, mode: 'byRound', upsetBonus: false, tiebreak: true }, T2)
    expect(getChallenge(db, 'a')).toMatchObject({
      mode: 'byRound',
      upsetBonus: false,
      tiebreak: true
    })
    expect(listChallengeEntries(db, 'a')).toHaveLength(1)
  })

  it('saves, replaces, lists in joining order and deletes entries per bracket', () => {
    saveChallenge(db, settings, T1)
    saveChallenge(db, { ...settings, bracketId: 'b' }, T1)
    const late = entry('e1', { sleeperUserId: 'u2', origin: 'code', lateAccepted: true })
    saveChallengeEntry(db, 'a', entry('e2', { house: true, tiebreakGuess: null }), T1)
    saveChallengeEntry(db, 'a', entry('e1'), T2)
    saveChallengeEntry(db, 'a', late, T2)
    saveChallengeEntry(db, 'b', entry('e1'), T1)
    expect(listChallengeEntries(db, 'a')).toEqual([
      entry('e2', { house: true, tiebreakGuess: null }),
      late
    ])
    expect(deleteChallengeEntry(db, 'a', 'e1')).toBe(true)
    expect(deleteChallengeEntry(db, 'a', 'e1')).toBe(false)
    expect(listChallengeEntries(db, 'b')).toEqual([entry('e1')])
  })

  it('needs a challenge for an entry, and goes with its bracket', () => {
    expect(() => saveChallengeEntry(db, 'a', entry('e1'), T1)).toThrow(/FOREIGN KEY/)
    saveChallenge(db, settings, T1)
    saveChallengeEntry(db, 'a', entry('e1'), T1)
    deleteBracket(db, 'a')
    expect(getChallenge(db, 'a')).toBeNull()
    expect(listChallengeEntries(db, 'a')).toEqual([])
  })
})
