import { describe, expect, it } from 'vitest'
import type { MeResponse, StartVerificationResponse, TokenResponse } from '../src/api'
import { ANN, BOB, COMMISSIONER, harness, LEAGUE, picksBody } from './harness'
import { testEnv } from './setup'

const start = (h: ReturnType<typeof harness>, sleeperUserId = ANN, leagueId = LEAGUE) =>
  h.call<StartVerificationResponse>('POST', '/verify/start', { body: { leagueId, sleeperUserId } })
const check = (h: ReturnType<typeof harness>, verificationId: string) =>
  h.call<TokenResponse>('POST', '/verify/check', { body: { verificationId } })
const claim = (h: ReturnType<typeof harness>, joinCode: string, sleeperUserId = ANN) =>
  h.call<TokenResponse>('POST', '/claims', { body: { joinCode, sleeperUserId } })

describe('proof through Sleeper', () => {
  it('gives a token once the code is in the team name', async () => {
    const h = harness()
    const started = await start(h)
    expect(started.body.code).toMatch(/^FC-\d{4}$/)
    expect(started.body.teamName).toBe("Ann's team")

    const early = await check(h, started.body.verificationId)
    expect([early.status, early.code]).toEqual([403, 'code_not_in_team_name'])
    expect(early.details?.attemptsLeft).toBe(14)

    h.sleeper.find(ANN).teamName = `Ann's ${started.body.code.toLowerCase()} team`
    const done = await check(h, started.body.verificationId)
    expect(done.status).toBe(200)
    expect(done.body.member).toEqual({
      sleeperUserId: ANN,
      displayName: 'Ann',
      teamName: "Ann's team",
      commissioner: false,
      method: 'sleeper'
    })
    const me = await h.call<MeResponse>('GET', '/me', { token: done.body.token })
    expect(me.body).toMatchObject({
      leagueId: LEAGUE,
      season: 2026,
      member: { displayName: 'Ann' }
    })

    // The verification is used up, although the code is still showing.
    expect((await check(h, started.body.verificationId)).code).toBe('verification_not_found')
  })

  it('stores hashes, never the token or the verification id', async () => {
    const h = harness()
    const started = await start(h)
    h.sleeper.find(ANN).teamName = started.body.code
    const { token } = (await check(h, started.body.verificationId)).body
    const rows = await testEnv.DB.batch([
      testEnv.DB.prepare('SELECT * FROM tokens'),
      testEnv.DB.prepare('SELECT * FROM verifications'),
      testEnv.DB.prepare('SELECT * FROM members')
    ])
    const dump = JSON.stringify(rows.map((r) => r.results))
    expect(dump).toContain(ANN)
    expect(dump).not.toContain(token)
    expect(dump).not.toContain(started.body.verificationId)
    expect(dump).not.toContain('203.0.113.7')
  })

  it('does not let a second start use the code the member is showing', async () => {
    const h = harness()
    const mine = await start(h)
    h.sleeper.find(ANN).teamName = mine.body.code
    const stranger = await start(h)
    expect(stranger.body.code).not.toBe(mine.body.code)
    expect((await check(h, stranger.body.verificationId)).code).toBe('code_not_in_team_name')
  })

  it('wants the whole code', async () => {
    const h = harness()
    const started = await start(h)
    h.sleeper.find(ANN).teamName = `${started.body.code}7`
    expect((await check(h, started.body.verificationId)).code).toBe('code_not_in_team_name')
  })

  it('refuses non-members, unknown leagues and finished seasons', async () => {
    const h = harness()
    expect((await start(h, '99')).code).toBe('not_in_league')
    expect((await start(h, ANN, '3000')).code).toBe('league_not_found')
    h.sleeper.leagues.set('3000', { leagueId: '3000', season: 2024 })
    expect((await start(h, ANN, '3000')).code).toBe('season_over')
    expect((await start(h, 'ann')).code).toBe('invalid_request')
  })

  it('refuses a member who left between start and check', async () => {
    const h = harness()
    const started = await start(h)
    h.sleeper.users.set(LEAGUE, [h.sleeper.find(COMMISSIONER)])
    expect((await check(h, started.body.verificationId)).code).toBe('not_in_league')
  })

  it('expires after half an hour', async () => {
    const h = harness()
    const started = await start(h)
    h.sleeper.find(ANN).teamName = started.body.code
    h.clock.now += 30 * 60_000
    const late = await check(h, started.body.verificationId)
    expect([late.status, late.code]).toEqual([410, 'verification_expired'])
  })

  it('caps the tries per code and the codes per user', async () => {
    const h = harness()
    const started = await start(h)
    for (let i = 0; i < 15; i++) {
      expect((await check(h, started.body.verificationId)).code).toBe('code_not_in_team_name')
    }
    h.sleeper.find(ANN).teamName = started.body.code
    expect((await check(h, started.body.verificationId)).code).toBe('too_many_attempts')

    for (let i = 0; i < 9; i++) expect((await start(h)).status).toBe(200)
    const over = await start(h)
    expect([over.status, over.code]).toEqual([429, 'too_many_attempts'])
    expect((await start(h, BOB)).status).toBe(200)
    h.clock.now += 3_600_000
    expect((await start(h)).status).toBe(200)
  })

  it('says so when Sleeper is down', async () => {
    const h = harness()
    h.sleeper.down = true
    const answer = await start(h)
    expect([answer.status, answer.code]).toEqual([502, 'sleeper_unavailable'])
  })

  it('keeps ten devices and drops the oldest', async () => {
    const h = harness()
    const tokens: string[] = []
    for (let i = 0; i < 11; i++) {
      h.clock.now += 3_600_000
      tokens.push(await h.signIn(ANN))
    }
    expect((await h.call('GET', '/me', { token: tokens[0] })).code).toBe('unauthorized')
    expect((await h.call('GET', '/me', { token: tokens[1] })).status).toBe(200)
    expect((await h.call('GET', '/me', { token: tokens[10] })).status).toBe(200)
  })
})

