// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { PlayoffsScreen } from '@/screens/PlayoffsScreen'
import { api } from '@/lib/api'
import type { BracketView, NewBracketInput, PlayoffsOverview } from '@shared/playoffsApi'
import {
  bracketOf,
  contestOf,
  entryOf,
  input,
  onlineOf,
  overviewOf,
  settingsOf,
  viewOf
} from '../playoffsFixtures'

vi.mock('@/lib/api', () => ({
  api: {
    league: { get: vi.fn() },
    playoffs: {
      overview: vi.fn(),
      bracket: vi.fn(),
      matchDetail: vi.fn(),
      seeds: vi.fn(),
      preview: vi.fn(),
      create: vi.fn(),
      copy: vi.fn(),
      save: vi.fn(),
      remove: vi.fn(),
      setOfficial: vi.fn(),
      setOverride: vi.fn(),
      odds: vi.fn(),
      challenge: vi.fn(),
      challengeSave: vi.fn(),
      challengeRemove: vi.fn(),
      entrySave: vi.fn(),
      entryRemove: vi.fn(),
      exportCode: vi.fn(),
      importCode: vi.fn(),
      saveImage: vi.fn(),
      online: { state: vi.fn() }
    }
  }
}))
const mock = vi.mocked(api.playoffs)
const writeText = vi.fn()

const sleeper = (nflWeek = 15): BracketView => {
  const b = bracketOf(input(6), { id: 'S1', name: 'Sleeper', source: 'sleeper', official: false })
  return viewOf(b, nflWeek)
}

/** The screen with `view` as the open custom bracket. */
function open(view: BracketView, overview: Partial<PlayoffsOverview> = {}): void {
  mock.overview.mockResolvedValue(overviewOf(overview))
  mock.bracket.mockImplementation((id) => Promise.resolve(id === 'S1' ? sleeper() : view))
  render(<PlayoffsScreen dataVersion={0} />)
}
const button = (name: string | RegExp): HTMLElement => screen.getByRole('button', { name })
const tab = (name: string | RegExp): HTMLElement => screen.getByRole('tab', { name })
const card = (name: string): Promise<HTMLElement> => screen.findByRole('button', { name })

beforeEach(() => {
  vi.resetAllMocks()
  vi.mocked(api.league.get).mockResolvedValue(null)
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
  mock.matchDetail.mockImplementation((bracketId, matchId) =>
    Promise.resolve({ bracketId, matchId, weeks: [] })
  )
  mock.preview.mockImplementation((i: NewBracketInput) =>
    Promise.resolve(viewOf(bracketOf(i, { id: 'preview' })))
  )
  vi.mocked(api.playoffs.online.state).mockResolvedValue(onlineOf({ configured: false }))
  mock.remove.mockResolvedValue()
  mock.setOfficial.mockResolvedValue()
  mock.challengeRemove.mockResolvedValue()
})
afterEach(cleanup)

