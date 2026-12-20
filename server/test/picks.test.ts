import { describe, expect, it } from 'vitest'
import type { EntryResponse, StateResponse } from '../src/api'
import {
  ANN,
  BOB,
  bracketPayload,
  COMMISSIONER,
  fourTeams,
  harness,
  LOCK_1,
  LOCK_2,
  OTHER_LEAGUE,
  picksBody
} from './harness'

const AT_LOCK = Date.parse(LOCK_1)

async function ready(payload = bracketPayload()) {
  const h = harness()
  const { commissioner } = await h.published(payload)
  const ann = await h.signIn(ANN)
  const bob = await h.signIn(BOB)
  return { h, commissioner, ann, bob }
}

const lock = (h: ReturnType<typeof harness>, token: string, round: number) =>
  h.call<EntryResponse>('POST', '/entry/lock', { token, body: { round } })

describe('saving picks', () => {
  it('keeps one entry per user and replaces the draft', async () => {
    const { h, ann } = await ready()
    const first = await h.save(ann, { S1: 1, S2: 2 }, { tiebreakGuess: 251.5 })
    expect(first.body.entry).toMatchObject({
      name: 'Ann',
      sleeperUserId: ANN,
      picks: { S1: 1, S2: 2 },
      tiebreakGuess: 251.5,
      lockedRounds: {},
      bracketRevision: 1,
      origin: 'service',
      house: false
    })
    const second = await h.save(ann, { S1: 4 })
    expect(second.body.entry.id).toBe(first.body.entry.id)
    const state = await h.state(ann)
    expect(state.entries).toHaveLength(1)
    expect(state.myEntryId).toBe(first.body.entry.id)
    expect(state.entries[0]).toEqual(second.body.entry)
    expect(state.entries[0]).toMatchObject({ picks: { S1: 4 }, tiebreakGuess: null })
  })

  it('enforces the lock to the millisecond on its own clock', async () => {
    const { h, ann } = await ready()
    h.clock.now = AT_LOCK - 1
    expect((await h.save(ann, { S1: 1 })).status).toBe(200)
    h.clock.now = AT_LOCK
    const late = await h.save(ann, { S1: 4 })
    expect([late.status, late.code, late.details]).toEqual([409, 'round_locked', { rounds: [1] }])
    expect((await h.save(ann, { S1: 1, S2: 2 })).code).toBe('round_locked')
    expect((await h.state(ann)).entries[0].picks).toEqual({ S1: 1 })
  })

  it('leaves the next round open, with the locked picks repeated or left out', async () => {
    const { h, ann } = await ready()
    await h.save(ann, { S1: 1 })
    h.clock.now = AT_LOCK
    expect((await h.save(ann, { S1: 1, F: 1 })).body.entry.picks).toEqual({ S1: 1, F: 1 })
    expect((await h.save(ann, { F: 2 })).body.entry.picks).toEqual({ S1: 1, F: 2 })
    h.clock.now = Date.parse(LOCK_2)
    expect((await h.save(ann, { F: 1 })).code).toBe('round_locked')
  })

  it('locks every round and the tiebreak with round 1 in full mode', async () => {
    const { h, ann, bob } = await ready(
      bracketPayload({ mode: 'full', locks: [{ round: 1, at: LOCK_1 }] })
    )
    await h.save(ann, { S1: 1, S2: 2, F: 1 }, { tiebreakGuess: 200 })
    h.clock.now = AT_LOCK
    expect((await h.save(ann, { F: 2 })).details).toEqual({ rounds: [2] })
    expect((await h.save(ann, {}, { tiebreakGuess: 210 })).code).toBe('round_locked')
    expect((await h.save(bob, { F: 2 })).code).toBe('round_locked')
    expect((await h.state(bob)).entries[0]).toMatchObject({
      picks: { S1: 1, S2: 2, F: 1 },
      tiebreakGuess: 200
    })
  })

  it('keeps the tiebreak open until the final locks, round by round', async () => {
    const { h, ann } = await ready()
    await h.save(ann, {}, { tiebreakGuess: 200 })
    h.clock.now = AT_LOCK
    expect((await h.save(ann, {}, { tiebreakGuess: 210 })).body.entry.tiebreakGuess).toBe(210)
    h.clock.now = Date.parse(LOCK_2)
    expect((await h.save(ann, {}, { tiebreakGuess: 220 })).code).toBe('round_locked')
  })

  it('refuses picks that do not fit the bracket', async () => {
    const { h, ann } = await ready()
    for (const body of [
      picksBody({ X9: 1 }),
      picksBody({ S1: 2 }), // plays in S2
      picksBody({ F: 9 }),
      picksBody({ S1: '1' as unknown as number }),
      picksBody({}, { roundPicks: { '1': [1] } }), // not a points round
      picksBody({}, { tiebreakGuess: -1 }),
      picksBody({}, { tiebreakGuess: undefined }),
      picksBody({}, { picks: [] }),
      '{"bracketRevision":1,"picks":{"__proto__":1},"roundPicks":{},"tiebreakGuess":null}',
      'not json',
      '[]'
    ]) {
      const answer = await h.call('PUT', '/entry', { token: ann, body })
      expect([answer.status, answer.code]).toEqual([400, 'invalid_request'])
    }
    expect((await h.state(ann)).entries).toEqual([])
  })

  it('takes a set of teams for a points round', async () => {
    const bracket = fourTeams({
      rounds: [
        { section: 'main', index: 1, weeks: [15], kind: 'points', advance: 2 },
        { section: 'main', index: 2, weeks: [16], kind: 'h2h' }
      ],
      matches: [
        {
          id: 'F',
          section: 'main',
          round: 2,
          a: { qualifier: { section: 'main', round: 1, rank: 1 } },
          b: { qualifier: { section: 'main', round: 1, rank: 2 } }
        }
      ]
    })
    const { h, ann, bob } = await ready(bracketPayload({}, bracket))
    const saved = await h.save(ann, {}, { roundPicks: { '1': [4, 2] } })
    expect(saved.body.entry.roundPicks).toEqual({ '1': [2, 4] })
    for (const teams of [[1, 2, 3], [1, 1], [9]]) {
      expect((await h.save(ann, {}, { roundPicks: { '1': teams } })).code).toBe('invalid_request')
    }
    expect((await h.state(bob)).entries[0].roundPicks).toEqual({})
    h.clock.now = AT_LOCK
    expect((await h.state(bob)).entries[0].roundPicks).toEqual({ '1': [2, 4] })
    expect((await h.save(ann, {}, { roundPicks: { '1': [2, 4] } })).status).toBe(200)
    expect((await h.save(ann, {}, { roundPicks: { '1': [1, 4] } })).code).toBe('round_locked')
  })

  it('needs a published challenge and the current revision', async () => {
    const h = harness()
    const commissioner = await h.signIn(COMMISSIONER)
    expect((await h.save(commissioner, { S1: 1 })).code).toBe('not_published')
    await h.publish(commissioner, bracketPayload(null))
    expect((await h.save(commissioner, { S1: 1 })).code).toBe('no_challenge')
    await h.publish(commissioner, bracketPayload({}, fourTeams({ revision: 2 })))
    const stale = await h.save(commissioner, { S1: 1 })
    expect([stale.code, stale.details]).toEqual(['stale_bracket', { revision: 2 }])
  })

  it('keeps leagues apart', async () => {
    const { h, ann } = await ready()
    await h.save(ann, { S1: 1 })
    const other = await h.signIn(COMMISSIONER, OTHER_LEAGUE)
    const otherBracket = fourTeams({ leagueId: OTHER_LEAGUE })
    await h.publish(other, bracketPayload({}, otherBracket))
    expect((await h.state(other)).entries).toEqual([])
    const guest = await h.call<EntryResponse>('POST', '/guests', {
      token: other,
      body: { name: 'Dad' }
    })
    const { commissioner } = { commissioner: await h.signIn(COMMISSIONER) }
    const path = `/guests/${guest.body.entry.id}`
    expect((await h.call('DELETE', path, { token: commissioner })).code).toBe('entry_not_found')
  })
})

