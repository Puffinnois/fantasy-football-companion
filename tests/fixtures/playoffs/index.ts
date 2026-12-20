import { readFileSync } from 'node:fs'
import type { SleeperBracketMatch, SleeperMatchup } from '@main/sources/sleeper-types'
import type { StandingRow } from '@shared/playoffs'
import type { LeagueSettings } from '@shared/rules'

const file = <T>(name: string): T =>
  JSON.parse(readFileSync(new URL(`./${name}`, import.meta.url), 'utf8')) as T

/**
 * Real answers for a 16-team league, fetched 2026-12-19 (week 15, nothing decided): 6 teams in the
 * winners bracket (4 and 14 have byes), 8 in the losers bracket, 7 and 12 in neither.
 */
export const winnersBracket = file<SleeperBracketMatch[]>('winners_bracket.json')
export const losersBracket = file<SleeperBracketMatch[]>('losers_bracket.json')
export const matchupsWeek15 = file<SleeperMatchup[]>('matchups_15.json')

/** That league's playoff settings, as Sleeper sends them. */
export const playoffSettingsRaw = {
  playoff_week_start: 15,
  playoff_teams: 6,
  playoff_round_type: 0,
  playoff_seed_type: 0,
  playoff_type: 0,
  league_average_match: 0
}

export const playoffSettings: Partial<LeagueSettings> = {
  playoffStartWeek: 15,
  playoffTeams: 6,
  playoffRoundType: 0,
  playoffSeedType: 0,
  playoffType: 0,
  leagueAverageMatch: false
}

/** Roster ids in an order that fits the bracket: the byes on top, 3 v 5 as 4 v 5, 13 v 2 as 3 v 6. */
export const seedOrder = [4, 14, 2, 5, 3, 13, 7, 12, 15, 9, 1, 6, 8, 11, 16, 10]

export const standings = (order: number[] = seedOrder): StandingRow[] =>
  order.map((rosterId, i) => ({
    rosterId,
    wins: order.length - i,
    losses: i,
    ties: 0,
    pointsFor: 2000 - i * 10,
    pointsAgainst: 1700,
    allPlayWins: 0,
    allPlayLosses: 0,
    seed: i + 1
  }))
