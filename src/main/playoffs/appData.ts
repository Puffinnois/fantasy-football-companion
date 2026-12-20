import type { Db } from '@main/db/connection'
import { getLeague, leagueRosterPositions } from '@main/db/repos/leagues'
import { listMatchups, matchupsWeekFinalAt, type MatchupRow } from '@main/db/repos/matchups'
import { getRules } from '@main/db/repos/rules'
import { getNflState } from '@main/db/repos/state'
import { listRegularSeasonGames } from '@main/db/repos/stats'
import { listTeams } from '@main/db/repos/teams'
import type { LineupBuild } from '@main/lineup/build'
import { RESERVE_SLOTS } from '@main/lineup/optimal'
import type { SleeperLeague } from '@main/sources/sleeper-types'
import { mapRules } from '@main/sync/mappers'
import { LAST_WEEK } from '@main/value/series'
import type { Bracket, ResolveContext, StandingRow } from '@shared/playoffs'
import type { LeagueSettings, Rules } from '@shared/rules'
import { kickoffIso } from '@shared/time'
import type { NflState, Team } from '@shared/types'
import { computeStandings, seedBy, type Standing, type WeeklyRow } from './standings'

/** What the playoffs app layer needs from the outside; tests pass their own clock and lineups. */
export interface PlayoffsDeps {
  db: Db
  /** The active league, null before an import. */
  leagueId: () => string | null
  /** The Lineup screen's build for a season, from its cache. */
  lineup: (leagueId: string, season: number) => LineupBuild
  now?: () => Date
}

export interface PlayerInfo {
  id: string
  name: string
  position: string | null
  team: string | null
  injuryStatus: string | null
}

/** The stored league data every playoffs view is computed from; loaded once per data change. */
export interface PlayoffsData {
  leagueId: string
  season: number
  teams: Team[]
  /** The league's scoring and settings as Sleeper has them: the app's own rules may be edited. */
  sleeperRules: Rules | null
  settings: LeagueSettings | null
  /** One entry per starting slot, in the order of Sleeper's `starters`. */
  startingSlots: string[]
  /** week → roster id → row. */
  matchups: Map<number, Map<number, MatchupRow>>
  /** The first week not known to be over, 1 to 18. */
  nflWeek: number
  seasonComplete: boolean
  /** Past weeks whose stored scores were fetched while they were being played. */
  partialWeeks: Set<number>
  standings: Standing[]
  /** `standings` seeded by record (spec §3.3). */
  seeds: StandingRow[]
  players: Map<string, PlayerInfo>
  /** week → its first NFL kickoff, ISO 8601. */
  kickoffs: Map<number, string>
  lineup: () => LineupBuild
  /** Player points by scoring and week, filled as they are asked for (`appScores.ts`). */
  pointsMemo: Map<string, Map<string, number>>
}

/** The raw league payload as rules, the same source the bracket sync reads. */
function sleeperRulesOf(db: Db, leagueId: string): Rules | null {
  const row = db.prepare('SELECT sleeper_raw FROM leagues WHERE league_id = ?').get(leagueId) as
    { sleeper_raw: string } | undefined
  if (!row) return null
  try {
    return mapRules(JSON.parse(row.sleeper_raw) as SleeperLeague, '')
  } catch {
    return null
  }
}

/**
 * Where the season stands. Sleeper can move `week` and `display_week` at different times, so a week
 * is over only when both are past it, as in the matchups sync. In the postseason Sleeper counts its
 * weeks from 1 again: the fantasy season is then complete.
 */
function seasonPosition(
  season: number,
  state: NflState | null
): Pick<PlayoffsData, 'nflWeek' | 'seasonComplete'> {
  if (!state || Number(state.season) < season) return { nflWeek: 1, seasonComplete: false }
  const over = state.seasonType !== 'regular' && state.seasonType !== 'pre'
  if (over || Number(state.season) > season) return { nflWeek: LAST_WEEK, seasonComplete: true }
  const week = Math.min(state.week, state.displayWeek)
  return { nflWeek: Math.min(Math.max(week, 1), LAST_WEEK), seasonComplete: false }
}

