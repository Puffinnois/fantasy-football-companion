/** Pure view helpers of the Playoffs screen (playoffs spec §9): labels, states, matchup rows, odds. */
import type {
  Bracket,
  BracketRound,
  BracketSection,
  LineupRule,
  MatchState,
  ResolvedBracket,
  ResolvedMatch,
  ResolvedSide,
  SeedRule,
  Slot,
  TeamOdds,
  Tiebreaker
} from '@shared/playoffs'
import type {
  BracketSummary,
  MatchPlayer,
  MatchTeamWeek,
  PlayoffsOverview,
  PlayoffsTeam
} from '@shared/playoffsApi'

export const SEED_RULES: { value: SeedRule; label: string }[] = [
  { value: 'record', label: 'Record' },
  { value: 'pointsFor', label: 'Points for' },
  { value: 'allPlay', label: 'All-play record' },
  { value: 'strength', label: 'Roster strength' },
  { value: 'manual', label: 'By hand' }
]

export const LINEUP_RULES: { value: LineupRule; label: string; help: string }[] = [
  { value: 'starters', label: 'Starters', help: 'The lineup set on Sleeper counts.' },
  {
    value: 'startersElseOptimal',
    label: 'Starters, or best',
    help: 'The best possible lineup counts when a starting slot was empty or a starter was out.'
  },
  { value: 'optimal', label: 'Best lineup', help: 'The best possible lineup counts.' }
]

export const TIEBREAKERS: { value: Tiebreaker; label: string }[] = [
  { value: 'bench', label: 'Bench points' },
  { value: 'higherSeed', label: 'Higher seed' },
  { value: 'seasonPoints', label: 'Season points' }
]

export const tiebreakerLabel = (t: Tiebreaker): string =>
  TIEBREAKERS.find((x) => x.value === t)?.label ?? t

export const one = (n: number): string => n.toFixed(1)

export function weeksLabel(weeks: number[]): string {
  if (weeks.length === 0) return ''
  return weeks.length === 1 ? `Week ${weeks[0]}` : `Weeks ${weeks[0]}–${weeks[weeks.length - 1]}`
}

/** The week of a match the Lineup screen opens on: the current one, else the nearest. */
export function lineupWeek(weeks: number[], nflWeek: number): number {
  return Math.min(Math.max(...weeks), Math.max(Math.min(...weeks), nflWeek))
}

/** Below this the text of a saved picture gets hard to read (13.5 px names at about 10 px). */
export const READABLE_SCALE = 0.75

/** How much a bracket shrinks to fit the room; it is never enlarged. */
export function imageScale(
  drawn: { width: number; height: number },
  room: { width: number; height: number }
): number {
  if (drawn.width <= 0 || drawn.height <= 0 || room.width <= 0 || room.height <= 0) return 1
  return Math.min(1, room.width / drawn.width, room.height / drawn.height)
}

export function sectionRounds(
  bracket: Pick<Bracket, 'rounds'>,
  section: BracketSection
): BracketRound[] {
  return bracket.rounds.filter((r) => r.section === section).sort((a, b) => a.index - b.index)
}

const FROM_THE_END = ['Final', 'Semi-finals', 'Quarter-finals']

/** "Final", "Semi-finals", "Quarter-finals", else "Round 1"; a points round says so. */
export function roundTitle(round: Pick<BracketRound, 'index' | 'kind'>, count: number): string {
  if (round.kind === 'points') return 'Points round'
  return FROM_THE_END[count - round.index] ?? `Round ${round.index}`
}

/** The main round being played (or next), for the masthead. */
export function currentRoundLabel(
  bracket: Bracket,
  nflWeek: number,
  seasonComplete: boolean
): string | null {
  const rounds = sectionRounds(bracket, 'main')
  if (rounds.length === 0) return null
  if (!seasonComplete) {
    const now = rounds.find((r) => Math.max(...r.weeks) >= nflWeek)
    if (now) {
      const title = roundTitle(now, rounds.length)
      return nflWeek < Math.min(...now.weeks)
        ? `${title} from week ${now.weeks[0]}`
        : `${title} · ${weeksLabel(now.weeks)}`
    }
  }
  return 'Playoffs over'
}

