import { describe, expect, it } from 'vitest'
import {
  bracketTabs,
  champion,
  currentRoundLabel,
  decisionNote,
  hasFinalRound,
  imageScale,
  lineupRows,
  lineupWeek,
  myPath,
  oddsRows,
  pct,
  placeLabel,
  roundTitle,
  screenState,
  sideNumber,
  slotPlaceholder,
  stateLabel,
  weeksLabel
} from '@/lib/playoffsView'
import type { MatchPlayer, MatchTeamWeek } from '@shared/playoffsApi'
import { bracketOf, input, overviewOf, teams, viewOf } from '../playoffsFixtures'

const player = (name: string, slot: string, counted = true): MatchPlayer => ({
  playerId: name,
  name,
  position: 'WR',
  nflTeam: 'LA',
  slot,
  points: 10,
  projected: 9,
  counted
})
const week = (players: MatchPlayer[]): MatchTeamWeek => ({
  rosterId: 1,
  week: 15,
  score: null,
  players
})

describe('playoffsView', () => {
  it('names rounds from the end, and a points round as such', () => {
    const title = (index: number, count: number): string =>
      roundTitle({ index, kind: 'h2h' }, count)
    expect([1, 2, 3, 4].map((i) => title(i, 4))).toEqual([
      'Round 1',
      'Quarter-finals',
      'Semi-finals',
      'Final'
    ])
    expect(roundTitle({ index: 1, kind: 'points' }, 3)).toBe('Points round')
    expect(weeksLabel([15])).toBe('Week 15')
    expect(weeksLabel([15, 16])).toBe('Weeks 15–16')
  })

  it('tells the current round: before, during, between and after the playoffs', () => {
    const b = bracketOf(input(4))
    expect(currentRoundLabel(b, 12, false)).toBe('Semi-finals from week 15')
    expect(currentRoundLabel(b, 16, false)).toBe('Final · Week 16')
    expect(currentRoundLabel(b, 17, false)).toBe('Playoffs over')
    expect(currentRoundLabel(b, 16, true)).toBe('Playoffs over')
  })

  it('shows a projection before the round and a score from its start', () => {
    const side = { score: 101.25, projected: 120 }
    expect(sideNumber(side, 'scheduled')).toEqual({ text: '120.0', projection: true })
    expect(sideNumber(side, 'live')).toEqual({ text: '101.3', projection: false })
    expect(sideNumber({ score: null, projected: 120 }, 'final')).toEqual({
      text: '—',
      projection: false
    })
  })

  it('calls a match projected only when it shows projections', () => {
    const { matches } = viewOf(bracketOf(input(4)), 14).resolved
    expect(matches.map(stateLabel)).toEqual(['Projected', 'Projected', 'Upcoming'])
  })

  it('opens the Lineup screen on the current week of a match, else the nearest', () => {
    expect([14, 15, 16, 18].map((w) => lineupWeek([15, 16], w))).toEqual([15, 15, 16, 16])
  })

  it('shrinks a picture only when it does not fit', () => {
    const room = { width: 1248, height: 768 }
    expect(imageScale({ width: 1064, height: 700 }, room)).toBe(1)
    expect(imageScale({ width: 1064, height: 960 }, room)).toBe(0.8)
    expect(imageScale({ width: 2496, height: 100 }, room)).toBe(0.5)
    expect(imageScale({ width: 0, height: 0 }, room)).toBe(1)
  })

  it('says what stands in for an unknown team', () => {
    expect(slotPlaceholder({ winnerOf: 'x' })).toBe('Winner to be decided')
    expect(slotPlaceholder({ winnerOf: 'x' }, true)).toBe('To be decided')
    expect(slotPlaceholder({ qualifier: { section: 'main', round: 1, rank: 3 } })).toBe(
      'No. 3 of round 1'
    )
  })

  it('marks overrides and tiebreaks, and names placement games', () => {
    const b = bracketOf(input(4, { thirdPlace: true }), {
      overrides: [{ matchId: 'main-r1-m1', winner: 4, note: 'Forfeit' }]
    })
    const { resolved } = viewOf(b, 15)
    const m = resolved.matches.find((x) => x.id === 'main-r1-m1')!
    expect(decisionNote(m)).toEqual({ label: 'Set by hand', title: 'Forfeit' })
    expect(decisionNote({ ...m, decidedBy: 'tiebreak', tiebreaker: 'bench' })?.title).toContain(
      'bench points'
    )
    expect(decisionNote({ ...m, decidedBy: 'score' })).toBeNull()
    expect(resolved.matches.map(placeLabel)).toEqual([null, null, 'Championship', 'Third place'])
  })

  it('follows my team: its matches, and those ahead while it is still in', () => {
    const b = bracketOf(input(8))
    const before = myPath(b, viewOf(b, 15).resolved, 4)
    expect([...before.played]).toEqual(['main-r1-m2'])
    expect([...before.ahead]).toEqual(['main-r2-m1', 'main-r3-m1'])
    // Team 4 beats 5, then loses to 1.
    const after = myPath(b, viewOf(b, 17).resolved, 4)
    expect([...after.played]).toEqual(['main-r1-m2', 'main-r2-m1'])
    expect([...after.ahead]).toEqual([])
  })

  it('puts the lineups side by side by slot, benched players apart', () => {
    const a = week([player('A1', 'QB'), player('A2', 'WR'), player('A3', 'WR')])
    const b = week([
      player('B2', 'WR'),
      player('B1', 'QB'),
      player('B4', 'TE'),
      player('B5', 'BN', false)
    ])
    const { counted, bench } = lineupRows(a, b)
    expect(counted.map((r) => [r.slot, r.a?.name, r.b?.name])).toEqual([
      ['QB', 'A1', 'B1'],
      ['WR', 'A2', 'B2'],
      ['WR', 'A3', undefined],
      ['TE', undefined, 'B4']
    ])
    expect(bench.map((r) => [r.a?.name, r.b?.name])).toEqual([[undefined, 'B5']])
    expect(lineupRows(null, null)).toEqual({ counted: [], bench: [] })
  })

  it('knows when a result is in, and the champion', () => {
    const b = bracketOf(input(4))
    expect(hasFinalRound(viewOf(b, 15).resolved)).toBe(false)
    expect(hasFinalRound(viewOf(b, 16).resolved)).toBe(true)
    expect(champion(viewOf(b, 16).resolved)).toBeNull()
    expect(champion(viewOf(b, 17).resolved)).toBe(1)
  })

  it('builds the switcher, starring the official bracket', () => {
    const { brackets } = overviewOf()
    expect(bracketTabs(brackets, true).map((t) => t.label)).toEqual([
      '★ Our playoffs',
      'Sleeper',
      '+ New bracket'
    ])
    expect(bracketTabs(brackets, false)).toHaveLength(2)
  })

  it('picks the empty state', () => {
    const none = { brackets: [], defaultBracketId: null }
    expect(screenState(overviewOf())).toBe('ready')
    expect(screenState(overviewOf({ ...none, leagueId: null }))).toBe('noLeague')
    expect(
      screenState(
        overviewOf({ ...none, sleeper: { startWeek: null, teams: null, published: false } })
      )
    ).toBe('noPlayoffs')
    expect(screenState(overviewOf(none))).toBe('notPublished')
  })

  it('ranks odds by title chance and never rounds a chance to nothing', () => {
    expect([0, 0.004, 0.43, 0.996, 1].map(pct)).toEqual(['0%', '<1%', '43%', '>99%', '100%'])
    const rows = oddsRows(
      [
        { rosterId: 2, advance: [0.3, 0.1], title: 0.1 },
        { rosterId: 4, advance: [0.9, 0.5], title: 0.5 },
        { rosterId: 3, advance: [0.5, 0.1], title: 0.1 }
      ],
      teams
    )
    expect(rows.map((r) => r.name)).toEqual(['Team 4', 'Team 3', 'Team 2'])
    expect(rows[0]).toMatchObject({ isMe: true, advance: ['90%', '50%'], title: '50%' })
  })
})
