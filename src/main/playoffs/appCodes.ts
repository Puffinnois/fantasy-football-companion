import { withTransaction } from '@main/db/connection'
import { getBracket, saveBracket } from '@main/db/repos/brackets'
import {
  deleteChallengeEntry,
  listChallengeEntries,
  saveChallengeEntry
} from '@main/db/repos/challenges'
import type {
  Bracket,
  BracketPayload,
  ChallengeSettings,
  PicksPayload,
  SharePayload,
  StandingsPayload
} from '@shared/playoffs'
import type { ImportCodeResult } from '@shared/playoffsApi'
import { decodeShareCode, encodeShareCode, ShareCodeError } from '@shared/playoffsCodes'
import {
  challengeSettings,
  challengeView,
  houseId,
  problemView,
  saveSettings
} from './appChallenge'
import type { PlayoffsContext } from './appContext'
import { checkCustom, cleanCustom, structureOf } from './appViews'
import { acceptPickCode, type PickCodeRefusal } from './challenge'

type Refused = Extract<ImportCodeResult, { ok: false }>

const refuse = (reason: string, message: string, over: Partial<Refused> = {}): Refused => ({
  ok: false,
  reason,
  message,
  canAcceptLate: false,
  problems: [],
  ...over
})

const OTHER_LEAGUE = refuse('otherLeague', 'This code is for another league.')
const OTHER_SEASON = refuse('otherSeason', 'This code is for another season.')
const OTHER_BRACKET = refuse(
  'otherBracket',
  'This code is for a bracket you do not have: import the bracket’s own code first.'
)
const NO_CHALLENGE = refuse('noChallenge', 'That bracket has no challenge yet.')

const PICK_REFUSALS: Record<PickCodeRefusal, string> = {
  otherLeague: OTHER_LEAGUE.message,
  otherSeason: OTHER_SEASON.message,
  otherBracket: OTHER_BRACKET.message,
  olderRevision:
    'These picks were made on an older version of the bracket: they need to be made again.',
  newerRevision:
    'These picks were made on a newer version of the bracket: import the bracket’s new code first.',
  invalid: 'These picks do not fit the bracket.',
  locked: 'These picks came in after the lock.'
}

/** What decides a bracket's results; its name is each computer's own. */
const contentOf = (b: Bracket): string => JSON.stringify([structureOf(b), b.format, b.overrides])

/** A share code's challenge, if any, on the bracket now stored. */
function adoptChallenge(
  app: PlayoffsContext,
  bracket: Bracket,
  challenge: ChallengeSettings | null
): void {
  if (challenge) saveSettings(app, bracket, challenge)
}

/**
 * The Sleeper bracket comes from the sync, never from a code. A code of it brings the challenge,
 * and the sender's revision when the matches are the same, so that pick codes fit both sides.
 */
function importSleeperChallenge(app: PlayoffsContext, payload: BracketPayload): ImportCodeResult {
  const { db } = app.deps
  const sleeper = app.sleeper()
  if (!sleeper || sleeper.projected)
    return refuse('notPublished', 'Refresh first: the Sleeper bracket is not on this computer yet.')
  const { bracket } = sleeper
  const sent = payload.bracket
  if (sent.id !== bracket.id) return OTHER_BRACKET
  if (sent.revision < bracket.revision)
    return refuse('olderRevision', 'You already have a newer version of this bracket.')
  const matches = (b: Bracket): string => JSON.stringify([b.rounds, b.matches])
  if (matches(cleanCustom(sent)) !== matches(cleanCustom(bracket)))
    return refuse('differs', 'The Sleeper bracket has changed: refresh, then import a new code.')
  const next = { ...bracket, revision: sent.revision }
  withTransaction(db, () => {
    saveBracket(db, next, app.now())
    adoptChallenge(app, next, payload.challenge)
  })
  return { ok: true, kind: 'bracket', bracketId: bracket.id }
}

function importBracket(app: PlayoffsContext, payload: BracketPayload): ImportCodeResult {
  if (payload.bracket.source === 'sleeper') return importSleeperChallenge(app, payload)
  const { db } = app.deps
  const bracket = cleanCustom(payload.bracket)
  checkCustom(app.data(), bracket)
  const stored = getBracket(db, bracket.id)
  if (
    stored &&
    (stored.source !== 'custom' ||
      stored.leagueId !== bracket.leagueId ||
      stored.season !== bracket.season)
  )
    return refuse('otherBracket', 'This code has the id of another bracket.')
  if (stored && bracket.revision < stored.revision)
    return refuse('olderRevision', 'You already have a newer version of this bracket.')
  if (
    stored &&
    bracket.revision === stored.revision &&
    contentOf(bracket) !== contentOf(cleanCustom(stored))
  )
    return refuse(
      'sameRevision',
      'You have this version of the bracket with other settings or results. To take the ones in the code, delete your copy and import it again.'
    )
  withTransaction(db, () => {
    if (!stored || bracket.revision > stored.revision) saveBracket(db, bracket, app.now())
    adoptChallenge(app, bracket, payload.challenge)
  })
  return { ok: true, kind: 'bracket', bracketId: bracket.id }
}