export function teamName(teams: PlayoffsTeam[], rosterId: number | null): string | null {
  if (rosterId === null) return null
  return teams.find((t) => t.rosterId === rosterId)?.name ?? `Team ${rosterId}`
}

/** What stands in for a team that is not known yet. */
export function slotPlaceholder(slot: Slot, reseed = false): string {
  if ('qualifier' in slot) return `No. ${slot.qualifier.rank} of round ${slot.qualifier.round}`
  if (reseed) return 'To be decided'
  if ('loserOf' in slot) return 'Loser to be decided'
  if ('winnerOf' in slot) return 'Winner to be decided'
  return 'To be decided'
}

/** "Projected" only where projections stand in for scores; an undecided match is just upcoming. */
export function stateLabel(match: Pick<ResolvedMatch, 'state' | 'a' | 'b'>): string {
  if (match.state !== 'scheduled') return match.state === 'final' ? 'Final' : 'Live'
  return match.a.projected !== null || match.b.projected !== null ? 'Projected' : 'Upcoming'
}

/** The number next to a team: its score, or its projection before the round starts. */
export function sideNumber(
  side: Pick<ResolvedSide, 'score' | 'projected'>,
  state: MatchState
): { text: string; projection: boolean } {
  if (state !== 'scheduled' && side.score !== null)
    return { text: one(side.score), projection: false }
  if (state !== 'final' && side.projected !== null)
    return { text: one(side.projected), projection: true }
  return { text: '—', projection: false }
}

/** Chip on a match settled by something other than the score. */
export function decisionNote(match: ResolvedMatch): { label: string; title: string } | null {
  if (match.decidedBy === 'override')
    return { label: 'Set by hand', title: match.overrideNote || 'Result set by the commissioner' }
  if (match.decidedBy === 'tiebreak')
    return {
      label: 'Tiebreak',
      title: match.tiebreaker
        ? `Level on score; decided by ${tiebreakerLabel(match.tiebreaker).toLowerCase()}`
        : 'Level on score'
    }
  return null
}

const ORDINAL: Record<number, string> = { 3: 'Third place', 5: 'Fifth place', 7: 'Seventh place' }

export function placeLabel(match: Pick<ResolvedMatch, 'place' | 'section'>): string | null {
  if (match.place === undefined) return null
  if (match.place === 1) return match.section === 'main' ? 'Championship' : 'Consolation final'
  return ORDINAL[match.place] ?? `Place ${match.place}`
}

export interface MyPath {
  /** Matches my team plays in. */
  played: Set<string>
  /** Matches it reaches if it keeps winning. */
  ahead: Set<string>
}

/** My team's matches, and the ones after them while it is still in. */
export function myPath(bracket: Bracket, resolved: ResolvedBracket, me: number | null): MyPath {
  const path: MyPath = { played: new Set(), ahead: new Set() }
  if (me === null) return path
  const byId = new Map(resolved.matches.map((m) => [m.id, m]))
  for (const m of resolved.matches)
    if (m.a.rosterId === me || m.b.rosterId === me) path.played.add(m.id)
  // Re-seeding pairs later rounds afresh, so nothing after the known matches can be told.
  if (bracket.format.reseed) return path
  for (const m of [...bracket.matches].sort((a, b) => a.round - b.round)) {
    if (path.played.has(m.id)) continue
    const fed = [m.a, m.b].some((s) => {
      if (!('winnerOf' in s)) return false
      if (path.ahead.has(s.winnerOf)) return true
      return path.played.has(s.winnerOf) && byId.get(s.winnerOf)?.winner === null
    })
    if (fed) path.ahead.add(m.id)
  }
  return path
}

export interface LineupRow {
  slot: string
  a: MatchPlayer | null
  b: MatchPlayer | null
}