describe('Playoffs: the bracket', () => {
  it('opens on the default bracket, with seeds, scores, winners, byes and my seed', async () => {
    open(viewOf(bracketOf(input(6)), 16))
    const match = await card('Team 4 v Team 5')
    expect(within(match).getByText('196.0')).toBeTruthy()
    expect(within(match).getByTitle('Seed 4')).toBeTruthy()
    expect(within(match).getByTitle('Winner').parentElement?.textContent).toContain('Team 4')
    expect(screen.getAllByText('BYE')).toHaveLength(2)
    // Round 2 is live: its score so far, not the projection.
    expect(screen.getByText('Semi-finals')).toBeTruthy()
    expect(within(await card('Team 1 v Team 4')).getByText('Live')).toBeTruthy()
    expect(screen.getByText('Your seed').nextSibling?.textContent).toBe('of 6')
    expect(tab('★ Our playoffs').getAttribute('aria-selected')).toBe('true')
  })

  it('labels projections, hides unknown seeds and marks a result set by hand', async () => {
    const b = bracketOf(input(4), {
      seedsKnown: false,
      overrides: [{ matchId: 'main-r1-m1', winner: 4, note: 'Forfeit' }]
    })
    open(viewOf(b, 14, { projected: true }))
    const match = await card('Team 1 v Team 4')
    expect(within(match).getByText('149.0').getAttribute('title')).toBe('Projected score')
    expect(within(match).getByText('Projected')).toBeTruthy()
    expect(within(match).queryByTitle(/Seed/)).toBeNull()
    expect(within(match).getByText('Set by hand').getAttribute('title')).toBe('Forfeit')
    expect(screen.getByText('PROJECTED')).toBeTruthy()
  })

  it('draws a points round as a ranked list with its cut line', async () => {
    const i = input(16, { weeksPerRound: [1, 1, 1], pointsRounds: { 1: 4 } })
    open(viewOf(bracketOf(i), 16))
    const list = await screen.findByRole('list', { name: 'Points round 1' })
    const rows = within(list).getAllByRole('listitem')
    expect(rows).toHaveLength(16)
    expect(rows[0].textContent).toContain('Team 1')
    expect(within(rows[4]).getByTestId('cut-line').textContent).toBe('Top 4 go through')
    expect(await card('Team 1 v Team 4')).toBeTruthy()
  })

  it('shows the byes of teams that go straight to a points round', async () => {
    const i = input(12, { weeksPerRound: [1, 1, 1], pointsRounds: { 2: 2 } })
    open(viewOf(bracketOf(i), 14))
    await card('Team 8 v Team 9')
    expect(screen.getAllByText('BYE').map((b) => b.parentElement?.textContent)).toEqual([
      '1Team 1BYE',
      '2Team 2BYE',
      '3Team 3BYE',
      '4Team 4BYE'
    ])
  })

  it('switches between the main and consolation sections', async () => {
    open(viewOf(bracketOf(input(6, { consolation: 'leftOut' }))))
    await card('Team 4 v Team 5')
    fireEvent.click(tab('Consolation'))
    expect(screen.queryByRole('button', { name: 'Team 4 v Team 5' })).toBeNull()
    expect(screen.getByText(/go through/)).toBeTruthy()
  })

  it('shows both lineups of a match, what counted, and links to the Lineup screen', async () => {
    const player = { position: 'QB', nflTeam: 'LA', projected: 18 }
    mock.matchDetail.mockResolvedValue({
      bracketId: 'B1',
      matchId: 'main-r1-m1',
      weeks: [
        {
          week: 15,
          a: {
            rosterId: 1,
            week: 15,
            score: {
              rosterId: 1,
              week: 15,
              points: 101,
              benchPoints: 7,
              projected: 120,
              lineupUsed: 'optimal'
            },
            players: [
              { ...player, playerId: 'p1', name: 'Al Arm', slot: 'QB', points: 21, counted: true },
              { ...player, playerId: 'p2', name: 'Ben Ch', slot: 'BN', points: 7, counted: false }
            ]
          },
          b: null
        }
      ]
    })
    mock.overview.mockResolvedValue(overviewOf())
    mock.bracket.mockResolvedValue(viewOf(bracketOf(input(4))))
    const onOpenLineup = vi.fn()
    render(<PlayoffsScreen dataVersion={0} onOpenLineup={onOpenLineup} />)
    fireEvent.click(await card('Team 1 v Team 4'))
    const week = await screen.findByRole('region', { name: 'Week 15' })
    expect(mock.matchDetail).toHaveBeenCalledWith('B1', 'main-r1-m1')
    expect(within(week).getByText('Al Arm')).toBeTruthy()
    expect(within(week).getByText('Best lineup')).toBeTruthy()
    expect(within(week).getByText('Did not count')).toBeTruthy()
    expect(screen.getByText(/when a starting slot was empty/)).toBeTruthy()
    fireEvent.click(button('Open Lineup on week 15'))
    expect(onOpenLineup).toHaveBeenCalledWith(15)
  })

  it('shows the changes from Sleeper, the week-18 warning, and resets after a question', async () => {
    const view = viewOf(bracketOf(input(8), { official: true }), 15, {
      changes: ['8 teams', 'no byes'],
      week18Warning: 'A round uses week 18.'
    })
    mock.copy.mockResolvedValue(viewOf(bracketOf(input(6), { id: 'B2' })))
    open(view)
    expect(await screen.findByText('no byes')).toBeTruthy()
    expect(screen.getByText('A round uses week 18.')).toBeTruthy()
    fireEvent.click(button('Reset to Sleeper'))
    expect(mock.copy).not.toHaveBeenCalled()
    fireEvent.click(button('Replace it'))
    await waitFor(() => expect(mock.remove).toHaveBeenCalledWith('B1'))
    expect(mock.copy).toHaveBeenCalledWith('S1', 'Our playoffs')
    expect(mock.setOfficial).toHaveBeenCalledWith('B2')
  })

  it('shows title odds beside the bracket, and stays quiet when they fail', async () => {
    mock.odds.mockRejectedValueOnce(new Error('not built'))
    open(viewOf(bracketOf(input(4))))
    await card('Team 1 v Team 4')
    fireEvent.click(button('Odds'))
    expect(await screen.findByText('Title odds are not available right now.')).toBeTruthy()
    expect(screen.queryByRole('alert')).toBeNull()
    fireEvent.click(button('Odds'))
    mock.odds.mockResolvedValue([{ rosterId: 1, advance: [0.7, 0.4], title: 0.4 }])
    fireEvent.click(button('Odds'))
    const table = within(screen.getByRole('region', { name: 'Title odds' }))
    expect(await table.findByText('70%')).toBeTruthy()
    expect(table.getByText('40%')).toBeTruthy()
  })
})

