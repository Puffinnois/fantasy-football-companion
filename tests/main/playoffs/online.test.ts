import { beforeEach, describe, expect, it } from 'vitest'
import { safeStorageKeys } from '@main/analyst/keys'
import { getSetting, setSetting } from '@main/db/repos/settings'
import { SETTING_PLAYOFFS_SERVICE, serviceAddress } from '@main/playoffs/onlineStore'
import { swapSeeds } from '@main/playoffs/generate'
import type { Bracket, ChallengeEntry } from '@shared/playoffs'
import type { OnlineResult } from '@shared/playoffsApi'
import { allIn, entry, four, KICKOFF, LEAGUE } from './appFixture'
import {
  ADDRESS,
  ANN,
  COMMISSIONER,
  computer,
  fakeKeys,
  FakeService,
  JOIN_CODE,
  type Computer
} from './onlineFixture'

const BEFORE = '2026-12-16T12:00:00.000Z'
const AFTER = '2026-12-18T12:00:00.000Z'

let service: FakeService
let cam: Computer
let ann: Computer

beforeEach(() => {
  service = new FakeService({ now: BEFORE })
  cam = computer(service, COMMISSIONER)
  ann = computer(service, ANN)
})

async function fine<T>(result: Promise<OnlineResult<T>>): Promise<T> {
  const answer = await result
  expect(answer).toMatchObject({ ok: true })
  return answer as T
}
const codeOf = async (result: Promise<OnlineResult>): Promise<string | null> => {
  const answer = await result
  return answer.ok ? null : answer.error.code
}

async function signIn({ online }: Computer): Promise<void> {
  await fine(online.signInStart())
  await fine(online.signInCheck())
}

/** Cam's official four-team bracket with a challenge. */
function official(mode: 'full' | 'byRound' = 'byRound'): Bracket {
  const { bracket } = cam.app.create(four())
  cam.app.setOfficial(bracket.id)
  cam.app.challengeSave({
    bracketId: bracket.id,
    mode,
    roundPoints: [1, 2],
    upsetBonus: false,
    tiebreak: true,
    locks: []
  })
  return bracket
}

/** Published by Cam, and on Ann's computer with Ann signed in. */
async function shared(): Promise<Bracket> {
  const bracket = official()
  await signIn(cam)
  await fine(cam.online.publish())
  await signIn(ann)
  await fine(ann.online.importPublished())
  return bracket
}

const picksFor = (bracket: Bracket, ...teams: number[]): Record<string, number> =>
  Object.fromEntries(teams.map((t, i) => [bracket.matches[i].id, t]))
const names = (c: Computer, id: string): string[] =>
  c.app.challenge(id).entries.flatMap((e) => (e.house ? [] : e.name))

describe('settings', () => {
  it('needs an address, and a safe one', () => {
    const { db } = computer(service, ANN, { address: null })
    expect(serviceAddress(db)).toBeNull()
    expect(serviceAddress(db, 'https://default.example')).toBe('https://default.example')
    for (const [value, address] of [
      ['https://a.test/x/', 'https://a.test/x'],
      ['http://localhost:8787', 'http://localhost:8787'],
      ['http://a.test', null],
      ['nonsense', null],
      ['', null]
    ] as const) {
      setSetting(db, SETTING_PLAYOFFS_SERVICE, value)
      expect(serviceAddress(db)).toBe(address)
    }
  })

  it('reports "not configured" everywhere without one, and asks nobody', async () => {
    const { online } = computer(service, ANN, { address: null })
    expect(online.state(null)).toMatchObject({
      configured: false,
      signedIn: false,
      published: null
    })
    const calls = [
      online.signInStart(),
      online.signInCheck(),
      online.joinClaim(JOIN_CODE),
      online.signOut(),
      online.publish(),
      online.settings({}),
      online.claimUndo('1'),
      online.leagueDelete(),
      online.discover(),
      online.importPublished(),
      online.entrySave('b', entry()),
      online.entryLock('b', 1),
      online.sync()
    ]
    for (const call of calls) expect(await codeOf(call)).toBe('not_configured')
    expect(service.requests).toEqual([])
  })

  it('needs a league', async () => {
    const { online } = computer(service, ANN, { leagueId: () => null })
    expect(online.state(null)).toMatchObject({ configured: true, signedIn: false })
    expect(await codeOf(online.sync())).toBe('no_league')
  })
})

