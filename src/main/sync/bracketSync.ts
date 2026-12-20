import { withTransaction, type Db } from '@main/db/connection'
import { replaceSleeperBracket } from '@main/db/repos/brackets'
import { getSetting, SETTING_ACTIVE_LEAGUE } from '@main/db/repos/settings'
import { getNflState } from '@main/db/repos/state'
import { listTeams } from '@main/db/repos/teams'
import { bracketFromSleeper } from '@main/playoffs/fromSleeper'
import type { SleeperLeague } from '@main/sources/sleeper-types'
import type { StandingRow } from '@shared/playoffs'
import type { LeagueSettings } from '@shared/rules'
import type { SyncResult } from '@shared/types'
import { mapRules } from './mappers'
import { nowOf, runStep, SkipStep, type SyncDeps } from './step'

export const SOURCE_BRACKET_PREFIX = 'sleeper:bracket:'
export const sourceBracket = (season: number): string => `${SOURCE_BRACKET_PREFIX}${season}`

/**
 * The settings as Sleeper has them, from the stored league payload: the app's rules may be a custom
 * edit, which must not move Sleeper's own bracket.
 */
function sleeperSettings(db: Db, leagueId: string): LeagueSettings | null {
  const row = db.prepare('SELECT sleeper_raw FROM leagues WHERE league_id = ?').get(leagueId) as
    { sleeper_raw: string } | undefined
  return row ? mapRules(JSON.parse(row.sleeper_raw) as SleeperLeague, '').settings : null
}

/** Sleeper's own records (just synced), ordered by wins then points for (spec §3.3). */
export function standingsFromTeams(db: Db, leagueId: string): StandingRow[] {
  return listTeams(db, leagueId)
    .sort((x, y) => y.wins - x.wins || y.fpts - x.fpts || x.rosterId - y.rosterId)
    .map((t, i) => ({
      rosterId: t.rosterId,
      wins: t.wins,
      losses: t.losses,
      ties: t.ties,
      pointsFor: t.fpts,
      pointsAgainst: t.fptsAgainst,
      allPlayWins: 0,
      allPlayLosses: 0,
      seed: i + 1
    }))
}

/**
 * Playoffs spec §3.2: from one week before the playoffs on, every refresh stores both Sleeper
 * brackets as the active league's Sleeper bracket. An empty answer means Sleeper has not published
 * it yet: the step is `skipped` and a stored bracket stays. Before that week, or without playoffs,
 * there is no step at all: Setup shows the league group's latest entry, and a daily "too early"
 * would hide the matchups result. A failed fetch is one `error` row.
 */
export async function refreshBracket(deps: SyncDeps): Promise<SyncResult> {
  const leagueId = getSetting(deps.db, SETTING_ACTIVE_LEAGUE)
  if (!leagueId) return { steps: [] }
  const state = getNflState(deps.db)
  const season = Number(state?.season)
  const settings = sleeperSettings(deps.db, leagueId)
  const start = settings?.playoffStartWeek
  if (!state || Number.isNaN(season) || !settings || !start) return { steps: [] }
  if (state.seasonType !== 'post' && state.week < start - 1) return { steps: [] }
  const entry = await runStep(deps, sourceBracket(season), 0, true, async () => {
    const [winners, losers] = await Promise.all([
      deps.sleeper.getWinnersBracket(leagueId),
      deps.sleeper.getLosersBracket(leagueId)
    ])
    if (winners.length === 0) throw new SkipStep('bracket not published yet')
    const standings = standingsFromTeams(deps.db, leagueId)
    const bracket = bracketFromSleeper({ leagueId, season, settings, winners, losers, standings })
    const ts = nowOf(deps).toISOString()
    withTransaction(deps.db, () => replaceSleeperBracket(deps.db, bracket, ts))
    return bracket.matches.length
  })
  return { steps: [entry] }
}