describe('Playoffs: states', () => {
  const none = { brackets: [], defaultBracketId: null }

  it('explains a missing league, and missing playoff settings with a way on', async () => {
    open(sleeper(), { ...none, leagueId: null })
    expect(await screen.findByText('No league yet')).toBeTruthy()
    cleanup()
    open(sleeper(), { ...none, sleeper: { startWeek: null, teams: null, published: false } })
    expect(await screen.findByText('No playoff settings')).toBeTruthy()
    fireEvent.click(button('New bracket'))
    expect(await card('Team 8 v Team 9')).toBeTruthy()
    expect(mock.preview.mock.calls[0][0].rosterIds).toHaveLength(16)
  })

  it('shows load errors of the page and of a bracket', async () => {
    mock.overview.mockRejectedValue(new Error('No handler'))
    render(<PlayoffsScreen dataVersion={0} />)
    expect(await screen.findByText('No handler')).toBeTruthy()
    cleanup()
    mock.overview.mockResolvedValue(overviewOf())
    mock.bracket.mockRejectedValue(new Error('Bad bracket'))
    render(<PlayoffsScreen dataVersion={0} />)
    expect(await screen.findByText('Bad bracket')).toBeTruthy()
  })

  it('is read only once the season is over', async () => {
    open(viewOf(bracketOf(input(4)), 18), { seasonComplete: true, nflWeek: 18 })
    await card('Team 1 v Team 4')
    expect(screen.getByText('Champion')).toBeTruthy()
    expect(screen.queryByRole('tab', { name: '+ New bracket' })).toBeNull()
    fireEvent.click(tab('Customise'))
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull()
  })
})

