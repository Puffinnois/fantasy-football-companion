import { randomUUID } from 'node:crypto'
import {
  deleteChallengeEntry,
  getChallenge,
  listChallengeEntries,
  saveChallenge,
  saveChallengeEntry
} from '@main/db/repos/challenges'
import {
  DEFAULT_ROUND_POINTS,
  type Bracket,
  type BracketRound,
  type ChallengeEntry,
  type ChallengeSettings
} from '@shared/playoffs'
import type { ChallengeView, EntryProblemView } from '@shared/playoffsApi'
import type { Computed, PlayoffsContext } from './appContext'
import {
  allowedModes,
  challengeMatches,
  challengePointsRounds,
  extendRoundPoints,
  houseEntry,
  isRoundLocked,
  leaderboard,
  validateEntry,
  type EntryProblem,
  type EntryProblemCode
} from './challenge'

const PROBLEMS: Record<EntryProblemCode, string> = {
  oldRevision: 'The bracket has changed since these picks were made: make them again.',
  unknownMatch: 'A pick is for a match this bracket does not have.',
  unknownRound: 'Picks are given for a round that is not a points round.',
  notInMatch: 'A picked team cannot play in that match.',
  notInRound: 'A picked team is not in that round.',
  inconsistent: 'A picked team was not picked to get that far.',
  wrongCount: 'The number of teams picked is not the number that goes through.',
  notOpen: 'The teams of that round are not known yet.',
  locked: 'The picks for that round are locked.'
}

export function problemView(p: EntryProblem): EntryProblemView {
  const where = p.round === undefined ? '' : `Round ${p.round}: `
  return { ...p, message: where + PROBLEMS[p.code] }
}

export const houseId = (bracketId: string): string => `house:${bracketId}`

const mainRounds = (bracket: Bracket): BracketRound[] =>
  bracket.rounds.filter((r) => r.section === 'main').sort((x, y) => x.index - y.index)

/**
 * The stored settings with today's lock times: the first kickoff of each main round's first week
 * (spec §6), read from the schedule each time, since the NFL moves games and rounds can move too.
 */
export function challengeSettings(
  app: PlayoffsContext,
  bracket: Bracket
): ChallengeSettings | null {
  const stored = getChallenge(app.deps.db, bracket.id)
  return stored && { ...stored, locks: lockTimes(app, bracket, stored.locks) }
}

function lockTimes(
  app: PlayoffsContext,
  bracket: Bracket,
  stored: ChallengeSettings['locks'] = []
): ChallengeSettings['locks'] {
  const { kickoffs } = app.data()
  return mainRounds(bracket).flatMap((r) => {
    const at =
      kickoffs.get(Math.min(...r.weeks)) ?? stored.find((lock) => lock.round === r.index)?.at
    return at ? [{ round: r.index, at }] : []
  })
}

/** Settings as they may be stored: known fields, points for every round, main's own lock times. */
export function saveSettings(
  app: PlayoffsContext,
  bracket: Bracket,
  settings: ChallengeSettings
): void {
  if (!allowedModes(bracket).includes(settings.mode))
    throw new Error('This bracket allows round-by-round picks only.')
  const points = settings.roundPoints.length > 0 ? settings.roundPoints : DEFAULT_ROUND_POINTS
  if (!points.every((p) => Number.isFinite(p) && p >= 0))
    throw new Error('The points of a round must be zero or more.')
  const challenge: ChallengeSettings = {
    bracketId: bracket.id,
    mode: settings.mode,
    roundPoints: extendRoundPoints(points, mainRounds(bracket).length),
    upsetBonus: settings.upsetBonus === true,
    tiebreak: settings.tiebreak === true,
    locks: lockTimes(app, bracket, settings.locks)
  }
  saveChallenge(app.deps.db, challenge, app.now())
}