describe('locking early', () => {
  it('closes the round for that member only and cannot be undone', async () => {
    const { h, ann, bob } = await ready()
    expect((await lock(h, ann, 1)).code).toBe('entry_not_found')
    await h.save(ann, { F: 1 })
    expect((await lock(h, ann, 1)).code).toBe('nothing_to_lock')
    await h.save(ann, { S1: 1 })
    const locked = await lock(h, ann, 1)
    expect(locked.body.entry.lockedRounds).toEqual({ '1': new Date(h.clock.now).toISOString() })
    h.clock.now += 60_000
    expect((await lock(h, ann, 1)).body.entry).toEqual(locked.body.entry)
    expect((await h.save(ann, { S1: 4 })).code).toBe('round_locked')
    expect((await h.save(ann, { F: 4 })).status).toBe(200)
    expect((await h.save(bob, { S1: 4 })).status).toBe(200)
    expect((await lock(h, ann, 3)).code).toBe('invalid_request')
  })

  it('locks the whole bracket in full mode', async () => {
    const { h, ann } = await ready(bracketPayload({ mode: 'full' }))
    await h.save(ann, { S1: 1, F: 1 })
    expect(Object.keys((await lock(h, ann, 1)).body.entry.lockedRounds)).toEqual(['1', '2'])
    expect((await h.save(ann, { F: 4 })).code).toBe('round_locked')
  })

  it('is refused once the time has passed', async () => {
    const { h, ann } = await ready()
    await h.save(ann, { S1: 1 })
    h.clock.now = AT_LOCK
    expect((await lock(h, ann, 1)).code).toBe('round_locked')
  })

  it('is lifted when the bracket changes, unless the round has started', async () => {
    const { h, commissioner, ann } = await ready()
    await h.save(ann, { S1: 1, F: 1 })
    await lock(h, ann, 2)
    await h.publish(commissioner, bracketPayload({ roundPoints: [3, 6] }))
    expect((await h.save(ann, { F: 4 })).code).toBe('round_locked') // settings only: still locked

    h.clock.now = AT_LOCK
    const changed = fourTeams({ revision: 2, entrants: [4, 2, 3, 1].map(toEntrant) })
    expect((await h.publish(commissioner, bracketPayload({}, changed))).status).toBe(200)
    const entry = (await h.state(ann)).entries[0]
    expect(entry.lockedRounds).toEqual({ '1': LOCK_1 })
    expect(entry.bracketRevision).toBe(1)
    expect((await lock(h, ann, 2)).code).toBe('stale_bracket')
    const saved = await h.save(ann, { F: 4 }, { bracketRevision: 2 })
    expect(saved.body.entry).toMatchObject({ picks: { S1: 1, F: 4 }, bracketRevision: 2 })
  })
})