describe('Playoffs: customise', () => {
  it('offers a copy of the Sleeper bracket instead of editing it', async () => {
    mock.copy.mockResolvedValue(viewOf(bracketOf(input(6), { id: 'B2' })))
    open(viewOf(bracketOf(input(4))))
    await card('Team 1 v Team 4')
    fireEvent.click(tab('Sleeper'))
    fireEvent.click(tab('Customise'))
    fireEvent.click(await screen.findByRole('button', { name: 'Copy and change' }))
    await waitFor(() => expect(mock.copy).toHaveBeenCalledWith('S1', 'Our playoffs'))
    expect(await screen.findByLabelText('Bracket name')).toBeTruthy()
  })

  it('previews a draft, shows why one is impossible, and saves nothing until Save', async () => {
    open(viewOf(bracketOf(input(4)), 14))
    await card('Team 1 v Team 4')
    fireEvent.click(tab('Customise'))
    expect((button('Saved') as HTMLButtonElement).disabled).toBe(true)

    fireEvent.click(button('Move Team 2 up'))
    expect(await card('Team 2 v Team 4')).toBeTruthy()
    expect(screen.getByText('Unsaved changes')).toBeTruthy()

    mock.preview.mockRejectedValueOnce(
      new Error(
        "Error invoking remote method 'playoffs:preview': Error: This format ends in week 19, past week 18."
      )
    )
    fireEvent.click(button('Higher: Start week'))
    expect((await screen.findByRole('alert')).textContent).toBe(
      'This format ends in week 19, past week 18.'
    )
    expect((button('Save') as HTMLButtonElement).disabled).toBe(true)
    // The last bracket that worked stays up.
    expect(await card('Team 2 v Team 4')).toBeTruthy()

    fireEvent.click(button('Lower: Start week'))
    await waitFor(() => expect((button('Save') as HTMLButtonElement).disabled).toBe(false))
    expect(mock.save).not.toHaveBeenCalled()
    mock.save.mockImplementation((b) => Promise.resolve(viewOf({ ...b, revision: 2 }, 14)))
    fireEvent.click(button('Save'))
    await waitFor(() => expect(mock.save).toHaveBeenCalledTimes(1))
    const saved = mock.save.mock.calls[0][0]
    expect(saved).toMatchObject({ id: 'B1', name: 'Our playoffs' })
    expect(saved.entrants.map((e) => e.rosterId)).toEqual([2, 1, 3, 4])
    expect(saved.format.seedRule).toBe('manual')
  })

  it('reorders by dragging', async () => {
    open(viewOf(bracketOf(input(4)), 14))
    await card('Team 1 v Team 4')
    fireEvent.click(tab('Customise'))
    const rows = within(screen.getByRole('list', { name: 'Seeds' })).getAllByRole('listitem')
    const dataTransfer = { effectAllowed: '' }
    fireEvent.dragStart(rows[3], { dataTransfer })
    fireEvent.dragOver(rows[0], { dataTransfer })
    fireEvent.drop(rows[0], { dataTransfer })
    expect(await card('Team 4 v Team 3')).toBeTruthy()
  })

  it('asks before changing the shape once a round is final, not before new scoring', async () => {
    mock.save.mockImplementation((b) => Promise.resolve(viewOf(b, 16)))
    open(viewOf(bracketOf(input(4)), 16))
    await card('Team 1 v Team 4')
    fireEvent.click(tab('Customise'))
    fireEvent.change(screen.getByLabelText('Lineup rule'), { target: { value: 'optimal' } })
    fireEvent.click(button('Save'))
    await waitFor(() => expect(mock.save).toHaveBeenCalledTimes(1))
    expect(mock.save.mock.calls[0][0].format.lineup).toBe('optimal')
    await screen.findByRole('button', { name: 'Saved' })

    fireEvent.click(await screen.findByRole('button', { name: 'Move Team 2 up' }))
    await waitFor(() => expect((button('Save') as HTMLButtonElement).disabled).toBe(false))
    fireEvent.click(button('Save'))
    expect(screen.getByRole('alertdialog')).toBeTruthy()
    expect(mock.save).toHaveBeenCalledTimes(1)
    fireEvent.click(button('Change it anyway'))
    await waitFor(() => expect(mock.save).toHaveBeenCalledTimes(2))
  })

  it('seeds by another rule and builds a points round in a new bracket', async () => {
    mock.seeds.mockResolvedValue(overviewOf().standings.map((s) => ({ ...s, seed: 17 - s.seed })))
    mock.create.mockImplementation((i) => Promise.resolve(viewOf(bracketOf(i, { id: 'B3' }))))
    open(viewOf(bracketOf(input(4))))
    await card('Team 1 v Team 4')
    fireEvent.click(tab('+ New bracket'))
    fireEvent.change(await screen.findByLabelText('Seeded by'), { target: { value: 'allPlay' } })
    await card('Team 13 v Team 12')
    expect(mock.seeds).toHaveBeenCalledWith('allPlay')
    const first = within(screen.getByRole('group', { name: 'Round 1' }))
    fireEvent.click(first.getByRole('button', { name: 'Points' }))
    expect(await screen.findByRole('list', { name: 'Points round 1' })).toBeTruthy()
    fireEvent.change(screen.getByLabelText('Bracket name'), { target: { value: 'Sixteen' } })
    await waitFor(() => expect((button('Save') as HTMLButtonElement).disabled).toBe(false))
    fireEvent.click(button('Save'))
    await waitFor(() => expect(mock.create).toHaveBeenCalled())
    expect(mock.create.mock.calls[0][0]).toMatchObject({
      name: 'Sixteen',
      rosterIds: [16, 15, 14, 13, 12, 11],
      pointsRounds: { 1: 4 },
      weeksPerRound: [1, 1, 1]
    })
  })

  it('sets and removes a result by hand, marks official, and deletes', async () => {
    const view = viewOf(
      bracketOf(input(4), { overrides: [{ matchId: 'main-r1-m2', winner: 3, note: 'Agreed' }] })
    )
    mock.setOverride.mockResolvedValue(view)
    open(view)
    await card('Team 1 v Team 4')
    fireEvent.click(tab('Customise'))
    const first = within(screen.getByRole('group', { name: 'Result: Team 1 v Team 4' }))
    fireEvent.change(first.getByRole('textbox'), { target: { value: 'Forfeit' } })
    fireEvent.click(first.getByRole('button', { name: 'Team 4 wins' }))
    await waitFor(() =>
      expect(mock.setOverride).toHaveBeenCalledWith('B1', 'main-r1-m1', 4, 'Forfeit')
    )
    const second = within(screen.getByRole('group', { name: 'Result: Team 2 v Team 3' }))
    await waitFor(() =>
      expect((second.getByRole('button', { name: 'Remove' }) as HTMLButtonElement).disabled).toBe(
        false
      )
    )
    fireEvent.click(second.getByRole('button', { name: 'Remove' }))
    await waitFor(() =>
      expect(mock.setOverride).toHaveBeenLastCalledWith('B1', 'main-r1-m2', null, '')
    )
    const official = within(screen.getByRole('group', { name: 'Official' }))
    fireEvent.click(official.getByRole('button', { name: 'On' }))
    await waitFor(() => expect(mock.setOfficial).toHaveBeenCalledWith('B1'))
    await waitFor(() =>
      expect((button('Delete bracket') as HTMLButtonElement).disabled).toBe(false)
    )
    fireEvent.click(button('Delete bracket'))
    fireEvent.click(button('Delete it'))
    await waitFor(() => expect(mock.remove).toHaveBeenCalledWith('B1'))
  })

  it('asks before leaving unsaved changes', async () => {
    open(viewOf(bracketOf(input(4)), 14))
    await card('Team 1 v Team 4')
    fireEvent.click(tab('Customise'))
    fireEvent.click(button('Move Team 2 up'))
    fireEvent.click(tab('Sleeper'))
    expect(tab('★ Our playoffs').getAttribute('aria-selected')).toBe('true')
    fireEvent.click(button('Discard them'))
    expect(tab('Sleeper').getAttribute('aria-selected')).toBe('true')
    expect(screen.queryByText('Unsaved changes')).toBeNull()
  })
})

