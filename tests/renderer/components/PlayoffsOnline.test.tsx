// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { PlayoffsScreen } from '@/screens/PlayoffsScreen'
import { api } from '@/lib/api'
import type { ChallengeEntry } from '@shared/playoffs'
import type { BracketView, ChallengeView, OnlineState } from '@shared/playoffsApi'
import {
  bracketOf,
  contestOf,
  entryOf,
  input,
  memberOf,
  onlineOf,
  overviewOf,
  publishedOf,
  viewOf
} from '../playoffsFixtures'

vi.mock('@/lib/api', () => ({
  api: {
    league: { get: vi.fn() },
    playoffs: {
      overview: vi.fn(),
      bracket: vi.fn(),
      challenge: vi.fn(),
      copy: vi.fn(),
      entrySave: vi.fn(),
      online: {
        state: vi.fn(),
        signInStart: vi.fn(),
        signInCheck: vi.fn(),
        joinClaim: vi.fn(),
        signOut: vi.fn(),
        publish: vi.fn(),
        settings: vi.fn(),
        claimUndo: vi.fn(),
        leagueDelete: vi.fn(),
        discover: vi.fn(),
        importPublished: vi.fn(),
        entrySave: vi.fn(),
        entryLock: vi.fn(),
        sync: vi.fn()
      }
    }
  }
}))
const mock = vi.mocked(api.playoffs)
const online = vi.mocked(api.playoffs.online)
const writeText = vi.fn()

/** What main holds: the methods change it, the screen reads it. */
let state: OnlineState
let view: BracketView
let contest: ChallengeView
const refuse = (code: string, message: string, more = {}): never =>
  ({ ok: false, error: { code, message, ...more } }) as never

const me = memberOf()
const boss = memberOf({ displayName: 'boss', commissioner: true })
const signedIn = (over: Partial<OnlineState> = {}): OnlineState =>
  onlineOf({
    signedIn: true,
    me,
    published: publishedOf(),
    lastSyncAt: new Date().toISOString(),
    members: [me],
    ...over
  })

const button = (name: string | RegExp): HTMLElement => screen.getByRole('button', { name })
const tab = (name: string): HTMLElement => screen.getByRole('tab', { name })
const section = (): Promise<HTMLElement> => screen.findByRole('region', { name: 'Online' })

/** Opens the page on the Challenge panel. */
async function openPage(): Promise<void> {
  render(<PlayoffsScreen dataVersion={0} />)
  await screen.findByRole('button', { name: 'Team 1 v Team 4' })
  fireEvent.click(tab('Challenge'))
  await screen.findByRole('region', { name: 'Leaderboard' })
}