const toEntrant = (rosterId: number, i: number) => ({ rosterId, seed: i + 1 })

describe('visibility', () => {
  it('shows who has locked before the lock, and the picks of that round after', async () => {
    const { h, commissioner, ann, bob } = await ready()
    await h.save(ann, { S1: 1, F: 1 }, { tiebreakGuess: 222 })
    await lock(h, ann, 1)

    for (const token of [bob, commissioner]) {
      const before = (await h.state(token)).entries[0]
      expect(before).toMatchObject({ name: 'Ann', picks: {}, tiebreakGuess: null })
      expect(Object.keys(before.lockedRounds)).toEqual(['1'])
    }
    expect((await h.state(ann)).entries[0]).toMatchObject({ picks: { S1: 1, F: 1 } })

    h.clock.now = AT_LOCK
    expect((await h.state(bob)).entries[0]).toMatchObject({ picks: { S1: 1 }, tiebreakGuess: null })
    h.clock.now = Date.parse(LOCK_2)
    const after = (await h.state(bob)).entries[0]
    expect(after).toMatchObject({ picks: { S1: 1, F: 1 }, tiebreakGuess: 222 })
    expect(after.lockedRounds['2']).toBe(LOCK_2)
  })
})

describe('guest entries', () => {
  it('are kept by the commissioner under the same locks', async () => {
    const { h, commissioner, ann } = await ready()
    const added = await h.call<EntryResponse>('POST', '/guests', {
      token: commissioner,
      body: { name: '  Dad ' }
    })
    expect(added.body.entry).toMatchObject({ name: 'Dad', sleeperUserId: null, picks: {} })
    const path = `/guests/${added.body.entry.id}`
    const put = (token: string, body: unknown) =>
      h.call<EntryResponse>('PUT', path, { token, body })

    expect((await put(commissioner, picksBody({ S1: 4 }, { name: 'Papa' }))).body.entry.name).toBe(
      'Papa'
    )
    expect((await put(ann, picksBody({ S1: 1 }))).code).toBe('not_commissioner')
    expect((await h.state(ann)).entries[0].picks).toEqual({})
    expect((await h.state(commissioner)).entries[0].picks).toEqual({ S1: 4 })

    const locked = await h.call<EntryResponse>('POST', `${path}/lock`, {
      token: commissioner,
      body: { round: 1 }
    })
    expect(Object.keys(locked.body.entry.lockedRounds)).toEqual(['1'])
    h.clock.now = AT_LOCK
    expect((await put(commissioner, picksBody({ S1: 1 }))).code).toBe('round_locked')
    expect((await h.call('DELETE', path, { token: commissioner })).status).toBe(200)
    expect((await h.state(commissioner)).entries).toEqual([])
  })

  it("cannot be used to reach a member's entry", async () => {
    const { h, commissioner, ann } = await ready()
    const { id } = (await h.save(ann, { S1: 1 })).body.entry
    for (const [method, path] of [
      ['PUT', `/guests/${id}`],
      ['DELETE', `/guests/${id}`],
      ['POST', `/guests/${id}/lock`]
    ]) {
      const answer = await h.call(method, path, { token: commissioner, body: picksBody({}) })
      expect(answer.code).toBe('entry_not_found')
    }
  })

  it('are limited per league', async () => {
    const { h, commissioner } = await ready()
    const add = () => h.call('POST', '/guests', { token: commissioner, body: { name: 'G' } })
    for (let i = 0; i < 32; i++) expect((await add()).status).toBe(200)
    expect((await add()).code).toBe('too_many_guests')
  })
})