/** The house entry, brought up to date and stored: its picks for locked rounds must last. */
function refreshHouse(
  app: PlayoffsContext,
  bracket: Bracket,
  settings: ChallengeSettings,
  { scores, resolved }: Computed,
  stored: ChallengeEntry | undefined
): ChallengeEntry {
  const projected = new Map(scores.map((s) => [`${s.rosterId}|${s.week}`, s.projected]))
  const projection = (rosterId: number, round: number): number | null => {
    const weeks = mainRounds(bracket).find((r) => r.index === round)?.weeks ?? []
    const totals = weeks.map((w) => projected.get(`${rosterId}|${w}`) ?? null)
    return totals.reduce<number | null>(
      (sum, t) => (sum === null || t === null ? null : sum + t),
      0
    )
  }
  const house = houseEntry(bracket, resolved, settings, {
    projection,
    at: app.now(),
    previous: stored?.bracketRevision === bracket.revision ? stored : null
  })
  if (JSON.stringify(house) !== JSON.stringify(stored))
    saveChallengeEntry(app.deps.db, bracket.id, house, app.now())
  return house
}

export function challengeView(app: PlayoffsContext, bracket: Bracket): ChallengeView {
  const settings = challengeSettings(app, bracket)
  const modes = allowedModes(bracket)
  if (!settings) {
    return {
      bracketId: bracket.id,
      settings: null,
      allowedModes: modes,
      entries: [],
      staleEntries: [],
      leaderboard: [],
      lockedRounds: []
    }
  }
  const computed = app.compute(bracket)
  const stored = listChallengeEntries(app.deps.db, bracket.id)
  const house = refreshHouse(
    app,
    bracket,
    settings,
    computed,
    stored.find((e) => e.id === houseId(bracket.id))
  )
  const members = stored.filter((e) => e.id !== house.id)
  const entries = [...members.filter((e) => e.bracketRevision === bracket.revision), house]
  return {
    bracketId: bracket.id,
    settings,
    allowedModes: modes,
    entries,
    staleEntries: members.filter((e) => e.bracketRevision !== bracket.revision),
    leaderboard: leaderboard(bracket, computed.resolved, settings, entries),
    lockedRounds: mainRounds(bracket)
      .map((r) => r.index)
      .filter((round) => isRoundLocked(settings, round, app.now()))
  }
}

/** The lock times with those of rounds the member locked in earlier. */
function withMemberLocks(
  bracket: Bracket,
  settings: ChallengeSettings,
  previous: ChallengeEntry | null
): ChallengeSettings {
  const own = previous?.lockedRounds ?? {}
  const first = Object.values(own)[0]
  const locks = mainRounds(bracket).flatMap(({ index }) => {
    // A full bracket is locked as a whole.
    const at =
      (settings.mode === 'full' ? first : own[index]) ??
      settings.locks.find((l) => l.round === index)?.at
    return at ? [{ round: index, at }] : []
  })
  return { ...settings, locks }
}

/** The sent picks, with the stored ones back where a locked round leaves them out. */
function keepLockedPicks(
  bracket: Bracket,
  settings: ChallengeSettings,
  sent: ChallengeEntry,
  previous: ChallengeEntry,
  at: string
): Pick<ChallengeEntry, 'picks' | 'roundPicks' | 'tiebreakGuess'> {
  const picks = { ...sent.picks }
  const roundPicks = { ...sent.roundPicks }
  const locked = (round: number): boolean => isRoundLocked(settings, round, at)
  for (const m of challengeMatches(bracket)) {
    const before = previous.picks[m.id]
    if (before !== undefined && locked(m.round)) picks[m.id] ??= before
  }
  for (const r of challengePointsRounds(bracket)) {
    const before = previous.roundPicks[r.index]
    if (before && locked(r.index)) roundPicks[r.index] ??= before
  }
  const last = Math.max(...mainRounds(bracket).map((r) => r.index))
  const tiebreakGuess = sent.tiebreakGuess ?? (locked(last) ? previous.tiebreakGuess : null)
  return { picks, roundPicks, tiebreakGuess }
}