function importPicks(
  app: PlayoffsContext,
  payload: PicksPayload,
  bracket: Bracket,
  settings: ChallengeSettings,
  acceptLate: boolean
): ImportCodeResult {
  const { db } = app.deps
  const sent = payload.entry
  if (sent.id === houseId(bracket.id))
    return refuse('invalid', 'The house entry is made by the app.')
  const members = listChallengeEntries(db, bracket.id).filter((e) => !e.house)
  // One entry per league user: a member who started again on another computer replaces their own.
  const existing =
    members.find((e) => e.id === sent.id) ??
    members.find((e) => e.sleeperUserId !== null && e.sleeperUserId === sent.sleeperUserId)
  const result = acceptPickCode(payload, {
    bracket,
    settings,
    importedAt: app.now(),
    resolved: app.compute(bracket).resolved,
    existing,
    commissionerOverride: acceptLate
  })
  if (!result.ok)
    return refuse(result.reason, PICK_REFUSALS[result.reason], {
      canAcceptLate: result.reason === 'locked',
      problems: result.problems.map(problemView)
    })
  saveChallengeEntry(db, bracket.id, result.entry, app.now())
  return { ok: true, kind: 'picks', bracketId: bracket.id }
}

function importStandings(
  app: PlayoffsContext,
  payload: StandingsPayload,
  bracket: Bracket
): ImportCodeResult {
  const { db } = app.deps
  if (payload.revision < bracket.revision)
    return refuse('olderRevision', 'These standings are for an older version of the bracket.')
  if (payload.revision > bracket.revision)
    return refuse(
      'newerRevision',
      'These standings are for a newer version of the bracket: import its new code first.'
    )
  withTransaction(db, () => {
    for (const e of listChallengeEntries(db, bracket.id)) deleteChallengeEntry(db, bracket.id, e.id)
    for (const e of payload.entries)
      saveChallengeEntry(db, bracket.id, { ...e, house: e.id === houseId(bracket.id) }, app.now())
  })
  return { ok: true, kind: 'standings', bracketId: bracket.id }
}

export interface CodeMethods {
  exportCode(kind: SharePayload['kind'], bracketId: string, entryId?: string): Promise<string>
  importCode(code: string, acceptLate?: boolean): Promise<ImportCodeResult>
}

/** Playoffs spec §7: share codes out and in. */
export function codeMethods(app: PlayoffsContext): CodeMethods {
  const importPayload = (payload: SharePayload, acceptLate: boolean): ImportCodeResult => {
    const { leagueId, season } = app.data()
    if (payload.leagueId !== leagueId) return OTHER_LEAGUE
    if (payload.season !== season) return OTHER_SEASON
    if (payload.kind === 'bracket') return importBracket(app, payload)
    const bracket = getBracket(app.deps.db, payload.bracketId)
    if (bracket?.leagueId !== leagueId || bracket.season !== season) return OTHER_BRACKET
    const settings = challengeSettings(app, bracket)
    if (!settings) return NO_CHALLENGE
    return payload.kind === 'picks'
      ? importPicks(app, payload, bracket, settings, acceptLate)
      : importStandings(app, payload, bracket)
  }

  return {
    async exportCode(kind, bracketId, entryId) {
      const { bracket, projected } = app.find(bracketId)
      if (projected)
        throw new Error('This bracket is only a projection until Sleeper publishes its own.')
      const { leagueId, season, revision } = bracket
      if (kind === 'bracket') {
        const challenge = challengeSettings(app, bracket)
        return encodeShareCode({ v: 1, kind, leagueId, season, bracket, challenge })
      }
      const view = challengeView(app, bracket)
      if (!view.settings) throw new Error(NO_CHALLENGE.message)
      const common = { v: 1, leagueId, season, bracketId, revision, createdAt: app.now() } as const
      if (kind === 'standings') return encodeShareCode({ ...common, kind, entries: view.entries })
      const entry = view.entries.find((e) => e.id === entryId && !e.house)
      if (!entry) {
        const stale = view.staleEntries.some((e) => e.id === entryId)
        throw new Error(
          stale ? 'The bracket has changed: this entry needs new picks.' : 'There is no such entry.'
        )
      }
      return encodeShareCode({ ...common, kind, entry })
    },

    async importCode(code, acceptLate = false) {
      let payload: SharePayload
      try {
        payload = await decodeShareCode(code)
      } catch (err) {
        if (err instanceof ShareCodeError) return refuse(err.reason, err.message)
        throw err
      }
      if (!app.deps.leagueId()) return refuse('noLeague', 'Import your league first.')
      try {
        return importPayload(payload, acceptLate === true)
      } catch (err) {
        // A bracket or challenge that reads well but does not fit the league.
        return refuse('invalid', err instanceof Error ? err.message : String(err))
      }
    }
  }
}
