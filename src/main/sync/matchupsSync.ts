import { withTransaction } from '@main/db/connection'
import {
  matchupsWeekFinalAt,
  replaceMatchupsWeek,
  type MatchupRecord
} from '@main/db/repos/matchups'
import { getNflState } from '@main/db/repos/state'
import type { SleeperMatchup } from '@main/sources/sleeper-types'
import { LAST_WEEK } from '@main/value/series'
import type { NflState, SyncLogEntry } from '@shared/types'
import { nowOf, runStep, SkipStep, type SyncDeps } from './step'

export const SOURCE_MATCHUPS_PREFIX = 'sleeper:matchups:'
export const sourceMatchups = (season: number): string => `${SOURCE_MATCHUPS_PREFIX}${season}`

/** A week stored after it ended is re-fetched this rarely; every other week on every refresh. */
export const MATCHUPS_PAST_FRESHNESS_MS = 30 * 24 * 60 * 60 * 1000

function mapPlayersPoints(raw: SleeperMatchup['players_points']): Record<string, number> | null {
  if (!raw) return null
  return Object.fromEntries(Object.entries(raw).filter(([, v]) => typeof v === 'number'))
}

/**
 * The first week that is not known to be over. Sleeper can move `week` and `display_week` at
 * different times, so a week counts as over only when both are past it; in the NFL postseason
 * (which counts its weeks from 1 again) all of them are.
 */
function firstOpenWeek(state: NflState): number {
  if (state.seasonType === 'post') return LAST_WEEK + 1
  return Math.min(Math.max(Math.min(state.week, state.displayWeek), 1), LAST_WEEK)
}

export function mapMatchups(items: SleeperMatchup[]): MatchupRecord[] {
  return items.map((m) => ({
    rosterId: m.roster_id,
    matchupId: m.matchup_id ?? null,
    starters: m.starters ?? [],
    players: m.players ?? [],
    points: m.points ?? 0,
    playersPoints: mapPlayersPoints(m.players_points)
  }))
}

/**
 * Spec §3.3: one step for the current season's 18 weeks. A past week is skipped only if
 * it was stored after it ended (a week fetched while being played holds partial scores) and less
 * than MATCHUPS_PAST_FRESHNESS_MS ago, unless forced; an empty answer clears the week.
 * Never throws — a failure is one `error` row, and the weeks written before it stay.
 */
export async function refreshMatchups(
  deps: SyncDeps,
  leagueId: string,
  force: boolean
): Promise<SyncLogEntry> {
  const state = getNflState(deps.db)
  const season = Number(state?.season)
  return runStep(deps, sourceMatchups(season), 0, true, async () => {
    if (!state || Number.isNaN(season)) throw new SkipStep('NFL state unknown')
    const openWeek = firstOpenWeek(state)
    const now = nowOf(deps).getTime()
    let fetched = 0
    const teams = new Set<number>()
    for (let week = 1; week <= LAST_WEEK; week++) {
      const final = week < openWeek
      if (!force && final) {
        const stored = matchupsWeekFinalAt(deps.db, leagueId, season, week)
        if (stored && now - new Date(stored).getTime() < MATCHUPS_PAST_FRESHNESS_MS) continue
      }
      const records = mapMatchups(await deps.sleeper.getMatchups(leagueId, week))
      const ts = nowOf(deps).toISOString()
      withTransaction(deps.db, () =>
        replaceMatchupsWeek(deps.db, leagueId, season, week, records, ts, final)
      )
      fetched++
      for (const r of records) teams.add(r.rosterId)
    }
    return { rows: fetched, message: `${fetched} weeks fetched, ${teams.size} teams` }
  })
}