describe('signing in', () => {
  it('shows the code, then keeps the token encrypted and away from the screen', async () => {
    const { verification } = await fine(ann.online.signInStart())
    expect(verification).toEqual({
      code: 'FC-4821',
      expiresAt: '2026-12-16T12:30:00.000Z',
      attemptsLeft: 15,
      teamName: 'Aces'
    })
    expect(service.last('POST /verify/start')?.body).toEqual({
      leagueId: LEAGUE,
      sleeperUserId: ANN
    })
    expect(ann.online.state(null)).toMatchObject({ signedIn: false, verification })

    await fine(ann.online.signInCheck())
    const state = ann.online.state(null)
    expect(state).toMatchObject({
      signedIn: true,
      commissioner: false,
      me: { displayName: 'Ann', method: 'sleeper' },
      verification: null
    })
    const stored = ann.db.prepare('SELECT value FROM app_settings').all() as { value: string }[]
    expect(JSON.stringify([state, stored])).not.toContain('fct_')
    expect(JSON.stringify([verification, state, stored])).not.toContain('fcv_')
    expect(service.last('GET /state')?.headers.get('authorization')).toMatch(/^Bearer fct_12/)
  })

  it('stores the token through safeStorage', async () => {
    const texts: string[] = []
    const keys = safeStorageKeys({
      isEncryptionAvailable: () => true,
      encryptString: (text) => {
        texts.push(text)
        return Buffer.from(`sealed ${texts.length}`)
      },
      decryptString: (cipher) => texts[Number(cipher.toString().slice('sealed '.length)) - 1]
    })
    const c = computer(service, ANN, { keys })
    await signIn(c)
    expect(texts).toEqual([expect.stringMatching(/^fct_/)])
    const row = JSON.parse(getSetting(c.db, `playoffs_online_sign_in:${LEAGUE}`)!)
    expect(Buffer.from(row.cipher, 'base64').toString()).toBe('sealed 1')
    expect(c.online.state(null).signedIn).toBe(true)
  })

  it('does not start without a place for the token, or without knowing the user', async () => {
    const bare = computer(service, ANN, { keys: fakeKeys(false) })
    expect(await codeOf(bare.online.signInStart())).toBe('no_key_store')
    expect(await codeOf(bare.online.joinClaim(JOIN_CODE))).toBe('no_key_store')
    expect(await codeOf(computer(service, '').online.signInStart())).toBe('no_user')
    expect(service.requests).toEqual([])
  })

  it('counts the tries, and drops a code that is used up or expired', async () => {
    expect(await codeOf(ann.online.signInCheck())).toBe('no_verification')
    await ann.online.signInStart()
    const refuse = (
      code: 'code_not_in_team_name' | 'too_many_attempts',
      details?: object
    ): void => {
      service.refuse['POST /verify/check'] = { status: 403, code, details }
    }
    refuse('code_not_in_team_name', { attemptsLeft: 14, teamName: 'Aces' })
    expect(await ann.online.signInCheck()).toMatchObject({
      ok: false,
      error: { code: 'code_not_in_team_name', attemptsLeft: 14 }
    })
    expect(ann.online.state(null).verification?.attemptsLeft).toBe(14)
    refuse('too_many_attempts')
    expect(await codeOf(ann.online.signInCheck())).toBe('too_many_attempts')
    expect(ann.online.state(null).verification).toBeNull()

    await ann.online.signInStart()
    service.clock.now = AFTER
    expect(ann.online.state(null).verification).toBeNull()
    expect(await codeOf(ann.online.signInCheck())).toBe('no_verification')
  })

  it('claims a member with the join code where the commissioner allows it', async () => {
    official()
    await signIn(cam)
    await fine(cam.online.publish())
    expect(await codeOf(ann.online.joinClaim(JOIN_CODE))).toBe('join_code_disabled')
    await fine(cam.online.settings({ joinCodeOnly: true }))
    expect(await codeOf(ann.online.joinClaim('WRONG'))).toBe('join_code_invalid')
    expect(await codeOf(ann.online.joinClaim(' '))).toBe('join_code_invalid')
    await fine(ann.online.joinClaim(` ${JOIN_CODE} `))
    expect(ann.online.state(null)).toMatchObject({
      signedIn: true,
      commissioner: false,
      joinCodeOnly: true,
      me: { method: 'joinCode' }
    })
  })

  it('never makes a commissioner out of a join code', async () => {
    official()
    await signIn(cam)
    await cam.online.publish()
    await cam.online.settings({ joinCodeOnly: true })
    const second = computer(service, COMMISSIONER)
    await fine(second.online.joinClaim(JOIN_CODE))
    expect(second.online.state(null)).toMatchObject({ signedIn: true, commissioner: false })
  })

  it('signs out here even when the service is down', async () => {
    await signIn(ann)
    service.down = true
    await fine(ann.online.signOut())
    expect(ann.online.state(null)).toMatchObject({ signedIn: false, me: null })
    expect(await codeOf(ann.online.sync())).toBe('not_signed_in')
  })

  it('drops a token the service does not know any more', async () => {
    await signIn(ann)
    service.signOutAll()
    expect(await codeOf(ann.online.sync())).toBe('unauthorized')
    expect(ann.online.state(null)).toMatchObject({
      signedIn: false,
      lastError: { code: 'unauthorized' }
    })
  })

  it('never sends a token to another service', async () => {
    await signIn(ann)
    setSetting(ann.db, SETTING_PLAYOFFS_SERVICE, 'https://other.test')
    expect(ann.online.state(null).signedIn).toBe(false)
    setSetting(ann.db, SETTING_PLAYOFFS_SERVICE, ADDRESS)
    expect(ann.online.state(null).signedIn).toBe(true)
  })
})