/** Both lineups side by side: the nth QB beside the nth QB, in the order the slots come. */
export function lineupRows(
  a: MatchTeamWeek | null,
  b: MatchTeamWeek | null
): { counted: LineupRow[]; bench: LineupRow[] } {
  const counted: LineupRow[] = []
  const place = (side: 'a' | 'b', players: MatchPlayer[]): void => {
    for (const p of players) {
      const row = counted.find((r) => r.slot === p.slot && r[side] === null)
      if (row) row[side] = p
      else counted.push({ slot: p.slot, a: null, b: null, [side]: p })
    }
  }
  const split = (t: MatchTeamWeek | null, on: boolean): MatchPlayer[] =>
    (t?.players ?? []).filter((p) => p.counted === on)
  place('a', split(a, true))
  place('b', split(b, true))
  const benchA = split(a, false)
  const benchB = split(b, false)
  const bench = Array.from({ length: Math.max(benchA.length, benchB.length) }, (_, i) => ({
    slot: 'BN',
    a: benchA[i] ?? null,
    b: benchB[i] ?? null
  }))
  return { counted, bench }
}

export function lineupRuleLine(rule: LineupRule): string {
  return LINEUP_RULES.find((r) => r.value === rule)?.help ?? ''
}

/** Is any result in? Then a change of shape rewrites results and invalidates picks (spec §9.3). */
export function hasFinalRound(resolved: ResolvedBracket): boolean {
  return (
    resolved.matches.some((m) => m.state === 'final' || m.winner !== null) ||
    resolved.pointsRounds.some((r) => r.state === 'final')
  )
}

/** The switcher's tabs, in the order main sends them, then "New bracket". */
export const NEW_BRACKET = 'new'
export function bracketTabs(
  brackets: BracketSummary[],
  canCreate: boolean
): { key: string; label: string }[] {
  const tabs = brackets.map((b) => ({
    key: b.id,
    label: b.official ? `★ ${b.name}` : b.source === 'sleeper' ? 'Sleeper' : b.name
  }))
  return canCreate ? [...tabs, { key: NEW_BRACKET, label: '+ New bracket' }] : tabs
}

export type ScreenState = 'noLeague' | 'noPlayoffs' | 'notPublished' | 'ready'

/** Spec §9.2: what the page shows when there is no bracket to open. */
export function screenState(overview: PlayoffsOverview): ScreenState {
  if (overview.leagueId === null) return 'noLeague'
  if (overview.brackets.length > 0) return 'ready'
  return overview.sleeper.startWeek === null ? 'noPlayoffs' : 'notPublished'
}

export interface OddsRow {
  rosterId: number
  name: string
  isMe: boolean
  advance: string[]
  title: string
}

/** "43%", "<1%" for a slim chance, ">99%" for a near-certain one. */
export function pct(p: number): string {
  if (p > 0 && p < 0.01) return '<1%'
  if (p < 1 && p > 0.99) return '>99%'
  return `${Math.round(p * 100)}%`
}

/** Best title chance first; level teams by how far they get, then by name. */
export function oddsRows(odds: TeamOdds[], teams: PlayoffsTeam[]): OddsRow[] {
  const reach = (o: TeamOdds): number => o.advance.reduce((sum, p) => sum + p, 0)
  const name = (o: TeamOdds): string => teamName(teams, o.rosterId) ?? ''
  return [...odds]
    .sort(
      (a, b) => b.title - a.title || reach(b) - reach(a) || name(a).localeCompare(name(b), 'en')
    )
    .map((o) => ({
      rosterId: o.rosterId,
      name: name(o),
      isMe: teams.some((t) => t.rosterId === o.rosterId && t.isMe),
      advance: o.advance.map(pct),
      title: pct(o.title)
    }))
}

/** The champion once the main final is decided. */
export function champion(resolved: ResolvedBracket): number | null {
  return resolved.places.find((p) => p.section === 'main' && p.place === 1)?.rosterId ?? null
}
