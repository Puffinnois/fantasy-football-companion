/** Bracket-challenge picks on the bracket (playoffs spec §6): who can be picked, where, and marks. */
import {
  DEFAULT_ROUND_POINTS,
  type Bracket,
  type BracketMatch,
  type ChallengeEntry,
  type ChallengeSettings,
  type LeaderboardRow,
  type ResolvedBracket,
  type Slot
} from '@shared/playoffs'
import type { ChallengeView, EntryProblemView } from '@shared/playoffsApi'
import { sectionRounds } from './playoffsView'

export type Mode = ChallengeSettings['mode']

/** The matches a member picks: the main section without its placement games, in round order. */
export function pickableMatches(bracket: Bracket): BracketMatch[] {
  return bracket.matches
    .filter((m) => m.section === 'main' && (m.place === undefined || m.place === 1))
    .sort((a, b) => a.round - b.round)
}

export interface Pair {
  a: number | null
  b: number | null
}

/**
 * The two teams to choose from in each match. Full bracket: whoever the entry's own earlier picks
 * send there. Round by round: the teams that are really in it.
 */
export function pickTeams(
  bracket: Bracket,
  resolved: ResolvedBracket,
  mode: Mode,
  picks: Record<string, number>
): Map<string, Pair> {
  const out = new Map<string, Pair>()
  if (mode === 'byRound') {
    for (const m of resolved.matches) out.set(m.id, { a: m.a.rosterId, b: m.b.rosterId })
    return out
  }
  const side = (s: Slot): number | null => {
    if ('rosterId' in s) return s.rosterId
    if ('seed' in s) return bracket.entrants.find((e) => e.seed === s.seed)?.rosterId ?? null
    if ('winnerOf' in s) return picks[s.winnerOf] ?? null
    return null
  }
  for (const m of pickableMatches(bracket)) out.set(m.id, { a: side(m.a), b: side(m.b) })
  return out
}

/**
 * Picks `team` in a match, or takes the pick back when it was already there. In full mode a later
 * pick that no longer follows from the earlier ones is dropped.
 */
export function applyPick(
  bracket: Bracket,
  resolved: ResolvedBracket,
  mode: Mode,
  picks: Record<string, number>,
  matchId: string,
  team: number
): Record<string, number> {
  const next = { ...picks }
  if (next[matchId] === team) delete next[matchId]
  else next[matchId] = team
  if (mode === 'byRound') return next
  // Round order: dropping a pick empties the side it fed before that match is looked at.
  for (const m of pickableMatches(bracket)) {
    const pair = pickTeams(bracket, resolved, mode, next).get(m.id)
    if (next[m.id] !== undefined && pair?.a !== next[m.id] && pair?.b !== next[m.id])
      delete next[m.id]
  }
  return next
}

/** Adds or removes a team in a points round; a full set takes no more. */
export function toggleRoundPick(picked: number[], team: number, advance: number): number[] {
  if (picked.includes(team)) return picked.filter((id) => id !== team)
  return picked.length >= advance ? picked : [...picked, team]
}

const lastRound = (bracket: Bracket): number => sectionRounds(bracket, 'main').at(-1)?.index ?? 0

/**
 * The main rounds that can be picked now. Full bracket: all of them until round 1 locks. Round by
 * round: the first unlocked round, once at least one of its pairings is known.
 */
export function openRounds(
  bracket: Bracket,
  resolved: ResolvedBracket,
  mode: Mode,
  lockedRounds: number[]
): number[] {
  const rounds = sectionRounds(bracket, 'main')
  if (mode === 'full') return lockedRounds.includes(1) ? [] : rounds.map((r) => r.index)
  const next = rounds.find((r) => !lockedRounds.includes(r.index))
  if (!next) return []
  const known =
    next.kind === 'points'
      ? resolved.pointsRounds.some(
          (r) =>
            r.section === 'main' &&
            r.round === next.index &&
            r.rows.length > 0 &&
            r.rows.every((x) => x.rosterId !== null)
        )
      : resolved.matches.some(
          (m) =>
            m.section === 'main' &&
            m.round === next.index &&
            m.a.rosterId !== null &&
            m.b.rosterId !== null
        )
  return known ? [next.index] : []
}

/** The tiebreak guess is about the final, so it stays open as long as the last round does. */
export function tiebreakOpen(bracket: Bracket, mode: Mode, lockedRounds: number[]): boolean {
  return !lockedRounds.includes(mode === 'full' ? 1 : lastRound(bracket))
}

export type PickMark = 'right' | 'wrong' | 'pending'