function listPlayerInfo(db: Db): Map<string, PlayerInfo> {
  const rows = db
    .prepare('SELECT player_id, full_name, position, team, injury_status FROM players')
    .all() as unknown as {
    player_id: string
    full_name: string
    position: string | null
    team: string | null
    injury_status: string | null
  }[]
  return new Map(
    rows.map((r) => [
      r.player_id,
      {
        id: r.player_id,
        name: r.full_name,
        // As in the lineup model: a fullback fills the running back slots.
        position: r.position === 'FB' ? 'RB' : r.position,
        team: r.team,
        injuryStatus: r.injury_status
      }
    ])
  )
}

function firstKickoffs(db: Db, season: number): Map<number, string> {
  const out = new Map<number, string>()
  for (const g of listRegularSeasonGames(db, season)) {
    const at = kickoffIso(g.gameday, g.gametime)
    const first = out.get(g.week)
    if (at && (!first || at < first)) out.set(g.week, at)
  }
  return out
}

export function loadPlayoffsData(deps: PlayoffsDeps, leagueId: string): PlayoffsData {
  const { db } = deps
  const league = getLeague(db, leagueId)
  if (!league) throw new Error('No league imported')
  const season = Number(league.season)
  const teams = listTeams(db, leagueId)
  const sleeperRules = sleeperRulesOf(db, leagueId) ?? getRules(db, leagueId)
  const settings = sleeperRules?.settings ?? null
  const state = getNflState(db)
  const position = seasonPosition(season, state)
  const isOver = (week: number): boolean => position.seasonComplete || week < position.nflWeek

  const rows = listMatchups(db, leagueId, season)
  const matchups = new Map<number, Map<number, MatchupRow>>()
  for (const row of rows) {
    const week = matchups.get(row.week) ?? new Map<number, MatchupRow>()
    matchups.set(row.week, week.set(row.rosterId, row))
  }
  // A finished season is no longer synced, so only the running one can still have its weeks fixed.
  const partialWeeks = new Set(
    Number(state?.season) === season
      ? [...matchups.keys()].filter(
          (week) => isOver(week) && matchupsWeekFinalAt(db, leagueId, season, week) === null
        )
      : []
  )

  const played = rows.filter((r) => isOver(r.week))
  // A week without points counts for nothing, and lists teams that have no stored week yet.
  const everyTeam = teams.map((t): WeeklyRow => {
    return { week: 0, rosterId: t.rosterId, matchupId: null, points: 0 }
  })
  const standings = computeStandings([...everyTeam, ...played], {
    playoffStartWeek: settings?.playoffStartWeek || LAST_WEEK + 1,
    medianGame: settings?.leagueAverageMatch === true
  })
  const slots =
    leagueRosterPositions(db, leagueId) ??
    (sleeperRules?.rosterSlots ?? []).flatMap((s) => new Array<string>(s.count).fill(s.slot))

  let lineup: LineupBuild | undefined
  return {
    leagueId,
    season,
    teams,
    sleeperRules,
    settings,
    startingSlots: slots.filter((s) => !RESERVE_SLOTS.has(s)),
    matchups,
    ...position,
    partialWeeks,
    standings,
    seeds: seedBy('record', standings),
    players: listPlayerInfo(db),
    kickoffs: firstKickoffs(db, season),
    lineup: () => (lineup ??= deps.lineup(leagueId, season)),
    pointsMemo: new Map()
  }
}

export function bracketWeeks(bracket: Pick<Bracket, 'rounds'>): number[] {
  return [...new Set(bracket.rounds.flatMap((r) => r.weeks))].sort((a, b) => a - b)
}

/**
 * What the resolver needs to know about the season. A bracket week whose scores were stored while
 * it was being played holds the bracket there until it is fetched again: partial scores must not
 * name a winner.
 */
export function resolveContext(data: PlayoffsData, bracket: Bracket): ResolveContext {
  const seasonPoints = Object.fromEntries(data.standings.map((s) => [s.rosterId, s.pointsFor]))
  const partial = bracketWeeks(bracket).find((w) => data.partialWeeks.has(w))
  return partial === undefined
    ? { nflWeek: data.nflWeek, seasonComplete: data.seasonComplete, seasonPoints }
    : { nflWeek: partial, seasonComplete: false, seasonPoints }
}
