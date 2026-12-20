import { describe, expect, it } from 'vitest'
import {
  applySeedRule,
  draftNote,
  draftOf,
  draftToBracket,
  fieldOf,
  keptOverrides,
  moveTeam,
  mySeed,
  newDraft,
  normalizeDraft,
  planRounds,
  previewFits,
  resizeField,
  sameDraft,
  setAdvance,
  setField,
  setRoundKind,
  setWeeks,
  shapeChanged,
  structuralChange
} from '@/lib/playoffsDraft'
import type { NewBracketInput } from '@shared/playoffsApi'
import { bracketOf, ids, input, mainField, overviewOf, viewOf } from '../playoffsFixtures'

const CASES: [string, NewBracketInput][] = [
  ['16 teams', input(16)],
  ['6 teams with byes', input(6, { thirdPlace: true })],
  ['a points opening', input(16, { weeksPerRound: [1, 2, 1], pointsRounds: { 1: 4 } })],
  ['losers’ consolation', input(8, { consolation: 'firstRoundLosers' })],
  [
    'a points opening with its losers’ consolation',
    input(12, {
      weeksPerRound: [1, 1, 1],
      pointsRounds: { 1: 4 },
      consolation: 'firstRoundLosers'
    })
  ],
  ['teams left out', input(6, { consolation: 'leftOut' })],
  ['byes into a points round', input(12, { weeksPerRound: [1, 1, 1], pointsRounds: { 2: 2 } })],
  [
    'byes into a points round, with teams left out',
    input(12, {
      weeksPerRound: [1, 1, 1],
      pointsRounds: { 2: 2 },
      consolation: 'leftOut'
    })
  ]
]