describe('publishing', () => {
  it('sends the official bracket with its challenge and lock times', async () => {
    const bracket = official()
    expect(await codeOf(cam.online.publish())).toBe('not_signed_in')
    await signIn(cam)
    await fine(cam.online.publish())
    expect(service.published).toMatchObject({
      leagueId: LEAGUE,
      bracket: { id: bracket.id, official: true },
      challenge: {
        mode: 'byRound',
        locks: [
          { round: 1, at: KICKOFF[15] },
          { round: 2, at: KICKOFF[16] }
        ]
      }
    })
    const row = cam.db.prepare('SELECT published_id FROM brackets WHERE id = ?').get(bracket.id)
    expect(row).toEqual({ published_id: 'pub-1' })
    expect(cam.online.state(bracket.id)).toMatchObject({
      commissioner: true,
      joinCode: JOIN_CODE,
      rounds: [{ round: 1, locked: false }, { round: 2 }],
      lastSyncAt: BEFORE,
      published: { isThis: true, installed: true, needsPublish: false, revision: 1 }
    })
    expect(cam.online.state('other').published?.isThis).toBe(false)
  })

  it('tells when the bracket or its challenge has changed since', async () => {
    const bracket = official()
    await signIn(cam)
    await cam.online.publish()
    const needs = (): boolean | undefined => cam.online.state(null).published?.needsPublish
    cam.app.challengeSave({ ...cam.app.challenge(bracket.id).settings!, upsetBonus: true })
    expect(needs()).toBe(true)
    await fine(cam.online.publish())
    expect(needs()).toBe(false)
    cam.app.setOverride(bracket.id, bracket.matches[0].id, 4, '')
    expect(needs()).toBe(true)
    // Nothing the service says undoes the commissioner's own work.
    await fine(cam.online.sync())
    expect(cam.app.bracket(bracket.id).bracket.overrides).toHaveLength(1)
  })

  it('needs an official bracket, the commissioner and known kickoffs', async () => {
    await signIn(cam)
    expect(await codeOf(cam.online.publish())).toBe('no_official')
    const { bracket } = ann.app.create(four())
    ann.app.setOfficial(bracket.id)
    await signIn(ann)
    expect(await codeOf(ann.online.publish())).toBe('not_commissioner')

    official()
    cam.db.exec('DELETE FROM games')
    cam.online.invalidate()
    cam.db.exec("UPDATE challenges SET locks_json = '[]'")
    expect(await codeOf(cam.online.publish())).toBe('no_schedule')
  })

  it('asks before another bracket deletes the picks', async () => {
    const first = await shared()
    await fine(ann.online.entrySave(first.id, entry({ picks: picksFor(first, 1) })))
    await cam.online.sync()
    expect(names(cam, first.id)).toEqual(['Ann'])
    const { bracket } = cam.app.create(allIn())
    cam.app.setOfficial(bracket.id)
    expect(cam.online.state(null).published?.needsPublish).toBe(true)
    expect(await codeOf(cam.online.publish())).toBe('entries_exist')
    await fine(cam.online.publish(true))
    expect(names(cam, first.id)).toEqual([])
    expect(cam.online.state(bracket.id).published?.isThis).toBe(true)

    await fine(ann.online.sync())
    expect(names(ann, first.id)).toEqual([])
    expect(ann.online.state(first.id)).toMatchObject({
      published: { bracketId: bracket.id, isThis: false, installed: false },
      myEntryId: null
    })
  })

  it('changes the join code, undoes a claim and deletes the league', async () => {
    const bracket = official()
    await signIn(cam)
    await cam.online.publish()
    service.refuse['GET /state'] = { status: 500, code: 'internal' }
    await fine(cam.online.settings({ rotateJoinCode: true }))
    expect(cam.online.state(null).joinCode).toBe('WXYZ-6789')
    await fine(cam.online.claimUndo(ANN))
    expect(service.last('POST /claims/undo')?.body).toEqual({
      sleeperUserId: ANN,
      keepEntry: false
    })
    await fine(cam.online.leagueDelete())
    expect(service.last('DELETE /league')?.query.get('leagueId')).toBe(LEAGUE)
    expect(cam.online.state(bracket.id)).toMatchObject({
      signedIn: false,
      published: null,
      joinCode: null
    })
    expect(cam.app.bracket(bracket.id).bracket.official).toBe(true)
  })
})

