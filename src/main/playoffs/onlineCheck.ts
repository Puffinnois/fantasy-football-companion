import type { Bracket, BracketPayload, ChallengeEntry, ChallengeSettings } from '@shared/playoffs'
import type { OnlineError, OnlineMember } from '@shared/playoffsApi'
import { parseSharePayload, ShareCodeError } from '@shared/playoffsCodes'
import type { StateSnapshot } from '../../../server/src/api'
import { cleanCustom, structureOf } from './appViews'
import { failure } from './onlineClient'
import type { OnlineCache } from './onlineStore'

/** A refusal on its way to the screen: every online method turns it into its result. */
export class Refused extends Error {
  constructor(readonly error: OnlineError) {
    super(error.message)
    this.name = 'Refused'
  }
}

const unreadable = (): Refused => new Refused(failure('bad_response'))

/**
 * Answers are checked before they are stored: by the same reader as share codes, which carry the
 * same objects, and by hand for the rest.
 */
function parsed<T>(read: () => T): T {
  try {
    return read()
  } catch (err) {
    if (err instanceof ShareCodeError) throw unreadable()
    throw err
  }
}

export function readPayload(
  value: unknown,
  league: { leagueId: string; season: number }
): BracketPayload {
  const payload = parsed(() => parseSharePayload(value))
  if (payload.kind !== 'bracket') throw unreadable()
  if (payload.leagueId !== league.leagueId || payload.season !== league.season)
    throw new Refused({
      code: 'other_league',
      message: 'That bracket is for another league or season.'
    })
  return payload
}

/** Entries as they are stored here: whatever an answer says, they come from the service. */
export function readEntries(
  value: unknown,
  payload: BracketPayload,
  serverTime: string
): ChallengeEntry[] {
  const { leagueId, season, bracket } = payload
  const standings = parsed(() =>
    parseSharePayload({
      v: 1,
      kind: 'standings',
      leagueId,
      season,
      bracketId: bracket.id,
      revision: bracket.revision,
      entries: value,
      createdAt: serverTime
    })
  )
  if (standings.kind !== 'standings') throw unreadable()
  return standings.entries
    .filter((e) => !e.id.startsWith('house:'))
    .map((e) => ({ ...e, origin: 'service', house: false, lateAccepted: false }))
}

export function readMember(value: unknown): OnlineMember {
  const m = (value ?? {}) as Partial<Record<keyof OnlineMember, unknown>>
  if (typeof m.sleeperUserId !== 'string' || typeof m.displayName !== 'string') throw unreadable()
  return {
    sleeperUserId: m.sleeperUserId,
    displayName: m.displayName,
    teamName: typeof m.teamName === 'string' ? m.teamName : null,
    commissioner: m.commissioner === true,
    method: m.method === 'joinCode' ? 'joinCode' : 'sleeper'
  }
}

/** A whole state, as it is kept. */
export function readSnapshot(
  value: StateSnapshot,
  league: { leagueId: string; season: number }
): Omit<OnlineCache, 'address' | 'syncedAt' | 'publishedHere'> {
  const { revision, publishedId, rounds, members, serverTime } = value
  if (!Number.isInteger(revision) || typeof publishedId !== 'string') throw unreadable()
  if (!Array.isArray(rounds) || !Array.isArray(members)) throw unreadable()
  const payload = readPayload(value.payload, league)
  return {
    published: { publishedId, payload },
    revision,
    joinCode: typeof value.joinCode === 'string' ? value.joinCode : null,
    joinCodeOnly: value.joinCodeOnly === true,
    rounds: rounds.map(({ round, at, locked }) => {
      if (!Number.isInteger(round) || Number.isNaN(Date.parse(at))) throw unreadable()
      return { round, at, locked: locked === true }
    }),
    members: members.map(readMember),
    entries: readEntries(value.entries, payload, serverTime),
    myEntryId: typeof value.myEntryId === 'string' ? value.myEntryId : null
  }
}

/** Equal for two copies of a bracket that play out the same, whoever calls it official. */
export function bracketContent(bracket: Bracket): string {
  const b = cleanCustom(bracket)
  return JSON.stringify([b.revision, b.name, structureOf(b), b.format, b.overrides])
}

export const challengeContent = (c: ChallengeSettings | null): string =>
  JSON.stringify(
    c && [c.mode, c.roundPoints, c.upsetBonus, c.tiebreak, c.locks.map((l) => [l.round, l.at])]
  )
