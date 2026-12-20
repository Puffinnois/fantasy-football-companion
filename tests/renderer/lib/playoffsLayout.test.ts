import { describe, expect, it } from 'vitest'
import { bracketLayout, BYE_H, CARD_H, type BracketLayout } from '@/lib/playoffsLayout'
import type { BracketSection } from '@shared/playoffs'
import type { NewBracketInput } from '@shared/playoffsApi'
import { bracketOf, input, viewOf } from '../playoffsFixtures'

const lay = (i: NewBracketInput, section: BracketSection = 'main', nflWeek = 15): BracketLayout => {
  const { bracket, resolved } = viewOf(bracketOf(i), nflWeek)
  return bracketLayout(bracket, resolved, section)
}
const center = (l: BracketLayout, id: string): number =>
  l.columns.flatMap((c) => c.matches).find((m) => m.id === id)!.top + CARD_H / 2

const overlaps = (l: BracketLayout): boolean =>
  l.columns.some((c) => {
    const boxes = [
      ...c.matches.map((m) => [m.top, m.top + CARD_H]),
      ...c.byes.map((b) => [b.top, b.top + BYE_H])
    ].sort((a, b) => a[0] - b[0])
    return boxes.some((b, i) => i > 0 && b[0] < boxes[i - 1][1])
  })

describe('bracketLayout', () => {
  it('puts each match halfway between the two that feed it', () => {
    const l = lay(input(16))
    expect(l.columns.map((c) => c.matches.length)).toEqual([8, 4, 2, 1])
    expect(center(l, 'main-r2-m1')).toBe((center(l, 'main-r1-m1') + center(l, 'main-r1-m2')) / 2)
    expect(center(l, 'main-r4-m1')).toBe((center(l, 'main-r3-m1') + center(l, 'main-r3-m2')) / 2)
    expect(l.lines).toHaveLength(14)
  })

  it('shows a bye in the round the team sits out, joined to its first match', () => {
    const l = lay(input(6))
    expect(l.columns[0].byes.map((b) => b.rosterId)).toEqual([1, 2])
    expect(l.lines.filter((x) => x.from.startsWith('bye'))).toHaveLength(2)
  })

  it('shows byes into a points round above the round’s matches, without lines', () => {
    const l = lay(input(12, { weeksPerRound: [1, 1, 1], pointsRounds: { 2: 2 } }))
    const [first, points] = l.columns
    expect(first.byes.map((b) => b.rosterId)).toEqual([1, 2, 3, 4])
    expect(first.matches).toHaveLength(4)
    expect(Math.max(...first.byes.map((b) => b.top))).toBeLessThan(first.matches[0].top)
    expect(points.points?.round.rows).toHaveLength(8)
    expect(points.byes).toEqual([])
    expect(overlaps(l)).toBe(false)
    expect(l.lines).toEqual([])
  })

  it('keeps each bye once when later rounds are paired afresh', () => {
    const i = input(6)
    for (const week of [14, 16]) {
      const l = lay({ ...i, format: { ...i.format, reseed: true } }, 'main', week)
      expect(l.columns.map((c) => c.byes.map((b) => b.rosterId))).toEqual([[1, 2], [], []])
      expect(overlaps(l)).toBe(false)
    }
  })

  it('takes no bye from a team Sleeper names in round 2 after it played round 1', () => {
    const b = bracketOf(input(4))
    const moved = {
      ...b,
      matches: b.matches.map((m) => (m.round === 2 ? { ...m, a: { rosterId: 1 } } : m))
    }
    const { bracket, resolved } = viewOf(moved, 16)
    const l = bracketLayout(bracket, resolved, 'main')
    expect(l.columns.flatMap((c) => c.byes)).toEqual([])
  })

  it('keeps a place for byes a points round still has to decide', () => {
    const i = input(12, { weeksPerRound: [1, 1, 1, 1], pointsRounds: { 1: 6 } })
    const byes = (week: number): (number | null)[] =>
      lay(i, 'main', week).columns[1].byes.map((b) => b.rosterId)
    expect(byes(14)).toEqual([null, null])
    expect(byes(16)).toEqual([1, 2])
  })

  it.each([2, 3, 5, 6, 7, 9, 11, 12, 13, 16])('never overlaps with %i teams', (n) => {
    expect(overlaps(lay(input(n)))).toBe(false)
    expect(lay(input(n)).columns.flatMap((c) => c.matches)).toHaveLength(n - 1)
  })

  it('places the third-place match below the final, without a line', () => {
    const l = lay(input(4, { thirdPlace: true }))
    expect(l.columns[1].matches.map((m) => m.id)).toEqual(['main-r2-m1', 'main-r2-third'])
    expect(overlaps(l)).toBe(false)
    expect(l.lines.every((x) => x.to !== 'main-r2-third')).toBe(true)
  })

  it('sets the matches after a points round beside the middle of the list', () => {
    const l = lay(input(16, { weeksPerRound: [1, 1, 1], pointsRounds: { 1: 4 } }))
    expect(l.columns[0].points?.round.rows).toHaveLength(16)
    expect(l.columns[1].byes).toEqual([])
    expect(l.columns[1].matches[0].top).toBeGreaterThan(0)
    expect(l.height).toBeGreaterThanOrEqual(16 * 30)
  })

  it('shows the bye of a consolation team that enters as a loser', () => {
    const l = lay(input(6, { consolation: 'firstRoundLosers' }), 'consolation')
    expect(l.columns.flatMap((c) => c.matches)).toHaveLength(1)
    const three = lay(input(7, { consolation: 'firstRoundLosers' }), 'consolation')
    expect(three.columns[0].byes).toHaveLength(1)
    expect(overlaps(three)).toBe(false)
  })

  it('draws no lines when later rounds are paired afresh', () => {
    const i = input(8)
    expect(lay({ ...i, format: { ...i.format, reseed: true } }).lines).toEqual([])
  })
})