describe('tokens', () => {
  it('are needed for every write', async () => {
    const h = harness()
    await h.published()
    const writes: [string, string][] = [
      ['PUT', '/published'],
      ['PATCH', '/settings'],
      ['POST', '/claims/undo'],
      ['PUT', '/entry'],
      ['POST', '/entry/lock'],
      ['POST', '/guests'],
      ['PUT', '/guests/x'],
      ['DELETE', '/guests/x'],
      ['POST', '/guests/x/lock'],
      ['DELETE', `/league?leagueId=${LEAGUE}`],
      ['DELETE', '/me/token']
    ]
    for (const [method, path] of writes) {
      expect((await h.call(method, path)).code).toBe('unauthorized')
      expect((await h.call(method, path, { token: 'fct_wrong' })).code).toBe('unauthorized')
    }
    expect((await h.call('GET', '/state')).code).toBe('unauthorized')
  })

  it('stop working on sign-out', async () => {
    const h = harness()
    const token = await h.signIn(ANN)
    expect((await h.call('DELETE', '/me/token', { token })).status).toBe(200)
    expect((await h.call('GET', '/me', { token })).code).toBe('unauthorized')
  })
})

describe('join code only', () => {
  async function open() {
    const h = harness()
    const { commissioner, joinCode } = await h.published()
    await h.call('PATCH', '/settings', { token: commissioner, body: { joinCodeOnly: true } })
    return { h, commissioner, joinCode }
  }

  it('is off until the commissioner switches it on', async () => {
    const h = harness()
    const { joinCode } = await h.published()
    expect((await claim(h, joinCode)).code).toBe('join_code_disabled')
  })

  it('lets a member claim once, however the code is typed', async () => {
    const { h, joinCode } = await open()
    const claimed = await claim(h, ` ${joinCode.toLowerCase().replace('-', ' ')} `)
    expect(claimed.status).toBe(200)
    expect(claimed.body.member).toMatchObject({ sleeperUserId: ANN, method: 'joinCode' })
    expect((await h.save(claimed.body.token, { S1: 1 })).status).toBe(200)
    expect((await claim(h, joinCode)).code).toBe('already_claimed')
    expect((await claim(h, joinCode, '99')).code).toBe('not_in_league')
    expect((await claim(h, 'ABCD-2345', BOB)).code).toBe('join_code_invalid')
  })

  it('never makes a commissioner, nor takes over a proven account', async () => {
    const { h, joinCode } = await open()
    expect((await claim(h, joinCode, COMMISSIONER)).code).toBe('proof_required')
    const ann = await h.signIn(ANN)
    await h.call('DELETE', '/me/token', { token: ann })
    expect((await claim(h, joinCode)).code).toBe('proof_required')

    // A claimed member who becomes commissioner still has to prove it.
    const bob = (await claim(h, joinCode, BOB)).body.token
    h.sleeper.find(BOB).isCommissioner = true
    expect((await h.publish(bob)).code).toBe('not_commissioner')
  })

  it('ends a claim when the real member proves the account', async () => {
    const { h, joinCode } = await open()
    const impostor = (await claim(h, joinCode)).body.token
    const ann = await h.signIn(ANN)
    expect((await h.call('GET', '/me', { token: impostor })).code).toBe('unauthorized')
    expect((await h.call('GET', '/me', { token: ann })).status).toBe(200)
  })

  it('lets the commissioner undo a claim, with or without its entry', async () => {
    const { h, commissioner, joinCode } = await open()
    const undo = (body: Record<string, unknown>, token = commissioner) =>
      h.call('POST', '/claims/undo', { token, body })

    const first = (await claim(h, joinCode)).body.token
    await h.save(first, { S1: 1 })
    expect((await undo({ sleeperUserId: ANN }, first)).code).toBe('not_commissioner')
    expect((await undo({ sleeperUserId: ANN, keepEntry: true })).status).toBe(200)
    expect((await h.call('GET', '/me', { token: first })).code).toBe('unauthorized')
    expect((await h.state(commissioner)).entries).toHaveLength(1)

    const second = (await claim(h, joinCode)).body.token
    expect((await h.state(second)).entries[0].picks).toEqual({ S1: 1 })
    expect((await undo({ sleeperUserId: ANN })).status).toBe(200)
    expect((await h.state(commissioner)).entries).toHaveLength(0)
    expect((await undo({ sleeperUserId: ANN })).code).toBe('not_claimed')
  })

  it('does not undo a proven member', async () => {
    const { h, commissioner } = await open()
    const ann = await h.signIn(ANN)
    await h.call('PUT', '/entry', { token: ann, body: picksBody({ S1: 1 }) })
    const answer = await h.call('POST', '/claims/undo', {
      token: commissioner,
      body: { sleeperUserId: ANN }
    })
    expect(answer.code).toBe('not_claimed')
    expect((await h.state(ann)).entries).toHaveLength(1)
  })

  it('stops the old code when a new one is made', async () => {
    const { h, commissioner, joinCode } = await open()
    const answer = await h.call<{ joinCode: string; joinCodeOnly: boolean }>('PATCH', '/settings', {
      token: commissioner,
      body: { rotateJoinCode: true }
    })
    expect(answer.body.joinCodeOnly).toBe(true)
    expect((await claim(h, joinCode)).code).toBe('join_code_invalid')
    expect((await claim(h, answer.body.joinCode)).status).toBe(200)
  })
})
