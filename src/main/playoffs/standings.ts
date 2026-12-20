import { round2 } from '@main/db/repos/points'
import type { SeedRule, StandingRow } from '@shared/playoffs'

/** One team's regular-season week, as stored from Sleeper's matchups. */
export interface WeeklyRow {
  week: number
  rosterId: number
  /** Rosters sharing a matchup id play each other; null when the team had no opponent. */
  matchupId: number | null
  points: number
}

export interface StandingsOptions {
  /** Only weeks before this one count. */
  playoffStartWeek: number
  /** `league_average_match`: one extra result per week against the league median. */
  medianGame: boolean
}

export type Standing = Omit<StandingRow, 'seed'>

function groupBy<K, T>(items: T[], key: (item: T) => K): Map<K, T[]> {
  const out = new Map<K, T[]>()
  for (const item of items) {
    const k = key(item)
    const list = out.get(k)
    if (list) list.push(item)
    else out.set(k, [item])
  }
  return out
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
}

function addResult(team: Standing, own: number, other: number): void {
  if (own > other) team.wins++
  else if (own < other) team.losses++
  else team.ties++
}

/**
 * Spec §3.3: the regular-season table, by roster id. A week in which nobody scored has not been
 * played and is skipped. A score equal to another team's is neither a win nor a loss in all-play.
 */
export function computeStandings(rows: WeeklyRow[], options: StandingsOptions): Standing[] {
  const teams = new Map<number, Standing>()
  for (const { rosterId } of rows) {
    if (teams.has(rosterId)) continue
    teams.set(rosterId, {
      rosterId,
      wins: 0,
      losses: 0,
      ties: 0,
      pointsFor: 0,
      pointsAgainst: 0,
      allPlayWins: 0,
      allPlayLosses: 0
    })
  }

  const regular = rows.filter((r) => r.week < options.playoffStartWeek)
  for (const week of groupBy(regular, (r) => r.week).values()) {
    if (week.every((r) => r.points === 0)) continue
    const middle = median(week.map((r) => r.points))
    const games = groupBy(week, (r) => r.matchupId)
    for (const row of week) {
      const team = teams.get(row.rosterId)!
      team.pointsFor += row.points
      for (const other of week) {
        if (row.points > other.points) team.allPlayWins++
        else if (row.points < other.points) team.allPlayLosses++
      }
      if (options.medianGame) addResult(team, row.points, middle)
      const game = row.matchupId === null ? [] : games.get(row.matchupId)!
      if (game.length !== 2) continue
      const opponent = game[0] === row ? game[1] : game[0]
      team.pointsAgainst += opponent.points
      addResult(team, row.points, opponent.points)
    }
  }

  return [...teams.values()]
    .map((t) => ({
      ...t,
      pointsFor: round2(t.pointsFor) ?? 0,
      pointsAgainst: round2(t.pointsAgainst) ?? 0
    }))
    .sort((a, b) => a.rosterId - b.rosterId)
}

/**
 * Seeds under a rule. Every rule falls back to points for, then the roster id, so the order never
 * depends on the input's. `manual` keeps the order given. `strength` needs the map; a team missing
 * from it goes last.
 */
export function seedBy(
  rule: SeedRule,
  standings: Standing[],
  strength?: Record<number, number>
): StandingRow[] {
  if (rule === 'strength' && !strength) throw new Error('Seeding by strength needs team strengths.')
  const strengthOf = (t: Standing): number => strength?.[t.rosterId] ?? -Number.MAX_VALUE
  const compare: Record<SeedRule, (a: Standing, b: Standing) => number> = {
    record: (a, b) => b.wins - a.wins,
    pointsFor: () => 0,
    allPlay: (a, b) => b.allPlayWins - a.allPlayWins || a.allPlayLosses - b.allPlayLosses,
    strength: (a, b) => strengthOf(b) - strengthOf(a),
    manual: () => 0
  }
  const ordered =
    rule === 'manual'
      ? standings
      : [...standings].sort(
          (a, b) => compare[rule](a, b) || b.pointsFor - a.pointsFor || a.rosterId - b.rosterId
        )
  return ordered.map((t, i) => ({ ...t, seed: i + 1 }))
}