export interface ChallengeMethods {
  challenge(bracketId: string): ChallengeView
  challengeSave(settings: ChallengeSettings): ChallengeView
  challengeRemove(bracketId: string): void
  entrySave(
    bracketId: string,
    entry: ChallengeEntry
  ): { view: ChallengeView; problems: EntryProblemView[] }
  entryRemove(bracketId: string, entryId: string): ChallengeView
}

/** Playoffs spec §6: the challenge on this computer. */
export function challengeMethods(app: PlayoffsContext): ChallengeMethods {
  const { db } = app.deps
  return {
    challenge: (bracketId) => challengeView(app, app.find(bracketId).bracket),

    challengeSave(settings) {
      const { bracket, projected } = app.find(settings.bracketId)
      if (projected)
        throw new Error('A challenge on the Sleeper bracket can start once Sleeper publishes it.')
      saveSettings(app, bracket, settings)
      return challengeView(app, bracket)
    },

    challengeRemove(bracketId) {
      const { bracket } = app.find(bracketId)
      // Its entries go with it (ON DELETE CASCADE).
      db.prepare('DELETE FROM challenges WHERE bracket_id = ?').run(bracket.id)
    },

    entrySave(bracketId, sent) {
      const { bracket } = app.find(bracketId)
      const settings = challengeSettings(app, bracket)
      if (!settings) throw new Error('This bracket has no challenge yet.')
      if (sent.house || sent.id === houseId(bracket.id))
        throw new Error('The house entry is made by the app.')
      const refuse = (
        problems: EntryProblemView[]
      ): { view: ChallengeView; problems: EntryProblemView[] } => ({
        view: challengeView(app, bracket),
        problems
      })
      const name = sent.name.trim()
      if (!name) return refuse([{ code: 'noName', message: 'Give the entry a name.' }])
      const guess = sent.tiebreakGuess
      if (guess !== null && !(Number.isFinite(guess) && guess >= 0))
        return refuse([{ code: 'badGuess', message: 'The tiebreak guess must be a score.' }])

      const stored = listChallengeEntries(db, bracket.id).find((e) => e.id === sent.id)
      // Picks made on another revision name other matches: nothing of them is locked in.
      const previous = stored?.bracketRevision === bracket.revision ? stored : null
      const at = app.now()
      const locks = withMemberLocks(bracket, settings, previous)
      const lockedRounds = Object.fromEntries(
        Object.keys(sent.lockedRounds)
          .filter((key) => mainRounds(bracket).some((r) => String(r.index) === key))
          .map((key) => [key, at])
      )
      const entry: ChallengeEntry = {
        id: sent.id || randomUUID(),
        name,
        sleeperUserId: sent.sleeperUserId,
        picks: sent.picks,
        roundPicks: sent.roundPicks,
        tiebreakGuess: sent.tiebreakGuess,
        ...(previous ? keepLockedPicks(bracket, locks, sent, previous, at) : {}),
        // The time is main's own, and a round once locked in stays so.
        lockedRounds: { ...lockedRounds, ...previous?.lockedRounds },
        bracketRevision: sent.bracketRevision,
        origin: previous?.origin ?? 'local',
        house: false,
        lateAccepted: previous?.lateAccepted ?? false
      }
      const { resolved } = app.compute(bracket)
      const problems = validateEntry(bracket, locks, entry, { at, previous, resolved })
      if (problems.length > 0) return refuse(problems.map(problemView))
      saveChallengeEntry(db, bracket.id, entry, at)
      return { view: challengeView(app, bracket), problems: [] }
    },

    entryRemove(bracketId, entryId) {
      const { bracket } = app.find(bracketId)
      if (entryId === houseId(bracket.id)) throw new Error('The house entry cannot be removed.')
      deleteChallengeEntry(db, bracket.id, entryId)
      return challengeView(app, bracket)
    }
  }
}
