import { openDatabase, withTransaction, type Db } from '@main/db/connection'
import { migrate } from '@main/db/migrate'
import { upsertLeague } from '@main/db/repos/leagues'
import { listMatchups, replaceMatchupsWeek, type MatchupRecord } from '@main/db/repos/matchups'
import { upsertPlayers, type PlayerRecord } from '@main/db/repos/players'
import { replaceProjections } from '@main/db/repos/projections'
import { getRules, saveRules } from '@main/db/repos/rules'
import { SETTING_ACTIVE_LEAGUE, setSetting } from '@main/db/repos/settings'
import { replaceSleeperStats, type SleeperStatsRecord } from '@main/db/repos/sleeperStats'
import { setNflState } from '@main/db/repos/state'
import { upsertGames } from '@main/db/repos/stats'
import {
  listStarterIndexes,
  listTeams,
  replaceRosterPlayers,
  replaceTeams
} from '@main/db/repos/teams'
import { buildLineups } from '@main/lineup/build'
import { createPlayoffsApp, type PlayoffsApp } from '@main/playoffs/app'
import type { PlayoffsDeps } from '@main/playoffs/appData'
import { recomputePoints } from '@main/scoring/recompute'
import type { SleeperLeague } from '@main/sources/sleeper-types'
import { mapLeague, mapRules } from '@main/sync/mappers'
import { buildValueSeason } from '@main/value/build'
import { DEFAULT_BRACKET_FORMAT, type ChallengeEntry } from '@shared/playoffs'
import type { NewBracketInput } from '@shared/playoffsApi'
import { SEED_TS } from '../../fixtures/db'
import { team } from '../../fixtures/league'
import { playoffSettingsRaw } from '../../fixtures/playoffs'
import { league as baseLeague } from '../../fixtures/sleeper'

export const LEAGUE = 'L16'
export const SEASON = 2026
export const ROSTERS = Array.from({ length: 16 }, (_, i) => i + 1)

/** Kickoffs of weeks 15 to 17: Thursday 20:15 Eastern. */
export const KICKOFF = {
  15: '2026-12-18T01:15:00.000Z',
  16: '2026-12-25T01:15:00.000Z',
  17: '2027-01-01T01:15:00.000Z'
}

export const rawLeague = (settings: Record<string, number> = {}): SleeperLeague => ({
  ...baseLeague,
  league_id: LEAGUE,
  total_rosters: 16,
  settings: { num_teams: 16, waiver_type: 2, ...playoffSettingsRaw, ...settings },
  roster_positions: ['QB', 'RB', 'BN']
})

/**
 * A team's week: quarterback `q`, starter `a` (10: 4 catches for 60 yards), bench back `b` (5). The
 * quarterback scores more the lower the roster id, so seeds equal roster ids.
 */
export const quarterback = (rosterId: number): number => 40 - rosterId
export const total = (rosterId: number): number => quarterback(rosterId) + 10

export function matchup(rosterId: number, over: Partial<MatchupRecord> = {}): MatchupRecord {
  return {
    rosterId,
    // 1 plays 16, 2 plays 15, …
    matchupId: Math.min(rosterId, 17 - rosterId),
    starters: [`q${rosterId}`, `a${rosterId}`],
    players: [`q${rosterId}`, `a${rosterId}`, `b${rosterId}`],
    points: total(rosterId),
    playersPoints: {
      [`q${rosterId}`]: quarterback(rosterId),
      [`a${rosterId}`]: 10,
      [`b${rosterId}`]: 5
    },
    ...over
  }
}

const statsRow = (
  playerId: string,
  week: number,
  stats: Record<string, number>
): SleeperStatsRecord => ({
  playerId,
  season: SEASON,
  week,
  team: 'PHI',
  opponent: 'DAL',
  stats: { gp: 1, ...stats }
})

const lines = (rosterId: number): [string, Record<string, number>][] => [
  [`q${rosterId}`, { pass_yd: quarterback(rosterId) * 25 }],
  [`a${rosterId}`, { rec: 4, rec_yd: 60 }],
  [`b${rosterId}`, { rush_yd: 50 }]
]

/** Stores a week's matchups as fetched after it ended, with every player's stat line. */
export function storeWeek(
  db: Db,
  week: number,
  over: Record<number, Partial<MatchupRecord>> = {},
  options: { final?: boolean; idle?: string[] } = {}
): void {
  const { final = true, idle = [] } = options
  const records = ROSTERS.map((r) => matchup(r, over[r]))
  const stats = ROSTERS.flatMap(lines).filter(([id]) => !idle.includes(id))
  withTransaction(db, () => {
    replaceMatchupsWeek(db, LEAGUE, SEASON, week, records, SEED_TS, final)
    replaceSleeperStats(
      db,
      SEASON,
      week,
      stats.map(([id, s]) => statsRow(id, week, s)),
      SEED_TS
    )
    recomputePoints(db, LEAGUE, SEED_TS)
  })
}

export function setWeek(db: Db, week: number, seasonType = 'regular'): void {
  setNflState(db, {
    season: String(SEASON),
    week,
    displayWeek: week,
    seasonType,
    fetchedAt: SEED_TS
  })
}