describe('finding and importing', () => {
  it('needs no sign-in', async () => {
    expect(await codeOf(ann.online.discover())).toBe('not_published')
    const bracket = official()
    await signIn(cam)
    await cam.online.publish()
    const { published } = await fine(ann.online.discover())
    expect(published).toMatchObject({ bracketId: bracket.id, name: 'Four', installed: false })
    expect(await fine(ann.online.importPublished(JOIN_CODE))).toMatchObject({
      bracketId: bracket.id
    })
    expect(ann.app.bracket(bracket.id).bracket).toEqual({ ...bracket, official: false })
    expect(ann.app.challenge(bracket.id).settings).toEqual(cam.app.challenge(bracket.id).settings)
    expect(ann.online.state(bracket.id).published).toMatchObject({ isThis: true, installed: true })
  })

  it('refuses a bracket of another league or one that cannot be read', async () => {
    const bracket = official()
    await signIn(cam)
    await cam.online.publish()
    const good = service.published!
    service.published = { ...good, leagueId: 'L2', bracket: { ...good.bracket, leagueId: 'L2' } }
    expect(await codeOf(ann.online.importPublished(JOIN_CODE))).toBe('other_league')
    service.published = { ...good, bracket: { ...good.bracket, rounds: 'x' as never } }
    expect(await codeOf(ann.online.importPublished())).toBe('bad_response')
    service.published = {
      ...good,
      bracket: { ...bracket, entrants: [{ rosterId: 77, seed: 1 }, ...bracket.entrants.slice(1)] }
    }
    expect(await codeOf(ann.online.importPublished())).toBe('invalid_bracket')
    expect(ann.app.overview().brackets).toHaveLength(1)
  })

  it('does not overwrite a copy from a code that was changed here', async () => {
    const bracket = official()
    await signIn(cam)
    await cam.online.publish()
    await ann.app.importCode(await cam.app.exportCode('bracket', bracket.id))
    await ann.online.discover()
    expect(ann.online.state(null).published?.installed).toBe(true)
    ann.app.save(swapSeeds(bracket, 1, 2))
    expect(ann.online.state(null).published?.installed).toBe(false)
    expect(await codeOf(ann.online.importPublished())).toBe('local_newer')
    expect(ann.app.bracket(bracket.id).bracket.revision).toBe(2)
  })

  it('drops an answer that comes after the league was changed', async () => {
    let league: string | null = LEAGUE
    const moving = computer(service, ANN, { leagueId: () => league })
    service.during = () => {
      league = 'L2'
    }
    expect(await codeOf(moving.online.signInStart())).toBe('league_changed')
  })
})