/** Teams beaten or cut in the main section up to and including `round`. */
function outBy(bracket: Bracket, resolved: ResolvedBracket, round: number): Set<number> {
  const out = new Set<number>()
  const counted = new Set(pickableMatches(bracket).map((m) => m.id))
  for (const m of resolved.matches)
    if (counted.has(m.id) && m.round <= round && m.loser !== null) out.add(m.loser)
  for (const r of resolved.pointsRounds)
    if (r.section === 'main' && r.round <= round)
      for (const row of r.rows)
        if (row.advanced === false && row.rosterId !== null) out.add(row.rosterId)
  return out
}

/** How an entry's pick in a match is doing; null without one. A beaten team's later picks are wrong. */
export function matchMark(
  bracket: Bracket,
  resolved: ResolvedBracket,
  entry: ChallengeEntry,
  matchId: string
): PickMark | null {
  const pick = entry.picks[matchId]
  const match = resolved.matches.find((m) => m.id === matchId)
  if (pick === undefined || !match) return null
  if (match.winner !== null) return match.winner === pick ? 'right' : 'wrong'
  return outBy(bracket, resolved, match.round).has(pick) ? 'wrong' : 'pending'
}

export function roundMark(
  resolved: ResolvedBracket,
  entry: ChallengeEntry,
  round: number,
  team: number
): PickMark | null {
  if (!entry.roundPicks[round]?.includes(team)) return null
  const row = resolved.pointsRounds
    .find((r) => r.section === 'main' && r.round === round)
    ?.rows.find((r) => r.rosterId === team)
  if (!row) return 'wrong'
  return row.advanced === null ? 'pending' : row.advanced ? 'right' : 'wrong'
}

/** How many picks the open rounds ask for, and how many are made. */
export function pickProgress(
  bracket: Bracket,
  resolved: ResolvedBracket,
  open: number[],
  entry: Pick<ChallengeEntry, 'picks' | 'roundPicks'>
): { made: number; of: number } {
  let made = 0
  let of = 0
  for (const m of pickableMatches(bracket)) {
    if (!open.includes(m.round)) continue
    of++
    if (entry.picks[m.id] !== undefined) made++
  }
  for (const r of resolved.pointsRounds) {
    if (r.section !== 'main' || !open.includes(r.round)) continue
    of += r.advance
    made += entry.roundPicks[r.round]?.length ?? 0
  }
  return { made, of }
}

export function newEntry(bracket: Bracket, name: string, id: string): ChallengeEntry {
  return {
    id,
    name: name.trim(),
    sleeperUserId: null,
    picks: {},
    roundPicks: {},
    tiebreakGuess: null,
    lockedRounds: {},
    bracketRevision: bracket.revision,
    origin: 'local',
    house: false,
    lateAccepted: false
  }
}

/** A stale entry starts over: its picks name matches of a bracket that has changed. */
export function renewEntry(bracket: Bracket, entry: ChallengeEntry): ChallengeEntry {
  return { ...newEntry(bracket, entry.name, entry.id), sleeperUserId: entry.sleeperUserId }
}

/** The set-up form's starting values; main fills the lock times from the NFL schedule. */
export function settingsDraft(bracket: Bracket, view: ChallengeView): ChallengeSettings {
  const count = sectionRounds(bracket, 'main').length
  const base = view.settings?.roundPoints ?? DEFAULT_ROUND_POINTS
  const roundPoints = base.slice(0, count)
  while (roundPoints.length < count) roundPoints.push((roundPoints.at(-1) ?? 0.5) * 2)
  const mode = view.settings?.mode
  return {
    bracketId: bracket.id,
    mode: mode && view.allowedModes.includes(mode) ? mode : (view.allowedModes[0] ?? 'byRound'),
    roundPoints,
    upsetBonus: view.settings?.upsetBonus ?? false,
    tiebreak: view.settings?.tiebreak ?? true,
    locks: view.settings?.locks ?? []
  }
}

export function problemsFor(
  problems: EntryProblemView[],
  where: { matchId: string } | { round: number }
): string[] {
  return problems
    .filter((p) =>
      'matchId' in where
        ? p.matchId === where.matchId
        : p.matchId === undefined && p.round === where.round
    )
    .map((p) => p.message)
}

export interface BoardRow {
  row: LeaderboardRow
  entry: ChallengeEntry | null
}

/** The leaderboard with each row's entry, in main's order. */
export function boardRows(view: ChallengeView): BoardRow[] {
  return view.leaderboard.map((row) => ({
    row,
    entry: view.entries.find((e) => e.id === row.entryId) ?? null
  }))
}