describe('changes since a revision', () => {
  it('answers empty until something changes', async () => {
    const { h, commissioner, ann, bob } = await ready()
    const since = (token: string, n: number) =>
      h.call<StateResponse>('GET', `/state?since=${n}`, { token })
    const { revision } = await h.state(bob)
    const empty = (await since(bob, revision)).body
    expect(empty).toEqual({
      changed: false,
      revision,
      serverTime: new Date(h.clock.now).toISOString()
    })

    await h.save(ann, { S1: 1 })
    const saved = (await since(bob, revision)).body
    expect(saved).toMatchObject({ changed: true, entries: [{ name: 'Ann' }] })
    expect(saved.revision).toBe(revision + 1)

    // The same picks again change nothing.
    await h.save(ann, { S1: 1 })
    expect((await since(bob, saved.revision)).body.changed).toBe(false)
    await h.publish(commissioner, bracketPayload({ roundPoints: [5, 6] }))
    expect((await since(bob, saved.revision)).body.changed).toBe(true)
  })

  it('reports a lock that passed although nobody wrote anything', async () => {
    const { h, ann, bob } = await ready()
    await h.save(ann, { S1: 1 })
    const { revision } = await h.state(bob)
    h.clock.now = AT_LOCK
    const answers = await Promise.all(
      [ann, bob, bob].map((token) =>
        h.call<StateResponse>('GET', `/state?since=${revision}`, { token })
      )
    )
    for (const { body } of answers) {
      expect(body).toMatchObject({
        changed: true,
        revision: revision + 1,
        rounds: [
          { round: 1, at: LOCK_1, locked: true },
          { round: 2, at: LOCK_2, locked: false }
        ],
        entries: [{ picks: { S1: 1 } }]
      })
    }
  })

  it('refuses a malformed revision', async () => {
    const { h, ann } = await ready()
    for (const since of ['', 'x', '-1', '1.5']) {
      const answer = await h.call('GET', `/state?since=${since}`, { token: ann })
      expect(answer.code).toBe('invalid_request')
    }
  })
})

describe('concurrent writes', () => {
  it('never mix two saves or save over a lock', async () => {
    const { h, ann } = await ready()
    await h.save(ann, { S1: 1 })
    const answers = await Promise.all([
      h.save(ann, { S1: 4 }),
      h.save(ann, { S1: 4, S2: 3 }),
      lock(h, ann, 1)
    ])
    for (const a of answers) {
      if (a.status !== 200) expect(['conflict', 'round_locked']).toContain(a.code)
    }
    expect(answers.some((a) => a.status === 200)).toBe(true)
    expect((await h.state(ann)).entries).toHaveLength(1)
  })

  it('make one entry when a user saves twice at once', async () => {
    const { h, ann } = await ready()
    const answers = await Promise.all([h.save(ann, { S1: 1 }), h.save(ann, { S1: 4 })])
    expect(answers.some((a) => a.status === 200)).toBe(true)
    expect((await h.state(ann)).entries).toHaveLength(1)
  })
})