describe('playoffsDraft', () => {
  it.each(CASES)('reads the options back from a generated bracket: %s', (_, i) => {
    const b = bracketOf(i)
    expect(draftOf(b)).toEqual(i)
    expect(fieldOf(b)).toEqual(i.rosterIds)
    expect(fieldOf(b)).toEqual(mainField(b))
    // What is untouched builds the same bracket, so nothing is dirty.
    expect(sameDraft(draftOf(b), draftOf(bracketOf(draftOf(b))))).toBe(true)
  })

  it('gives my seed within the field, not among the teams left out', () => {
    const b = bracketOf(input(6, { consolation: 'leftOut' }))
    expect(mySeed(b, 4)).toEqual({ seed: 4, of: 6 })
    expect(mySeed(b, 9)).toBeNull()
    expect(mySeed({ ...b, seedsKnown: false }, 4)).toBeNull()
    // A bye into a points round: no match names the team.
    const bye = bracketOf(input(12, { weeksPerRound: [1, 1, 1], pointsRounds: { 2: 2 } }))
    expect(mySeed(bye, 4)).toEqual({ seed: 4, of: 12 })
  })

  it('plans the rounds a field needs', () => {
    expect(planRounds(6, {}).map((r) => [r.teams, r.left])).toEqual([
      [6, 4],
      [4, 2],
      [2, 1]
    ])
    expect(planRounds(16, { 1: 4 }).map((r) => r.left)).toEqual([4, 2, 1])
    // Too many for the field: the generator says so; the plan still ends.
    expect(planRounds(4, { 1: 9 })).toHaveLength(3)
  })

  it('fits the weeks to the rounds as the field and the kinds change', () => {
    const sixteen = normalizeDraft({ ...input(16), weeksPerRound: [2, 1, 1, 1] })
    const points = setRoundKind(sixteen, 1, 'points')
    expect(points.pointsRounds).toEqual({ 1: 8 })
    const four = setAdvance(points, 1, 4)
    expect(four.weeksPerRound).toEqual([2, 1, 1])
    expect(setRoundKind(four, 1, 'h2h').weeksPerRound).toEqual([2, 1, 1, 1])
    expect(setWeeks(four, 2, 2).weeksPerRound).toEqual([2, 2, 1])
    expect(resizeField(four, 2, []).pointsRounds).toEqual({})
  })

  it('edits the field: by hand, by rule and by size', () => {
    const { standings } = overviewOf()
    expect(moveTeam([1, 2, 3], 2, 0)).toEqual([3, 1, 2])
    expect(moveTeam([1, 2, 3], 0, 3)).toEqual([1, 2, 3])
    const byHand = setField(input(4), [2, 1, 3, 4])
    expect(byHand.format.seedRule).toBe('manual')
    const reversed = standings.map((s) => ({ ...s, seed: 17 - s.seed }))
    const byRule = applySeedRule(input(4), 'pointsFor', reversed)
    expect(byRule.rosterIds).toEqual([16, 15, 14, 13])
    expect(byRule.format.seedRule).toBe('pointsFor')
    expect(resizeField(byHand, 6, standings).rosterIds).toEqual([2, 1, 3, 4, 5, 6])
    expect(resizeField(byHand, 3, standings).rosterIds).toEqual([2, 1, 3])
  })

  it('starts a new bracket from Sleeper’s size, or from everyone', () => {
    const d = newDraft(overviewOf())
    expect([d.rosterIds.length, d.startWeek, d.weeksPerRound]).toEqual([6, 15, [1, 1, 1]])
    const all = newDraft(
      overviewOf({ sleeper: { startWeek: null, teams: null, published: false } })
    )
    expect([all.rosterIds, all.startWeek]).toEqual([ids(16), 15])
  })

  it('tells a new shape from new scoring', () => {
    const a = input(8)
    const scoring = { ...a, format: { ...a.format, lineup: 'optimal' as const } }
    const reseed = { ...a, format: { ...a.format, reseed: true } }
    expect([shapeChanged(a, scoring), structuralChange(a, scoring)]).toEqual([false, false])
    expect([shapeChanged(a, reseed), structuralChange(a, reseed)]).toEqual([false, true])
    expect(shapeChanged(a, { ...a, startWeek: 14 })).toBe(true)
  })

  it('saves new scoring on the stored matches, and a new shape under the stored identity', () => {
    const stored = bracketOf(input(4), {
      official: true,
      revision: 7,
      overrides: [{ matchId: 'main-r1-m2', winner: 3, note: '' }]
    })
    const d = draftOf(stored)
    const scoring = draftToBracket(
      stored,
      { ...d, name: ' Renamed ', format: { ...d.format, seedBonus: 5 } },
      null
    )
    expect(scoring).toEqual({
      ...stored,
      name: 'Renamed',
      format: { ...stored.format, seedBonus: 5 }
    })

    const swapped = setField(d, [4, 2, 3, 1])
    expect(() => draftToBracket(stored, swapped, null)).toThrow()
    const built = { ...bracketOf(swapped), id: 'preview', revision: 1 }
    const saved = draftToBracket(stored, swapped, built)
    expect(saved).toMatchObject({ id: 'B1', official: true, revision: 7, source: 'custom' })
    // 2 v 3 is still the second semi-final, so its result stays.
    expect(saved.overrides).toEqual(stored.overrides)
  })

  it('drops a manual result whose pairing changed, upstream included', () => {
    const before = bracketOf(input(8), {
      overrides: [
        { matchId: 'main-r1-m1', winner: 8, note: '' },
        { matchId: 'main-r2-m2', winner: 2, note: '' },
        { matchId: 'main-r3-m1', winner: 2, note: '' }
      ]
    })
    const after = bracketOf(setField(draftOf(before), [1, 2, 3, 5, 4, 6, 7, 8]))
    expect(keptOverrides(before, after).map((o) => o.matchId)).toEqual(['main-r1-m1', 'main-r2-m2'])
  })

  it('warns about what saving does', () => {
    const base = viewOf(
      bracketOf(input(4), { overrides: [{ matchId: 'main-r1-m1', winner: 4, note: '' }] })
    )
    const d = draftOf(base.bracket)
    expect(draftNote(base, { ...d, name: 'X' }, null, true)).toBeNull()
    const moved = setField(d, [2, 1, 3, 4])
    const note = draftNote(base, moved, viewOf(bracketOf(moved)), true)
    expect(note).toContain('0 of 1 result set by hand')
    expect(note).toContain('new picks')
  })

  it('does not draw a format-only preview of another shape', () => {
    // A copied Sleeper bracket: a fifth-place game the generator does not make.
    const b = bracketOf(input(4))
    const odd = viewOf({
      ...b,
      matches: [
        ...b.matches,
        {
          id: 'w9',
          section: 'main',
          round: 2,
          a: { loserOf: 'main-r1-m1' },
          b: { loserOf: 'main-r1-m2' },
          place: 5
        }
      ]
    })
    const d = draftOf(odd.bracket)
    const bonus = { ...d, format: { ...d.format, seedBonus: 5 } }
    expect(previewFits(odd, bonus, viewOf(bracketOf(bonus)))).toBe(false)
    expect(draftNote(odd, bonus, viewOf(bracketOf(bonus)), false)).toContain('once you save')
    const later = { ...d, startWeek: 16 }
    expect(previewFits(odd, later, viewOf(bracketOf(later)))).toBe(true)
    expect(draftNote(odd, later, viewOf(bracketOf(later)), false)).toContain('placement games')
  })
})