/**
 * A 16-team league with weeks 1 to 14 stored, at the start of week 15. The app's own rules pay 2 a
 * catch (so `a` is 14 there), Sleeper's 1. Projections for weeks 15 to 17 repeat the usual week.
 */
export function seedPlayoffs(settings: Record<string, number> = {}): Db {
  const db = openDatabase(':memory:')
  migrate(db)
  const raw = rawLeague(settings)
  upsertLeague(db, mapLeague(raw, SEED_TS), SEED_TS)
  setSetting(db, SETTING_ACTIVE_LEAGUE, LEAGUE)
  replaceTeams(
    db,
    LEAGUE,
    ROSTERS.map((rosterId) => team({ leagueId: LEAGUE, rosterId, isMe: rosterId === 3 })),
    SEED_TS
  )
  const player = (playerId: string, position: string): PlayerRecord => ({
    playerId,
    fullName: `Player ${playerId}`,
    firstName: null,
    lastName: null,
    fantasyPositions: [position],
    age: null,
    searchRank: null,
    position,
    team: 'PHI',
    status: 'Active',
    injuryStatus: null,
    injuryBodyPart: null,
    injuryNotes: null,
    yearsExp: 3,
    depthChartOrder: 1,
    gsisId: null,
    sportradarId: null,
    espnId: null
  })
  upsertPlayers(
    db,
    ROSTERS.flatMap((r) => [player(`q${r}`, 'QB'), player(`a${r}`, 'RB'), player(`b${r}`, 'RB')]),
    SEED_TS
  )
  replaceRosterPlayers(
    db,
    LEAGUE,
    ROSTERS.flatMap((rosterId) => [
      { rosterId, playerId: `q${rosterId}`, slot: 'starter' as const, starterIndex: 0 },
      { rosterId, playerId: `a${rosterId}`, slot: 'starter' as const, starterIndex: 1 },
      { rosterId, playerId: `b${rosterId}`, slot: 'bench' as const, starterIndex: null }
    ]),
    SEED_TS
  )
  const sleeper = mapRules(raw, SEED_TS)
  saveRules(db, LEAGUE, { ...sleeper, source: 'custom', scoring: { ...sleeper.scoring, rec: 2 } })
  upsertGames(
    db,
    Array.from({ length: 18 }, (_, i) => i + 1).map((week) => ({
      gameId: `g${week}`,
      season: SEASON,
      week,
      gameType: 'REG',
      gameday: new Date(Date.UTC(2026, 8, 10 + (week - 1) * 7)).toISOString().slice(0, 10),
      gametime: '20:15',
      homeTeam: 'PHI',
      awayTeam: 'DAL',
      homeScore: null,
      awayScore: null
    })),
    SEED_TS
  )
  for (let week = 1; week <= 14; week++) storeWeek(db, week)
  for (const week of [15, 16, 17]) {
    const rows = ROSTERS.flatMap(lines).map(([playerId, stats]) => ({
      playerId,
      season: SEASON,
      week,
      company: null,
      team: 'PHI',
      opponent: 'DAL',
      stats
    }))
    replaceProjections(db, SEASON, week, rows, SEED_TS)
  }
  setWeek(db, 15)
  return db
}

/** The lineups as the handlers build them. */
export const lineupOn =
  (db: Db): PlayoffsDeps['lineup'] =>
  (id, season) =>
    buildLineups({
      value: buildValueSeason(db, id, season),
      teams: listTeams(db, id),
      rosterSlots: getRules(db, id)?.rosterSlots ?? [],
      rosterPositions: rawLeague().roster_positions,
      matchups: listMatchups(db, id, season),
      starterIndexes: listStarterIndexes(db, id),
      tradeDeadlineWeek: null
    })

/** The app over `db`. `at` is the clock. */
export function appOn(db: Db, at: { now: string }): PlayoffsApp {
  return createPlayoffsApp({
    db,
    leagueId: () => LEAGUE,
    lineup: lineupOn(db),
    now: () => new Date(at.now)
  })
}

/** Sixteen teams in three weeks: a points round 16 → 4, semi-finals, final (spec §4.2). */
export const allIn = (over: Partial<NewBracketInput> = {}): NewBracketInput => ({
  name: 'All in',
  rosterIds: ROSTERS,
  startWeek: 15,
  weeksPerRound: [1, 1, 1],
  pointsRounds: { 1: 4 },
  thirdPlace: false,
  consolation: 'none',
  format: DEFAULT_BRACKET_FORMAT,
  ...over
})

/** Four teams, head to head: 1 v 4 and 2 v 3, then the final. */
export const four = (over: Partial<NewBracketInput> = {}): NewBracketInput =>
  allIn({ name: 'Four', rosterIds: [1, 2, 3, 4], weeksPerRound: [1, 1], pointsRounds: {}, ...over })

export const entry = (over: Partial<ChallengeEntry> = {}): ChallengeEntry => ({
  id: 'e1',
  name: 'Ann',
  sleeperUserId: null,
  picks: {},
  roundPicks: {},
  tiebreakGuess: null,
  lockedRounds: {},
  bracketRevision: 1,
  origin: 'local',
  house: false,
  lateAccepted: false,
  ...over
})
