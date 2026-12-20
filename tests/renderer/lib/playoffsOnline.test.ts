import { describe, expect, it } from 'vitest'
import {
  follows,
  isMyEntry,
  lockedFor,
  lockQuestion,
  lockText,
  mayEdit,
  memberRows,
  needsUpdate,
  onPublished,
  publishedOffer,
  syncLine
} from '@/lib/playoffsOnline'
import { entryOf, memberOf, onlineOf, publishedOf } from '../playoffsFixtures'

const me = memberOf()
const member = onlineOf({ signedIn: true, me, published: publishedOf(), myEntryId: 'mine' })
const commissioner = { ...member, commissioner: true }

describe('playoffsOnline', () => {
  it('knows the published bracket, and that only members follow it', () => {
    expect(onPublished(member, 'B1')).toBe(true)
    expect(onPublished(member, 'B2')).toBe(false)
    expect(onPublished({ ...member, configured: false }, 'B1')).toBe(false)
    expect(onPublished(onlineOf({ published: publishedOf({ installed: false }) }), 'B1')).toBe(
      false
    )
    expect([follows(member, 'B1'), follows(commissioner, 'B1')]).toEqual([true, false])
  })

  it('lets a member change their own entry, the commissioner also those typed in here', () => {
    const mine = entryOf({ id: 'mine' })
    const online = entryOf({ id: 'theirs', sleeperUserId: 'u2' })
    const typed = entryOf({ id: 'guest' })
    const others = [
      { entryId: 'theirs', name: 'Bo', sleeperUserId: 'u2', lockedRounds: [] as number[] }
    ]
    const can = (s: typeof member): boolean[] =>
      [mine, online, typed].map((e) => mayEdit({ ...s, entries: others }, 'B1', e))
    expect(can(member)).toEqual([true, false, false])
    expect(can(commissioner)).toEqual([true, false, true])
    expect(mayEdit(member, 'other', typed)).toBe(true)
    expect(mayEdit(member, 'B1', entryOf({ house: true }))).toBe(false)
    expect(isMyEntry(member, entryOf({ id: 'x', sleeperUserId: 'u1' }))).toBe(true)
    expect(isMyEntry(onlineOf(), mine)).toBe(false)
  })

  it('adds the service’s locks and those of the entry itself', () => {
    const s = onlineOf({
      rounds: [
        { round: 1, at: '', locked: true },
        { round: 2, at: '', locked: false }
      ]
    })
    expect(lockedFor([], s, entryOf({ lockedRounds: { 2: 'x' } }))).toEqual([1, 2])
    expect(lockedFor([3], null, null)).toEqual([3])
  })

  it('says how fresh the data is', () => {
    const now = Date.parse('2026-12-20T12:00:00Z')
    const lastSyncAt = '2026-12-20T11:50:00Z'
    const line = (code: string | null, at: string | null = lastSyncAt): string =>
      syncLine({ lastSyncAt: at, lastError: code ? { code, message: 'Why.' } : null }, now).text
    expect(line(null)).toBe('Synced 10 min ago')
    expect(line('unreachable')).toBe('Offline, showing data from 10 min ago')
    expect(line('unreachable', null)).toBe('Offline')
    expect(line('update_required')).toBe('Update required: Why.')
    expect(line('internal')).toBe('Last sync failed, showing data from 10 min ago: Why.')
    expect(needsUpdate({ code: 'update_required', message: '' })).toBe(true)
  })

  it('lists members with their locks, then guests', () => {
    const s = {
      ...member,
      members: [me, memberOf({ sleeperUserId: 'u2', displayName: 'bo' })],
      entries: [
        { entryId: 'mine', name: 'ana', sleeperUserId: 'u1', lockedRounds: [1] },
        { entryId: 'g', name: 'Guest', sleeperUserId: null, lockedRounds: [] }
      ]
    }
    expect(memberRows(s).map((r) => [r.name, r.isMe, r.lockedRounds])).toEqual([
      ['ana', true, [1]],
      ['bo', false, null],
      ['Guest', false, []]
    ])
    const title = (n: number): string => `Round ${n}`
    expect(lockText(null, 'full', title)).toBe('No picks yet')
    expect(lockText([], 'full', title)).toBe('Still picking')
    expect(lockText([1, 2], 'full', title)).toBe('Locked')
    expect(lockText([2, 1], 'byRound', title)).toBe('Locked: Round 1, Round 2')
  })

  it('warns of what is missing before a lock', () => {
    expect(lockQuestion({ made: 4, of: 4 }, false, 'your picks')).toBe(
      'Lock your picks? This cannot be undone.'
    )
    expect(lockQuestion({ made: 1, of: 4 }, true, 'your picks')).toBe(
      'Missing: 3 of 4 picks and the tiebreak guess. Lock your picks anyway? This cannot be undone.'
    )
  })

  it('offers a bracket that is missing here, or older than the published one', () => {
    const local = { bracketId: 'B1', revision: 1 }
    expect(publishedOffer(onlineOf(), local)).toBeNull()
    expect(publishedOffer(onlineOf({ published: publishedOf({ installed: false }) }), null)).toBe(
      'import'
    )
    const newer = onlineOf({ published: publishedOf({ revision: 2 }) })
    expect(publishedOffer(newer, local)).toBe('update')
    expect(publishedOffer({ ...newer, signedIn: true }, local)).toBeNull()
  })
})