describe('picks', () => {
  it('saves a draft and locks it, for the leaderboard of every member', async () => {
    const bracket = await shared()
    const draft = entry({ id: 'draft', picks: picksFor(bracket, 1, 3), tiebreakGuess: 90 })
    await fine(ann.online.entrySave(bracket.id, draft))
    expect(service.last('PUT /entry')?.body).toEqual({
      bracketRevision: 1,
      picks: draft.picks,
      roundPicks: {},
      tiebreakGuess: 90
    })
    const [mine] = ann.app.challenge(bracket.id).entries
    expect(mine).toMatchObject({ id: 'entry-12', origin: 'service', picks: draft.picks })
    expect(ann.online.state(bracket.id).myEntryId).toBe(mine.id)

    await fine(ann.online.entryLock(bracket.id, 1))
    expect(ann.online.state(bracket.id).entries).toEqual([
      { entryId: 'entry-12', name: 'Ann', sleeperUserId: ANN, lockedRounds: [1] }
    ])
    // Cam sees that Ann has locked, not what, until the round's own lock.
    expect(await fine(cam.online.sync())).toMatchObject({ changed: true })
    expect(cam.online.state(bracket.id).entries[0].lockedRounds).toEqual([1])
    expect(cam.app.challenge(bracket.id).entries[0]).toMatchObject({ name: 'Ann', picks: {} })
    service.locked = [1]
    service.revision++
    await cam.online.sync()
    expect(cam.app.challenge(bracket.id).entries[0].picks).toEqual(draft.picks)
  })

  it('passes a locked round on and stores nothing', async () => {
    const bracket = await shared()
    service.refuse['PUT /entry'] = { status: 409, code: 'round_locked', details: { rounds: [1] } }
    expect(
      await ann.online.entrySave(bracket.id, entry({ picks: picksFor(bracket, 1) }))
    ).toMatchObject({ ok: false, error: { code: 'round_locked', rounds: [1] } })
    expect(names(ann, bracket.id)).toEqual([])
    service.refuse = {}
    expect(await codeOf(ann.online.entryLock(bracket.id, 1))).toBe('entry_not_found')
  })

  it('refuses picks that do not fit before sending them', async () => {
    const bracket = await shared()
    const wrong = entry({ picks: picksFor(bracket, 2) })
    expect(await ann.online.entrySave(bracket.id, wrong)).toMatchObject({
      error: { code: 'invalid_picks', problems: [{ code: 'notInMatch', round: 1 }] }
    })
    const other = entry({ sleeperUserId: '99' })
    expect(await codeOf(ann.online.entrySave(bracket.id, other))).toBe('not_your_entry')
    const { id } = ann.app.create(four()).bracket
    expect(await codeOf(ann.online.entrySave(id, entry()))).toBe('other_bracket')
    expect(service.last('PUT /entry')).toBeUndefined()
  })

  it('needs the bracket here', async () => {
    const bracket = official()
    await signIn(cam)
    await cam.online.publish()
    await signIn(ann)
    expect(await codeOf(ann.online.entrySave(bracket.id, entry()))).toBe('not_installed')
  })

  it('brings the new bracket when the picks were for the old one', async () => {
    const bracket = await shared()
    await ann.online.entrySave(bracket.id, entry({ picks: picksFor(bracket, 1) }))
    cam.app.save(swapSeeds(bracket, 1, 2))
    await fine(cam.online.publish())
    const again = entry({ picks: picksFor(bracket, 1) })
    expect(await codeOf(ann.online.entrySave(bracket.id, again))).toBe('stale_bracket')
    const view = ann.app.challenge(bracket.id)
    expect(ann.app.bracket(bracket.id).bracket.revision).toBe(2)
    expect(view.staleEntries.map((e) => e.name)).toEqual(['Ann'])
    const fresh = entry({ picks: picksFor(bracket, 2), bracketRevision: 2 })
    await fine(ann.online.entrySave(bracket.id, fresh))
    expect(ann.app.challenge(bracket.id).staleEntries).toEqual([])
  })
})

