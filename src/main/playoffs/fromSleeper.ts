import type { SleeperBracketFrom, SleeperBracketMatch } from '@main/sources/sleeper-types'
import {
  DEFAULT_BRACKET_FORMAT,
  type Bracket,
  type BracketEntrant,
  type BracketMatch,
  type BracketRound,
  type BracketSection,
  type Slot,
  type StandingRow
} from '@shared/playoffs'
import type { LeagueSettings } from '@shared/rules'

export interface SleeperBracketInput {
  leagueId: string
  season: number
  /** `playoffStartWeek` is required; the round and seed types default to Sleeper's 0. */
  settings: Pick<LeagueSettings, 'playoffStartWeek' | 'playoffRoundType' | 'playoffSeedType'>
  winners: SleeperBracketMatch[]
  losers: SleeperBracketMatch[]
  /** Regular-season standings with their seeds. */
  standings: StandingRow[]
}

const ID_PREFIX: Record<BracketSection, string> = { main: 'w', consolation: 'l' }

/** Stable, so a re-synced bracket keeps its challenge. */
export const sleeperBracketId = (leagueId: string, season: number): string =>
  `sleeper:${leagueId}:${season}`

/** Sleeper's match ids start at 1 in each bracket, hence the section prefix. */
export const sleeperMatchId = (section: BracketSection, m: number): string =>
  `${ID_PREFIX[section]}${m}`

/** Weeks of the round `index` of `total`: type 1 gives the last round two weeks, type 2 every round. */
function roundWeeks(start: number, type: number, index: number, total: number): number[] {
  if (type === 2) return [start + (index - 1) * 2, start + (index - 1) * 2 + 1]
  const week = start + index - 1
  return type === 1 && index === total ? [week, week + 1] : [week]
}

function slotOf(
  section: BracketSection,
  team: SleeperBracketMatch['t1'],
  from: SleeperBracketFrom | null | undefined,
  mapped: Map<number, SleeperBracketMatch>
): Slot | null {
  const rosterId = typeof team === 'number' ? team : null
  const feed = from ?? (typeof team === 'object' ? team : null)
  const m = feed?.w ?? feed?.l
  const source = m === undefined ? undefined : mapped.get(m)
  if (feed && m !== undefined && source) {
    const byWinner = feed.w !== undefined
    // A team other than the one the feed leads to: re-seeded or moved by the commissioner.
    if (rosterId === null || rosterId === (byWinner ? source.w : source.l)) {
      const id = sleeperMatchId(section, m)
      return byWinner ? { winnerOf: id } : { loserOf: id }
    }
  }
  return rosterId === null ? null : { rosterId }
}

interface Section {
  matches: BracketMatch[]
  decided: NonNullable<Bracket['decided']>
  /** Roster ids placed directly, with the round they enter in. */
  entries: Map<number, number>
}

/** A match with a side Sleeper does not know yet (neither a team nor a feed) is left out. */
function mapSection(section: BracketSection, rows: SleeperBracketMatch[]): Section {
  const out: Section = { matches: [], decided: [], entries: new Map() }
  const mapped = new Map<number, SleeperBracketMatch>()
  for (const row of [...rows].sort((x, y) => x.r - y.r || x.m - y.m)) {
    const a = slotOf(section, row.t1, row.t1_from, mapped)
    const b = slotOf(section, row.t2, row.t2_from, mapped)
    if (!a || !b) continue
    mapped.set(row.m, row)
    const id = sleeperMatchId(section, row.m)
    out.matches.push({
      id,
      section,
      round: row.r,
      a,
      b,
      ...(typeof row.p === 'number' ? { place: row.p } : {})
    })
    if (typeof row.w === 'number' && typeof row.l === 'number')
      out.decided.push({ matchId: id, winner: row.w, loser: row.l })
    for (const slot of [a, b]) {
      if ('rosterId' in slot && !out.entries.has(slot.rosterId))
        out.entries.set(slot.rosterId, row.r)
    }
  }
  return out
}

/**
 * Spec §3.3: the main field must be the top seeds, the byes the best of them, and round 1 must pair
 * best against worst of the rest (equal seed sums). Divisions, a manual override or another
 * tiebreak in Sleeper break one of these.
 */
function seedsFit(main: Section, seedOf: Map<number, number>): boolean {
  const field = [...main.entries].map(([rosterId, round]) => ({
    seed: seedOf.get(rosterId),
    round
  }))
  const size = field.length
  if (size === 0) return false
  const seeds = new Set(field.map((f) => f.seed))
  for (let seed = 1; seed <= size; seed++) if (!seeds.has(seed)) return false
  const byes = field.filter((f) => f.round > 1)
  if (byes.some((f) => (f.seed ?? Infinity) > byes.length)) return false
  return main.matches
    .filter((m) => m.round === 1)
    .every((m) => {
      if (!('rosterId' in m.a) || !('rosterId' in m.b)) return false
      const sum = (seedOf.get(m.a.rosterId) ?? 0) + (seedOf.get(m.b.rosterId) ?? 0)
      return sum === byes.length + size + 1
    })
}

/**
 * Spec §3–4: Sleeper's two brackets as one `Bracket`. Results are Sleeper's own (`decided`), never
 * recomputed. `place` is relative to its section: a consolation final is place 1 of the
 * consolation. Throws without a playoff start week.
 */
export function bracketFromSleeper(input: SleeperBracketInput): Bracket {
  const { leagueId, season, settings, standings } = input
  const start = settings.playoffStartWeek
  if (!start) throw new Error('The league has no playoff start week')

  const main = mapSection('main', input.winners)
  const consolation = mapSection('consolation', input.losers)
  const sections: [BracketSection, Section][] = [
    ['main', main],
    ['consolation', consolation]
  ]

  const seedOf = new Map(standings.map((s) => [s.rosterId, s.seed]))
  let unseeded = Math.max(0, ...seedOf.values())
  const entrants: BracketEntrant[] = sections
    .flatMap(([, s]) => [...s.entries.keys()])
    .filter((id, i, all) => all.indexOf(id) === i)
    // A team missing from the standings goes after every ranked one.
    .map((rosterId) => ({ rosterId, seed: seedOf.get(rosterId) ?? ++unseeded }))
    .sort((x, y) => x.seed - y.seed)

  // Counted from the raw rows, so a round still left out above does not shift the weeks.
  const total = Math.max(0, ...input.winners.map((m) => m.r), ...input.losers.map((m) => m.r))
  const rounds: BracketRound[] = sections.flatMap(([section, s]) =>
    [...new Set(s.matches.map((m) => m.round))].map((index) => ({
      section,
      index,
      weeks: roundWeeks(start, settings.playoffRoundType ?? 0, index, total),
      kind: 'h2h' as const
    }))
  )

  return {
    id: sleeperBracketId(leagueId, season),
    leagueId,
    season,
    name: 'Sleeper',
    source: 'sleeper',
    official: false,
    entrants,
    rounds,
    matches: [...main.matches, ...consolation.matches],
    format: {
      ...DEFAULT_BRACKET_FORMAT,
      reseed: settings.playoffSeedType === 1,
      lineup: 'starters'
    },
    overrides: [],
    decided: [...main.decided, ...consolation.decided],
    seedsKnown: seedsFit(main, seedOf),
    revision: 1
  }
}
