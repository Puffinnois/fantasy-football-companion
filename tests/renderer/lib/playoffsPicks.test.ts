import { describe, expect, it } from 'vitest'
import {
  applyPick,
  boardRows,
  matchMark,
  newEntry,
  openRounds,
  pickProgress,
  pickTeams,
  problemsFor,
  renewEntry,
  roundMark,
  settingsDraft,
  tiebreakOpen,
  toggleRoundPick
} from '@/lib/playoffsPicks'
import {
  bracketOf,
  contestOf,
  entryOf,
  input,
  settingsOf,
  validateEntry,
  viewOf
} from '../playoffsFixtures'

const eight = viewOf(bracketOf(input(8)), 15)
const points = input(16, { weeksPerRound: [1, 1, 1], pointsRounds: { 1: 4 } })

describe('playoffsPicks', () => {
  it('sends a full bracket’s picks on to the next round, whatever really happened', () => {
    const { bracket, resolved } = viewOf(bracketOf(input(8)), 17)
    let picks: Record<string, number> = {}
    const pick = (id: string, team: number): void => {
      picks = applyPick(bracket, resolved, 'full', picks, id, team)
    }
    expect(pickTeams(bracket, resolved, 'full', picks).get('main-r2-m1')).toEqual({
      a: null,
      b: null
    })
    pick('main-r1-m1', 8)
    pick('main-r1-m2', 4)
    expect(pickTeams(bracket, resolved, 'full', picks).get('main-r2-m1')).toEqual({ a: 8, b: 4 })
    pick('main-r2-m1', 8)
    pick('main-r1-m3', 2)
    pick('main-r1-m4', 3)
    pick('main-r2-m2', 2)
    pick('main-r3-m1', 8)
    expect(validateEntry(bracket, settingsOf(), entryOf({ picks }))).toEqual([])
    // Changing round 1 takes the later picks of that team with it, and only those.
    pick('main-r1-m1', 1)
    expect(picks).toEqual({
      'main-r1-m1': 1,
      'main-r1-m2': 4,
      'main-r1-m3': 2,
      'main-r1-m4': 3,
      'main-r2-m2': 2
    })
    expect(validateEntry(bracket, settingsOf(), entryOf({ picks }))).toEqual([])
    pick('main-r1-m2', 4)
    expect(picks['main-r1-m2']).toBeUndefined()
  })

  it('picks from the real teams round by round', () => {
    const { bracket, resolved } = viewOf(bracketOf(input(8)), 16)
    expect(pickTeams(bracket, resolved, 'byRound', {}).get('main-r2-m1')).toEqual({ a: 1, b: 4 })
    const picks = applyPick(bracket, resolved, 'byRound', { 'main-r1-m1': 8 }, 'main-r2-m1', 4)
    expect(picks).toEqual({ 'main-r1-m1': 8, 'main-r2-m1': 4 })
  })

  it('opens the whole bracket until round 1 locks, or one known round at a time', () => {
    const { bracket, resolved } = eight
    expect(openRounds(bracket, resolved, 'full', [])).toEqual([1, 2, 3])
    expect(openRounds(bracket, resolved, 'full', [1, 2, 3])).toEqual([])
    expect(openRounds(bracket, resolved, 'byRound', [])).toEqual([1])
    // Round 1 has started: round 2 has no teams yet.
    expect(openRounds(bracket, resolved, 'byRound', [1])).toEqual([])
    expect(openRounds(bracket, viewOf(bracket, 16).resolved, 'byRound', [1])).toEqual([2])
    const p = viewOf(bracketOf(points), 14)
    expect(openRounds(p.bracket, p.resolved, 'byRound', [])).toEqual([1])
    expect(tiebreakOpen(bracket, 'byRound', [1, 2])).toBe(true)
    expect(tiebreakOpen(bracket, 'full', [1])).toBe(false)
  })

  it('marks picks right, wrong and still open; a beaten team’s later picks are wrong', () => {
    const { bracket, resolved } = viewOf(bracketOf(input(8)), 16)
    const e = entryOf({
      picks: { 'main-r1-m1': 8, 'main-r1-m2': 4, 'main-r2-m1': 8, 'main-r2-m2': 2 }
    })
    const mark = (id: string): string | null => matchMark(bracket, resolved, e, id)
    expect(mark('main-r1-m1')).toBe('wrong')
    expect(mark('main-r1-m2')).toBe('right')
    expect(mark('main-r2-m1')).toBe('wrong')
    expect(mark('main-r2-m2')).toBe('pending')
    expect(mark('main-r3-m1')).toBeNull()
  })

  it('takes as many teams as go through a points round, and marks them', () => {
    expect(toggleRoundPick([1, 2], 3, 2)).toEqual([1, 2])
    expect(toggleRoundPick([1, 2], 2, 2)).toEqual([1])
    const { resolved } = viewOf(bracketOf(points), 16)
    const e = entryOf({ roundPicks: { 1: [1, 9] } })
    expect([1, 9, 2].map((id) => roundMark(resolved, e, 1, id))).toEqual(['right', 'wrong', null])
  })

  it('counts the picks the open rounds ask for', () => {
    const { bracket, resolved } = viewOf(bracketOf(points), 14)
    expect(pickProgress(bracket, resolved, [1], entryOf({ roundPicks: { 1: [1, 2] } }))).toEqual({
      made: 2,
      of: 4
    })
    expect(
      pickProgress(
        eight.bracket,
        eight.resolved,
        [1, 2, 3],
        entryOf({ picks: { 'main-r1-m1': 1 } })
      )
    ).toEqual({ made: 1, of: 7 })
  })

  it('starts entries on the bracket’s revision, a stale one over with its identity', () => {
    const b = { ...eight.bracket, revision: 3 }
    expect(newEntry(b, ' Ana ', 'x')).toMatchObject({ id: 'x', name: 'Ana', bracketRevision: 3 })
    const again = renewEntry(
      b,
      entryOf({ sleeperUserId: 'u1', picks: { old: 1 }, tiebreakGuess: 200 })
    )
    expect(again).toMatchObject({
      id: 'e1',
      name: 'Ana',
      sleeperUserId: 'u1',
      picks: {},
      tiebreakGuess: null,
      bracketRevision: 3
    })
  })

  it('offers settings for every round, within the allowed modes', () => {
    const none = contestOf(eight, [], { settings: null })
    expect(settingsDraft(eight.bracket, none)).toMatchObject({
      mode: 'full',
      roundPoints: [1, 2, 4],
      tiebreak: true
    })
    const only = contestOf(eight, [], { allowedModes: ['byRound'] })
    expect(settingsDraft(eight.bracket, only).mode).toBe('byRound')
    const short = contestOf(eight, [], { settings: settingsOf({ roundPoints: [3] }) })
    expect(settingsDraft(eight.bracket, short).roundPoints).toEqual([3, 6, 12])
  })

  it('finds a problem’s place and a row’s entry', () => {
    const problems = [
      { code: 'locked', message: 'Locked', matchId: 'm1', round: 1 },
      { code: 'wrongCount', message: 'Pick four', round: 1 }
    ]
    expect(problemsFor(problems, { matchId: 'm1' })).toEqual(['Locked'])
    expect(problemsFor(problems, { round: 1 })).toEqual(['Pick four'])
    const rows = boardRows(contestOf(eight, [entryOf(), entryOf({ id: 'h', house: true })]))
    expect(rows.map((r) => [r.entry?.id, r.row.rank])).toEqual(
      expect.arrayContaining([
        ['e1', 1],
        ['h', null]
      ])
    )
  })
})