describe('Playoffs: challenge', () => {
  it('sets a challenge up within the allowed modes', async () => {
    const view = viewOf(bracketOf(input(4)))
    mock.challenge.mockResolvedValue(
      contestOf(view, [], { settings: null, allowedModes: ['byRound'] })
    )
    mock.challengeSave.mockImplementation((settings) =>
      Promise.resolve(contestOf(view, [], { settings }))
    )
    open(view)
    await card('Team 1 v Team 4')
    fireEvent.click(tab('Challenge'))
    await screen.findByText('Round by round')
    expect(screen.queryByText('Full bracket')).toBeNull()
    fireEvent.click(button('Higher: Round 2 points'))
    fireEvent.click(
      within(screen.getByRole('group', { name: 'Upset bonus' })).getByRole('button', { name: 'On' })
    )
    fireEvent.click(button('Start the challenge'))
    await waitFor(() =>
      expect(mock.challengeSave).toHaveBeenCalledWith({
        bracketId: 'B1',
        mode: 'byRound',
        roundPoints: [1, 3],
        upsetBonus: true,
        tiebreak: true,
        locks: []
      })
    )
  })

  it('picks a full bracket by clicking teams, and keeps the picks when main refuses', async () => {
    const view = viewOf(bracketOf(input(4)), 14)
    mock.challenge.mockResolvedValue(contestOf(view, []))
    mock.entrySave.mockResolvedValueOnce({
      view: contestOf(view, []),
      problems: [{ code: 'locked', message: 'Round 1 is locked.', matchId: 'main-r1-m1', round: 1 }]
    })
    open(view)
    await card('Team 1 v Team 4')
    fireEvent.click(tab('Challenge'))
    fireEvent.change(await screen.findByLabelText('New entry name'), { target: { value: 'Ana' } })
    fireEvent.click(button('Add entry'))
    expect(screen.getByText(/0 of 3 made/)).toBeTruthy()
    fireEvent.click(button('Pick Team 4'))
    fireEvent.click(button('Pick Team 2'))
    // The final is now between the two teams picked.
    const final = within(screen.getByRole('group', { name: 'Team 4 v Team 2' }))
    fireEvent.click(final.getByRole('button', { name: 'Pick Team 4' }))
    expect(screen.getByText(/3 of 3 made/)).toBeTruthy()
    fireEvent.change(screen.getByLabelText('Tiebreak guess'), { target: { value: '245.5' } })
    fireEvent.click(button('Save picks'))
    await waitFor(() => expect(mock.entrySave).toHaveBeenCalled())
    expect(mock.entrySave.mock.calls[0]).toEqual([
      'B1',
      expect.objectContaining({
        name: 'Ana',
        picks: { 'main-r1-m1': 4, 'main-r1-m2': 2, 'main-r2-m1': 4 },
        tiebreakGuess: 245.5,
        bracketRevision: 1
      })
    ])
    // On the match and in the panel.
    expect(await screen.findAllByText('Round 1 is locked.')).toHaveLength(2)
    expect(button('Save picks')).toBeTruthy()
  })

  it('opens only the next round when picks go round by round', async () => {
    const view = viewOf(bracketOf(input(4)), 16)
    const ana = entryOf({ picks: { 'main-r1-m1': 4, 'main-r1-m2': 2 } })
    mock.challenge.mockResolvedValue(
      contestOf(view, [ana], { settings: settingsOf({ mode: 'byRound' }), lockedRounds: [1] })
    )
    open(view)
    await card('Team 1 v Team 4')
    fireEvent.click(tab('Challenge'))
    fireEvent.click(await screen.findByRole('button', { name: /Ana/ }))
    // Round 1 is locked: marked, not clickable. The final is open.
    expect(within(await card('Team 1 v Team 4')).getByTitle('Wrong pick')).toBeTruthy()
    expect(within(await card('Team 2 v Team 3')).getByTitle('Right pick')).toBeTruthy()
    const final = within(screen.getByRole('group', { name: 'Team 1 v Team 2' }))
    expect(final.getByRole('button', { name: 'Pick Team 2' })).toBeTruthy()
  })

  it('ranks the entries, the house apart, and asks stale ones for new picks', async () => {
    const view = viewOf(bracketOf(input(4)), 17)
    const ana = entryOf({
      picks: { 'main-r1-m1': 1, 'main-r1-m2': 2, 'main-r2-m1': 1 },
      tiebreakGuess: 390
    })
    const bo = entryOf({ id: 'e2', name: 'Bo', picks: { 'main-r1-m1': 4 } })
    const house = entryOf({ id: 'h', name: 'House', house: true, picks: { 'main-r1-m1': 1 } })
    mock.challenge.mockResolvedValue(
      contestOf(view, [bo, house, ana], {
        staleEntries: [entryOf({ id: 'e3', name: 'Cy', bracketRevision: 0 })]
      })
    )
    open(view)
    await screen.findByText('Champion')
    fireEvent.click(tab('Challenge'))
    const board = within(await screen.findByRole('region', { name: 'Leaderboard' }))
    const rows = board.getAllByRole('button', { name: /Ana|Bo|House/ })
    expect(rows.map((r) => [...r.children].map((c) => c.textContent))).toEqual([
      ['1', 'Ana', '4', '3', '4', '390.0'],
      ['–', 'HouseHOUSE', '1', '1', '1', '—'],
      ['2', 'Bo', '0', '0', '0', '—']
    ])
    expect(board.getByText('Needs new picks')).toBeTruthy()
    fireEvent.click(rows[1])
    expect(screen.queryByRole('button', { name: 'Remove' })).toBeNull()
    fireEvent.click(board.getByRole('button', { name: 'Pick again: Cy' }))
    expect(screen.getByRole('region', { name: 'Picks of Cy' })).toBeTruthy()
  })

  it('removes an entry and ends the challenge, each after a question', async () => {
    const view = viewOf(bracketOf(input(4)), 14)
    mock.challenge.mockResolvedValue(contestOf(view, [entryOf()]))
    mock.entryRemove.mockResolvedValue(contestOf(view, []))
    open(view)
    await card('Team 1 v Team 4')
    fireEvent.click(tab('Challenge'))
    fireEvent.click(await screen.findByRole('button', { name: /Ana/ }))
    fireEvent.click(button('Remove'))
    expect(mock.entryRemove).not.toHaveBeenCalled()
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Remove' }))
    await waitFor(() => expect(mock.entryRemove).toHaveBeenCalledWith('B1', 'e1'))
    await waitFor(() => expect((button('End challenge') as HTMLButtonElement).disabled).toBe(false))
    fireEvent.click(button('End challenge'))
    fireEvent.click(button('End it'))
    await waitFor(() => expect(mock.challengeRemove).toHaveBeenCalledWith('B1'))
  })
})