beforeEach(() => {
  vi.resetAllMocks()
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
  state = onlineOf()
  view = viewOf(bracketOf(input(4)), 14)
  contest = contestOf(view, [])
  vi.mocked(api.league.get).mockResolvedValue(null)
  mock.overview.mockResolvedValue(overviewOf())
  mock.bracket.mockImplementation(() => Promise.resolve(view))
  mock.challenge.mockImplementation(() => Promise.resolve(contest))
  online.state.mockImplementation(() => Promise.resolve(state))
  online.discover.mockResolvedValue(refuse('not_published', 'Nothing is published.'))
  online.sync.mockResolvedValue({ ok: true, changed: false })
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

describe('Playoffs online: availability and signing in', () => {
  it('shows nothing online, and asks nothing, when the service is not set up', async () => {
    state = onlineOf({ configured: false })
    await openPage()
    expect(screen.queryByRole('region', { name: 'Online' })).toBeNull()
    expect(online.discover).not.toHaveBeenCalled()
    expect(online.sync).not.toHaveBeenCalled()
  })

  it('signs in with a code in the Sleeper team name', async () => {
    const verification = {
      code: 'FC-4821',
      expiresAt: '2026-12-20T12:15:00Z',
      attemptsLeft: 5,
      teamName: 'Cook Book'
    }
    online.signInStart.mockImplementation(() => {
      state = onlineOf({ verification })
      return Promise.resolve({ ok: true, verification })
    })
    await openPage()
    fireEvent.click(button('Sign in with Sleeper'))
    expect((await screen.findByTestId('sign-in-code')).textContent).toBe('FC-4821')
    const part = within(await section())
    expect(part.getByText(/Replace it with the code, “FC-4821”/)).toBeTruthy()
    expect(part.getByText(/5 tries left/)).toBeTruthy()

    online.signInCheck.mockImplementationOnce(() => {
      state = onlineOf({ verification: { ...verification, attemptsLeft: 4 } })
      return Promise.resolve(
        refuse('code_not_in_team_name', 'The code is not in your team name yet.')
      )
    })
    fireEvent.click(button('Check'))
    expect(await screen.findByText('The code is not in your team name yet.')).toBeTruthy()
    expect(await screen.findByText(/4 tries left/)).toBeTruthy()

    online.signInCheck.mockImplementationOnce(() => {
      state = signedIn({ published: null })
      return Promise.resolve({ ok: true })
    })
    await waitFor(() => expect((button('Check') as HTMLButtonElement).disabled).toBe(false))
    fireEvent.click(button('Check'))
    expect(await screen.findByRole('button', { name: 'Sign out' })).toBeTruthy()
    expect(screen.getByText(/Change your team name back to “Cook Book”/)).toBeTruthy()
  })

  it('offers the join code only where the league allows it, and signs out', async () => {
    await openPage()
    await section()
    expect(screen.queryByRole('button', { name: 'Join' })).toBeNull()
    cleanup()

    state = onlineOf({ published: publishedOf(), joinCodeOnly: true })
    online.joinClaim.mockImplementation(() => {
      state = signedIn()
      return Promise.resolve({ ok: true })
    })
    online.signOut.mockImplementation(() => {
      state = onlineOf()
      return Promise.resolve({ ok: true })
    })
    await openPage()
    fireEvent.change(await screen.findByLabelText('Join code'), { target: { value: ' ABC123 ' } })
    fireEvent.click(button('Join'))
    fireEvent.click(await screen.findByRole('button', { name: 'Sign out' }))
    expect(online.joinClaim).toHaveBeenCalledWith('ABC123')
    expect(await screen.findByRole('button', { name: 'Sign in with Sleeper' })).toBeTruthy()
  })
})

describe('Playoffs online: the commissioner', () => {
  it('publishes, asking first when another bracket has picks', async () => {
    state = signedIn({ me: boss, commissioner: true, published: null })
    online.publish.mockImplementation((replace) => {
      if (!replace) return Promise.resolve(refuse('entries_exist', 'It has picks.'))
      state = signedIn({ me: boss, commissioner: true, joinCode: 'JOIN42' })
      return Promise.resolve({ ok: true })
    })
    await openPage()
    fireEvent.click(await screen.findByRole('button', { name: 'Publish' }))
    const ask = await screen.findByRole('alertdialog')
    expect(ask.textContent).toContain('Publishing “Our playoffs” deletes them.')
    expect(online.publish).toHaveBeenCalledTimes(1)
    fireEvent.click(button('Publish and delete them'))
    expect(await screen.findByText('JOIN42')).toBeTruthy()
    expect(online.publish).toHaveBeenLastCalledWith(true)
    fireEvent.click(button('Copy join code'))
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('JOIN42'))
  })

  it('changes the join code and its mode, undoes a claim and deletes everything', async () => {
    const bo = memberOf({ sleeperUserId: 'u2', displayName: 'bo', method: 'joinCode' })
    state = signedIn({
      me: boss,
      commissioner: true,
      joinCode: 'JOIN42',
      members: [boss, bo],
      published: publishedOf({ needsPublish: true })
    })
    online.settings.mockResolvedValue({ ok: true })
    online.claimUndo.mockResolvedValue({ ok: true })
    online.leagueDelete.mockResolvedValue({ ok: true })
    const ready = (): Promise<void> =>
      waitFor(() =>
        expect((button('Delete online data') as HTMLButtonElement).disabled).toBe(false)
      )
    await openPage()
    expect(await screen.findByRole('button', { name: 'Publish changes' })).toBeTruthy()
    const mode = within(screen.getByRole('group', { name: 'Join by code' }))
    fireEvent.click(mode.getByRole('button', { name: 'On' }))
    await waitFor(() => expect(online.settings).toHaveBeenCalledWith({ joinCodeOnly: true }))
    await ready()
    fireEvent.click(button('New join code'))
    fireEvent.click(button('New code'))
    await waitFor(() => expect(online.settings).toHaveBeenCalledWith({ rotateJoinCode: true }))
    await ready()
    fireEvent.click(button('Undo the claim of bo'))
    expect(online.claimUndo).not.toHaveBeenCalled()
    fireEvent.click(button('Undo the claim'))
    await waitFor(() => expect(online.claimUndo).toHaveBeenCalledWith('u2'))
    await ready()
    fireEvent.click(button('Delete online data'))
    expect(online.leagueDelete).not.toHaveBeenCalled()
    fireEvent.click(button('Delete it'))
    await waitFor(() => expect(online.leagueDelete).toHaveBeenCalled())
  })
})

describe('Playoffs online: a member', () => {
  it('is offered the published bracket, imports it and can only copy it', async () => {
    online.discover.mockImplementation(() => {
      state = onlineOf({ published: publishedOf({ installed: false }) })
      return Promise.resolve({ ok: true, published: publishedOf({ installed: false }) })
    })
    online.importPublished.mockImplementation(() => {
      state = onlineOf({ published: publishedOf() })
      return Promise.resolve({ ok: true, bracketId: 'B1' })
    })
    mock.copy.mockResolvedValue(viewOf(bracketOf(input(4), { id: 'B2' }), 14))
    render(<PlayoffsScreen dataVersion={0} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Import it' }))
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Import it' })).toBeNull())
    expect(online.importPublished).toHaveBeenCalledWith(undefined)

    expect(await screen.findByRole('region', { name: 'Leaderboard' })).toBeTruthy()
    expect(screen.queryByLabelText('New entry name')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Edit settings' })).toBeNull()
    fireEvent.click(tab('Customise'))
    expect(screen.queryByLabelText('Bracket name')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Reset to Sleeper' })).toBeNull()
    fireEvent.click(button('Copy'))
    await waitFor(() => expect(mock.copy).toHaveBeenCalledWith('B1', 'Our playoffs (copy)'))
  })

  it('imports by join code and shows a refusal', async () => {
    online.importPublished.mockResolvedValue(refuse('join_code_invalid', 'No such join code.'))
    await openPage()
    fireEvent.change(await screen.findByLabelText('Join code'), { target: { value: 'NOPE' } })
    fireEvent.click(button('Get bracket'))
    expect(await screen.findByText('No such join code.')).toBeTruthy()
    expect(online.importPublished).toHaveBeenCalledWith('NOPE')
  })

  it('saves and locks picks on the service, warning of missing ones', async () => {
    state = signedIn()
    let saved: ChallengeEntry | null = null
    online.entrySave.mockImplementation((_, entry) => {
      saved = { ...entry, id: 'srv1', origin: 'service' }
      contest = contestOf(view, [saved])
      state = signedIn({
        myEntryId: 'srv1',
        entries: [{ entryId: 'srv1', name: 'ana', sleeperUserId: 'u1', lockedRounds: [] }]
      })
      return Promise.resolve({ ok: true })
    })
    online.entryLock.mockImplementation(() => {
      const locked = { ...saved!, lockedRounds: { 1: '2026-12-20T00:00:00Z' } }
      contest = contestOf(view, [locked])
      state = signedIn({
        myEntryId: 'srv1',
        entries: [{ entryId: 'srv1', name: 'ana', sleeperUserId: 'u1', lockedRounds: [1, 2] }]
      })
      return Promise.resolve({ ok: true })
    })
    await openPage()
    fireEvent.click(await screen.findByRole('button', { name: 'Make my picks' }))
    fireEvent.click(button('Pick Team 4'))
    fireEvent.click(button('Save online'))
    await waitFor(() =>
      expect(online.entrySave).toHaveBeenCalledWith(
        'B1',
        expect.objectContaining({ sleeperUserId: 'u1', name: 'ana', picks: { 'main-r1-m1': 4 } })
      )
    )
    expect(mock.entrySave).not.toHaveBeenCalled()

    fireEvent.click(await screen.findByRole('button', { name: 'Lock picks' }))
    expect(screen.getByRole('alertdialog').textContent).toContain(
      'Missing: 2 of 3 picks and the tiebreak guess.'
    )
    expect(online.entryLock).not.toHaveBeenCalled()
    fireEvent.click(button('Lock them'))
    await waitFor(() => expect(online.entryLock).toHaveBeenCalledWith('B1', 1))
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Pick Team 2' })).toBeNull())
    const members = within(screen.getByRole('list', { name: 'Members' }))
    expect(members.getByText('Locked')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Lock picks' })).toBeNull()
  })

  it('keeps the picks on screen when the service refuses them', async () => {
    state = signedIn()
    online.entrySave.mockResolvedValue(
      refuse('invalid_picks', 'These picks do not fit.', {
        problems: [{ code: 'notInMatch', message: 'Not in this match.', matchId: 'main-r1-m1' }]
      })
    )
    await openPage()
    fireEvent.click(await screen.findByRole('button', { name: 'Make my picks' }))
    fireEvent.click(button('Pick Team 4'))
    fireEvent.click(button('Save online'))
    // On the match and in the panel.
    expect(await screen.findAllByText('Not in this match.')).toHaveLength(2)
    expect(button('Save online')).toBeTruthy()
  })

  it('shows who has locked before their picks can be seen', async () => {
    const bo = memberOf({ sleeperUserId: 'u2', displayName: 'bo' })
    const cy = memberOf({ sleeperUserId: 'u3', displayName: 'cy' })
    contest = contestOf(view, [entryOf({ id: 'e2', name: 'bo', sleeperUserId: 'u2' })])
    state = signedIn({
      members: [me, bo, cy],
      entries: [{ entryId: 'e2', name: 'bo', sleeperUserId: 'u2', lockedRounds: [1] }]
    })
    await openPage()
    const members = within(await screen.findByRole('list', { name: 'Members' }))
    expect(members.getAllByRole('listitem').map((li) => li.textContent)).toEqual([
      'anaYOUNo picks yet',
      'boLocked',
      'cyNo picks yet'
    ])
    fireEvent.click(within(screen.getByRole('region', { name: 'Leaderboard' })).getByText('bo'))
    expect(screen.getByText(/stay hidden until their round locks/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Remove' })).toBeNull()
    expect(screen.queryByRole('button', { name: /^Pick Team/ })).toBeNull()
  })

  it('drops picks being made when a sync brings a changed bracket', async () => {
    state = signedIn()
    await openPage()
    fireEvent.click(await screen.findByRole('button', { name: 'Make my picks' }))
    view = viewOf({ ...view.bracket, revision: 2 }, 14)
    contest = contestOf(view, [])
    online.sync.mockResolvedValue({ ok: true, changed: true })
    fireEvent.click(button('Sync now'))
    expect(await screen.findByText(/The bracket changed/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Save online' })).toBeNull()
  })
})

describe('Playoffs online: staying in sync', () => {
  const pass = (ms: number): Promise<void> =>
    act(async () => {
      await vi.advanceTimersByTimeAsync(ms)
    })

  it('syncs on opening and every 60 seconds while visible, and stops on leaving', async () => {
    vi.useFakeTimers()
    state = signedIn()
    const page = render(<PlayoffsScreen dataVersion={0} />)
    await pass(0)
    expect(online.sync).toHaveBeenCalledTimes(1)
    const reads = mock.bracket.mock.calls.length
    await pass(59_000)
    expect(online.sync).toHaveBeenCalledTimes(1)
    await pass(1_000)
    expect(online.sync).toHaveBeenCalledTimes(2)
    // Nothing changed: only the state is read again.
    expect(mock.bracket).toHaveBeenCalledTimes(reads)

    online.sync.mockResolvedValue({ ok: true, changed: true })
    await pass(60_000)
    expect(mock.bracket).toHaveBeenCalledTimes(reads + 1)

    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' })
    await pass(180_000)
    expect(online.sync).toHaveBeenCalledTimes(3)
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'))
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(online.sync).toHaveBeenCalledTimes(4)

    page.unmount()
    await pass(300_000)
    expect(online.sync).toHaveBeenCalledTimes(4)
  })

  it('reads the picks again when a round locks, though nothing else changed', async () => {
    vi.useFakeTimers()
    state = signedIn({ rounds: [{ round: 1, at: '', locked: false }] })
    render(<PlayoffsScreen dataVersion={0} />)
    await pass(0)
    const reads = mock.bracket.mock.calls.length
    state = signedIn({ rounds: [{ round: 1, at: '', locked: true }] })
    await pass(60_000)
    expect(mock.bracket).toHaveBeenCalledTimes(reads + 1)
  })

  it('says it is offline and how old the data is, and recovers', async () => {
    const lastSyncAt = new Date(Date.now() - 2 * 3_600_000).toISOString()
    state = signedIn({
      lastSyncAt,
      lastError: { code: 'unreachable', message: 'The online service cannot be reached.' }
    })
    online.sync.mockResolvedValue(refuse('unreachable', 'The online service cannot be reached.'))
    await openPage()
    expect(await screen.findByText('Offline, showing data from 2 h ago')).toBeTruthy()
    expect(screen.getByText('Offline')).toBeTruthy()
    state = signedIn()
    online.sync.mockResolvedValue({ ok: true, changed: false })
    fireEvent.click(button('Sync now'))
    expect(await screen.findByText('Synced just now')).toBeTruthy()
  })

  it('says when the app is too old, and stops asking', async () => {
    vi.useFakeTimers()
    state = signedIn({
      lastError: { code: 'update_required', message: 'Update the app.' }
    })
    render(<PlayoffsScreen dataVersion={0} />)
    await pass(0)
    expect(screen.getByText('Update required')).toBeTruthy()
    await pass(120_000)
    expect(online.sync).not.toHaveBeenCalled()
  })
})