describe('sync', () => {
  it('asks for changes since the last answer', async () => {
    await shared()
    await ann.online.sync()
    service.clock.now = '2026-12-16T13:00:00.000Z'
    expect(await fine(ann.online.sync())).toMatchObject({ changed: false })
    expect(service.last('GET /state')?.query.get('since')).toBe(String(service.revision))
    expect(ann.online.state(null).lastSyncAt).toBe(service.clock.now)
  })

  it('asks once for two calls at the same time', async () => {
    await shared()
    const before = service.requests.length
    const [a, b] = await Promise.all([ann.online.sync(), ann.online.sync()])
    expect(a).toBe(b)
    expect(service.requests).toHaveLength(before + 1)
  })

  it('keeps the last state when the service is unreachable, with its age', async () => {
    const bracket = await shared()
    await ann.online.entrySave(bracket.id, entry({ picks: picksFor(bracket, 1) }))
    service.down = true
    service.clock.now = AFTER
    expect(await codeOf(ann.online.sync())).toBe('unreachable')
    const state = ann.online.state(bracket.id)
    expect(state).toMatchObject({
      signedIn: true,
      lastSyncAt: BEFORE,
      lastError: { code: 'unreachable' },
      published: { isThis: true }
    })
    // Its lock time has passed meanwhile, whether or not the service can say so.
    expect(state.rounds.map((r) => r.locked)).toEqual([true, false])
    expect(names(ann, bracket.id)).toEqual(['Ann'])
    service.down = false
    await fine(ann.online.sync())
    expect(ann.online.state(null).lastError).toBeNull()
  })

  it('reports that the app is too old', async () => {
    await shared()
    service.refuse['GET /state'] = { status: 426, code: 'update_required' }
    expect(await codeOf(ann.online.sync())).toBe('update_required')
    expect(ann.online.state(null)).toMatchObject({
      signedIn: true,
      lastError: { code: 'update_required' }
    })
  })

  it('follows the published bracket, and leaves entries typed in here alone', async () => {
    const bracket = await shared()
    ann.app.entrySave(bracket.id, entry({ id: 'dad', name: 'Dad' }))
    ann.app.entrySave(bracket.id, entry({ id: 'old', name: 'Old Ann', sleeperUserId: ANN }))
    service.put(service.blank(ANN))
    cam.app.setOverride(bracket.id, bracket.matches[0].id, 4, 'forfeit')
    await cam.online.publish()
    await fine(ann.online.sync())
    expect(ann.app.bracket(bracket.id).bracket.overrides).toHaveLength(1)
    expect(names(ann, bracket.id).sort()).toEqual(['Ann', 'Dad'])
    // An entry deleted on the service goes here too.
    service.entries = []
    service.revision++
    await ann.online.sync()
    expect(names(ann, bracket.id)).toEqual(['Dad'])
  })

  it('brings the commissioner’s second computer up to a newer revision', async () => {
    const bracket = official()
    await signIn(cam)
    await cam.online.publish()
    const second = computer(service, COMMISSIONER)
    await signIn(second)
    await fine(second.online.importPublished())
    cam.app.save(swapSeeds(bracket, 1, 2))
    await cam.online.publish()
    await fine(second.online.sync())
    expect(second.app.bracket(bracket.id).bracket.revision).toBe(2)
  })

  it('does not trust what an entry says about itself', async () => {
    const bracket = await shared()
    const sly: ChallengeEntry = {
      ...service.blank('13'),
      origin: 'local',
      house: true,
      lateAccepted: true
    }
    service.put(sly)
    await ann.online.sync()
    expect(ann.app.challenge(bracket.id).entries[0]).toMatchObject({
      origin: 'service',
      house: false,
      lateAccepted: false
    })
    service.put({ ...sly, name: 5 as never })
    expect(await codeOf(ann.online.sync())).toBe('bad_response')
    expect(names(ann, bracket.id)).toEqual(['Ann'])
  })

  it('has nothing to show before the first publication', async () => {
    await signIn(ann)
    expect(await fine(ann.online.sync())).toMatchObject({ changed: false })
    expect(ann.online.state(null)).toMatchObject({ published: null, lastError: null })
  })
})