describe('Playoffs: sharing', () => {
  it('copies the bracket, an entry’s picks and the standings', async () => {
    const view = viewOf(bracketOf(input(4)), 14)
    mock.challenge.mockResolvedValue(contestOf(view, [entryOf()]))
    mock.exportCode.mockImplementation((kind) => Promise.resolve(`code-${kind}`))
    open(view)
    await card('Team 1 v Team 4')
    fireEvent.click(button('Copy code'))
    await waitFor(() => expect(writeText).toHaveBeenLastCalledWith('code-bracket'))
    expect(await screen.findByText(/Bracket code copied/)).toBeTruthy()
    fireEvent.click(tab('Challenge'))
    fireEvent.click(await screen.findByRole('button', { name: /Ana/ }))
    fireEvent.click(button('Copy pick code'))
    await waitFor(() => expect(writeText).toHaveBeenLastCalledWith('code-picks'))
    expect(mock.exportCode).toHaveBeenLastCalledWith('picks', 'B1', 'e1')
    fireEvent.click(button('Copy standings'))
    await waitFor(() => expect(writeText).toHaveBeenLastCalledWith('code-standings'))
  })

  it('imports a code, with a late one accepted only on a second click', async () => {
    const view = viewOf(bracketOf(input(4)))
    mock.challenge.mockResolvedValue(contestOf(view, [entryOf()]))
    mock.importCode.mockResolvedValueOnce({
      ok: false,
      reason: 'locked',
      message: 'Round 1 was locked when this code came in.',
      canAcceptLate: true,
      problems: [{ code: 'locked', message: 'Quarter-final 1 is locked.' }]
    })
    mock.importCode.mockResolvedValueOnce({ ok: true, kind: 'picks', bracketId: 'B1' })
    open(view)
    await card('Team 1 v Team 4')
    fireEvent.click(button('Import code'))
    fireEvent.change(screen.getByLabelText('Code'), { target: { value: ' FCP1.abc ' } })
    fireEvent.click(button('Import'))
    expect(await screen.findByText('Round 1 was locked when this code came in.')).toBeTruthy()
    expect(screen.getByText('Quarter-final 1 is locked.')).toBeTruthy()
    fireEvent.click(button('Accept anyway'))
    expect(await screen.findByRole('region', { name: 'Leaderboard' })).toBeTruthy()
    expect(mock.importCode.mock.calls).toEqual([
      ['FCP1.abc', undefined],
      ['FCP1.abc', true]
    ])
  })

  /** Draws the bracket `width` by `height`; returns the element that is captured. */
  function drawnAt(width: number, height: number): HTMLElement {
    const content = screen.getByTestId('bracket-area').firstElementChild as HTMLElement
    content.getBoundingClientRect = () => ({ x: 0, y: 0, width, height }) as DOMRect
    return content
  }

  it('saves the bracket at full size over the whole window when it fits', async () => {
    let during = ''
    mock.saveImage.mockImplementation(() => {
      const area = screen.getByTestId('bracket-area')
      during = `${area.className.includes('fixed inset-0')} ${
        (area.firstElementChild as HTMLElement).style.zoom
      }`
      return Promise.resolve('/tmp/bracket.png')
    })
    open(viewOf(bracketOf(input(4))))
    await card('Team 1 v Team 4')
    drawnAt(600, 300.5)
    fireEvent.click(button('Save image'))
    expect(await screen.findByText('Saved to /tmp/bracket.png')).toBeTruthy()
    expect(mock.saveImage).toHaveBeenCalledWith({ x: 0, y: 0, width: 632, height: 333 })
    expect(during).toBe('true ')
    expect(screen.getByTestId('bracket-area').className).not.toContain('fixed')
  })

  it('shrinks a bracket the window cannot hold, and says how to get larger text', async () => {
    mock.saveImage.mockResolvedValue('/tmp/bracket.png')
    open(viewOf(bracketOf(input(16))))
    await card('Team 1 v Team 16')
    // jsdom's window is 1024 by 768.
    const content = drawnAt(1984, 900)
    fireEvent.click(button('Save image'))
    expect(await screen.findByText(/enlarge the window/)).toBeTruthy()
    expect(mock.saveImage).toHaveBeenCalledWith({ x: 0, y: 0, width: 1024, height: 482 })
    expect(content.style.zoom).toBe('')
  })
})
