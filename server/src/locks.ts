import type { Bracket, ChallengeEntry, ChallengeSettings } from '../../src/shared/playoffs'
import type { RoundLock, SaveEntryRequest } from './api'
import type { EntryRow, SettledLock } from './store'

/** Lock and visibility rules (spec §6, §8.3): pure functions over what is stored and the clock. */

export interface LockState {
  rounds: RoundLock[]
  /** The round whose lock also closes the tiebreak guess. */
  tiebreakRound: number
}

const mainRounds = (bracket: Bracket): number[] =>
  bracket.rounds
    .filter((r) => r.section === 'main')
    .map((r) => r.index)
    .sort((a, b) => a - b)

/** In full mode every round locks with the first. A settled lock stays, whatever the settings say. */
export function lockState(
  bracket: Bracket,
  challenge: ChallengeSettings,
  settled: SettledLock[],
  now: number
): LockState {
  const order = mainRounds(bracket)
  const rounds = order.map((round): RoundLock => {
    const done = settled.find((s) => s.round === round)
    if (done) return { round, at: done.at, locked: true }
    const source = challenge.mode === 'full' ? order[0] : round
    const at = challenge.locks.find((l) => l.round === source)!.at
    return { round, at, locked: Date.parse(at) <= now }
  })
  return {
    rounds,
    // The guess is about the final: round by round, it stays open until the final locks.
    tiebreakRound: challenge.mode === 'full' ? order[0] : order[order.length - 1]
  }
}

export const isLocked = (state: LockState, round: number): boolean =>
  state.rounds.some((r) => r.round === round && r.locked)

const roundOfMatch = (bracket: Bracket, matchId: string): number | null =>
  bracket.matches.find((m) => m.id === matchId && m.section === 'main')?.round ?? null

export type Picks = Pick<SaveEntryRequest, 'picks' | 'roundPicks' | 'tiebreakGuess'>

export interface MergedPicks extends Picks {
  /** Rounds whose picks differ from the stored ones. */
  touched: number[]
  /** Rounds the request tries to change although they are closed for this entry. */
  refused: number[]
}

/**
 * The request replaces every open round. Closed rounds keep what is stored: leaving them out or
 * repeating them is fine, changing them is refused.
 */
export function mergePicks(
  bracket: Bracket,
  state: LockState,
  current: EntryRow | null,
  next: Picks
): MergedPicks {
  const closed = (round: number): boolean =>
    isLocked(state, round) || current?.earlyLocks[round] !== undefined
  const before: Picks = current ?? { picks: {}, roundPicks: {}, tiebreakGuess: null }
  const touched = new Set<number>()
  const refused = new Set<number>()

  function merge<T>(
    stored: Record<string, T>,
    sent: Record<string, T>,
    roundOf: (key: string) => number | null
  ): Record<string, T> {
    const result: Record<string, T> = {}
    for (const key of new Set([...Object.keys(stored), ...Object.keys(sent)])) {
      const round = roundOf(key)
      if (round === null) continue // a match the bracket no longer has
      const old = Object.hasOwn(stored, key) ? stored[key] : undefined
      const wanted = Object.hasOwn(sent, key) ? sent[key] : undefined
      const same = JSON.stringify(old) === JSON.stringify(wanted)
      if (closed(round)) {
        if (wanted !== undefined && !same) refused.add(round)
        if (old !== undefined) result[key] = old
      } else {
        if (!same) touched.add(round)
        if (wanted !== undefined) result[key] = wanted
      }
    }
    return result
  }

  const picks = merge(before.picks, next.picks, (id) => roundOfMatch(bracket, id))
  const roundPicks = merge(before.roundPicks, next.roundPicks, (key) =>
    bracket.rounds.some((r) => r.section === 'main' && String(r.index) === key) ? Number(key) : null
  )

  let tiebreakGuess = next.tiebreakGuess
  if (tiebreakGuess !== before.tiebreakGuess) {
    if (!closed(state.tiebreakRound)) touched.add(state.tiebreakRound)
    else {
      if (tiebreakGuess !== null) refused.add(state.tiebreakRound)
      tiebreakGuess = before.tiebreakGuess
    }
  }
  return { picks, roundPicks, tiebreakGuess, touched: [...touched], refused: [...refused] }
}

export function hasPicksFor(bracket: Bracket, entry: EntryRow, rounds: number[]): boolean {
  return (
    Object.keys(entry.picks).some((id) => rounds.includes(roundOfMatch(bracket, id) ?? -1)) ||
    Object.keys(entry.roundPicks).some((key) => rounds.includes(Number(key)))
  )
}

/**
 * An entry as `own` (its owner, or the commissioner for a guest) or someone else may see it. Others
 * get the picks of a round only once its lock time has passed; an early lock shows as a lock alone.
 */
export function viewEntry(
  bracket: Bracket,
  state: LockState | null,
  entry: EntryRow,
  own: boolean
): ChallengeEntry {
  const visible = (round: number | null): boolean =>
    own || (round !== null && state !== null && isLocked(state, round))
  const lockedRounds: Record<string, string> = {}
  for (const lock of state?.rounds ?? []) {
    const at = entry.earlyLocks[lock.round] ?? (lock.locked ? lock.at : undefined)
    if (at !== undefined) lockedRounds[lock.round] = at
  }
  return {
    id: entry.id,
    name: entry.name,
    sleeperUserId: entry.userId,
    picks: Object.fromEntries(
      Object.entries(entry.picks).filter(([id]) => visible(roundOfMatch(bracket, id)))
    ),
    roundPicks: Object.fromEntries(
      Object.entries(entry.roundPicks).filter(([key]) => visible(Number(key)))
    ),
    tiebreakGuess: visible(state?.tiebreakRound ?? null) ? entry.tiebreakGuess : null,
    lockedRounds,
    bracketRevision: entry.bracketRevision,
    origin: 'service',
    house: false,
    lateAccepted: false
  }
}
