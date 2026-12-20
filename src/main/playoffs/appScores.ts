import type { Db } from '@main/db/connection'
import type { MatchupRow } from '@main/db/repos/matchups'
import { listScoringIdentities } from '@main/db/repos/playerIds'
import { listPlayerPositions } from '@main/db/repos/players'
import { listPointsByWeek, round2 } from '@main/db/repos/points'
import { listSleeperStatsByWeek } from '@main/db/repos/sleeperStats'
import { listGamesByWeek, listPlayerWeeksByWeek, listTeamWeeksByWeek } from '@main/db/repos/stats'
import { teamWeek } from '@main/lineup/build'
import { isUnavailable, lineupSlots, optimalLineup, weekFlag } from '@main/lineup/optimal'
import {
  offensiveYards,
  playerStatLine,
  sleeperStatLine,
  teamStatLine
} from '@main/scoring/adapters'
import { scoreStatLine } from '@main/scoring/engine'
import { pointsAllowedIndex } from '@main/scoring/recompute'
import type { Bracket, BracketScoring, ScoringPreset, TeamWeekScore } from '@shared/playoffs'
import type { MatchPlayer, MatchTeamWeek } from '@shared/playoffsApi'
import { asPosition, type Rules } from '@shared/rules'
import { SCORING_PRESETS } from '@shared/stats/scoring'
import { bracketWeeks, type PlayoffsData } from './appData'
import { teamWeekScore, type WeekPlayer } from './weekScore'

const EMPTY_STARTER = '0'
const BENCH = 'BN'

/** Typical spread of a team's weekly score, for a league with no two finished weeks yet. */
export const DEFAULT_SPREAD = 25

const PRESET_RULES: Record<ScoringPreset, (typeof SCORING_PRESETS)['ppr']> = {
  ppr: SCORING_PRESETS.ppr,
  half: SCORING_PRESETS.half,
  standard: SCORING_PRESETS.std
}

/**
 * One week's points under other rules, read and preferred as `recomputePoints` does for the app's
 * own: Sleeper's stat line first, else nflverse's. Writes nothing.
 */
export function scoreWeek(db: Db, season: number, week: number, rules: Rules): Map<string, number> {
  const out = new Map<string, number>()
  const positions = listPlayerPositions(db)
  for (const s of listSleeperStatsByWeek(db, season, week)) {
    if (!positions.has(s.playerId)) continue
    const position = asPosition(positions.get(s.playerId) ?? null)
    out.set(s.playerId, scoreStatLine(sleeperStatLine(s.stats, position), rules, position))
  }

  const players = new Map(listPlayerWeeksByWeek(db, season, week).map((r) => [r.gsisId, r]))
  const teams = new Map(listTeamWeeksByWeek(db, season, week).map((t) => [t.team, t]))
  const allowed = pointsAllowedIndex(listGamesByWeek(db, season, week))
  for (const id of listScoringIdentities(db)) {
    if (out.has(id.playerId)) continue
    const row = id.gsisId ? players.get(id.gsisId) : undefined
    const team = id.nflverseTeam ? teams.get(id.nflverseTeam) : undefined
    if (row) {
      const line = playerStatLine(row.stats)
      out.set(id.playerId, scoreStatLine(line, rules, asPosition(id.position)))
    } else if (team) {
      const opponent = team.opponent ? teams.get(team.opponent) : undefined
      const line = teamStatLine(team.stats, {
        pointsAllowed: allowed.get(`${team.team}|${season}|${week}`) ?? null,
        yardsAllowed: opponent ? offensiveYards(opponent.stats) : null
      })
      out.set(id.playerId, scoreStatLine(line, rules, 'DEF'))
    }
  }
  return out
}

function memo(
  data: PlayoffsData,
  key: string,
  compute: () => Map<string, number>
): Map<string, number> {
  const hit = data.pointsMemo.get(key)
  if (hit) return hit
  const built = compute()
  data.pointsMemo.set(key, built)
  return built
}

/** Points under the app's rules; a player with a row played that week. */
function storedPoints(db: Db, data: PlayoffsData, week: number): Map<string, number> {
  return memo(data, `rules|${week}`, () => listPointsByWeek(db, data.leagueId, data.season, week))
}

/** Every player's points of a roster's week under the bracket's scoring (spec §4.3). */
function playerPoints(
  db: Db,
  data: PlayoffsData,
  scoring: BracketScoring,
  row: MatchupRow
): Record<string, number> {
  if (scoring.kind === 'rules') return Object.fromEntries(storedPoints(db, data, row.week))
  if (scoring.kind === 'league' && row.playersPoints) return row.playersPoints
  if (!data.sleeperRules) return {}
  // A week stored before Sleeper's player points were kept is scored again under its rules.
  const preset = scoring.kind === 'preset' ? scoring.preset : null
  const rules = preset ? { ...data.sleeperRules, ...PRESET_RULES[preset] } : data.sleeperRules
  return Object.fromEntries(
    memo(data, `${preset ?? 'league'}|${row.week}`, () =>
      scoreWeek(db, data.season, row.week, rules)
    )
  )
}

const isFuture = (data: PlayoffsData, week: number): boolean =>
  !data.seasonComplete && week > data.nflWeek
const isOpen = (data: PlayoffsData, week: number): boolean =>
  !data.seasonComplete && week >= data.nflWeek

/**
 * Starters who did not play at all that week, for `startersElseOptimal`. A finished week: no stat
 * line and no points. Today's injury status says nothing about it, and must not change a result
 * later. The week being played: no stat line, and out or on a bye by the lineup model's flags.
 */
function outAllWeek(db: Db, data: PlayoffsData, row: MatchupRow): Set<string> {
  const stats = storedPoints(db, data, row.week)
  const starters = row.starters.filter((id) => id !== EMPTY_STARTER)
  const idle = starters.filter((id) => !stats.has(id) && !row.playersPoints?.[id])
  if (isOpen(data, row.week)) {
    const { series } = data.lineup().inputs.value
    return new Set(
      idle.filter((id) => {
        const week = series.get(id)?.weeks.find((w) => w.week === row.week)
        const line = week ? { ...week, hasGame: week.opponent !== null } : null
        const flag = weekFlag(line, data.players.get(id)?.injuryStatus ?? null, true)
        return series.has(id) && (flag === 'out' || flag === 'bye')
      })
    )
  }
  // Without any stats for the week nothing is known about who played.
  return new Set(stats.size === 0 ? [] : idle)
}

/** The lineup model's total for a week not yet over; null without projections. */
function projectedTotal(data: PlayoffsData, rosterId: number, week: number): number | null {
  if (!isOpen(data, week)) return null
  const build = data.lineup()
  if (!build.inputs.value.context.projectionsStored) return null
  return teamWeek(build, rosterId, week).optimalTotal || null
}

function weekPlayers(data: PlayoffsData, row: MatchupRow): WeekPlayer[] {
  const starters = row.starters.filter((id) => id !== EMPTY_STARTER)
  return [...new Set([...row.players, ...starters])].map((id) => {
    const p = data.players.get(id)
    return { id, name: p?.name ?? id, position: p?.position ?? null }
  })
}

function scoreRow(
  db: Db,
  data: PlayoffsData,
  bracket: Bracket,
  row: MatchupRow,
  points: Record<string, number>
): TeamWeekScore {
  const { scoring, lineup } = bracket.format
  return teamWeekScore({
    rosterId: row.rosterId,
    week: row.week,
    starters: row.starters,
    players: weekPlayers(data, row),
    points,
    rosterSlots: data.sleeperRules?.rosterSlots ?? [],
    lineup,
    outAllWeek: lineup === 'startersElseOptimal' ? outAllWeek(db, data, row) : undefined,
    officialPoints: scoring.kind === 'league' ? row.points : undefined,
    projected: projectedTotal(data, row.rosterId, row.week)
  })
}

/**
 * Spec §4.3: every entrant's score for every week of the bracket. A week to come carries only the
 * projection. A past week that is not stored has no row, so the resolver names no winner for it.
 */
export function bracketScores(db: Db, data: PlayoffsData, bracket: Bracket): TeamWeekScore[] {
  const out: TeamWeekScore[] = []
  for (const week of bracketWeeks(bracket)) {
    for (const { rosterId } of bracket.entrants) {
      const row = isFuture(data, week) ? undefined : data.matchups.get(week)?.get(rosterId)
      if (row) {
        const points = playerPoints(db, data, bracket.format.scoring, row)
        out.push(scoreRow(db, data, bracket, row, points))
        continue
      }
      const projected = projectedTotal(data, rosterId, week)
      if (projected === null) continue
      const lineupUsed = bracket.format.lineup === 'optimal' ? 'optimal' : 'starters'
      out.push({ rosterId, week, points: 0, benchPoints: 0, projected, lineupUsed })
    }
  }
  return out
}

const best = (p: MatchPlayer): number => p.points ?? p.projected ?? 0

/** The lineup that counts first, in slot order, then the rest, best first. */
function inOrder(players: MatchPlayer[], counted: string[]): MatchPlayer[] {
  const at = new Map(counted.map((id, i) => [id, i]))
  return players.sort(
    (a, b) =>
      (at.get(a.playerId) ?? Infinity) - (at.get(b.playerId) ?? Infinity) ||
      best(b) - best(a) ||
      a.name.localeCompare(b.name)
  )
}

/** One team's week in a match: its players, and which of them count (spec §9.1). */
export function teamWeekDetail(
  db: Db,
  data: PlayoffsData,
  bracket: Bracket,
  rosterId: number,
  week: number,
  score: TeamWeekScore | null
): MatchTeamWeek {
  const build = data.lineup()
  const projectedFor = (id: string): number | null =>
    build.inputs.value.series.get(id)?.weeks.find((w) => w.week === week)?.projected ?? null
  const describe = (
    id: string,
    slot: string | undefined,
    points: number | null,
    projected: number | null
  ): MatchPlayer => {
    const p = data.players.get(id)
    return {
      playerId: id,
      name: p?.name ?? id,
      position: p?.position ?? null,
      nflTeam: p?.team ?? null,
      slot: slot ?? BENCH,
      points,
      projected,
      counted: slot !== undefined
    }
  }

  if (isFuture(data, week)) {
    // Nothing is set yet: the lineup behind the projected total.
    const model = teamWeek(build, rosterId, week)
    const slots = new Map<string, string>()
    if (score) for (const s of model.optimal) if (s.player) slots.set(s.player.id, s.slot)
    const players = [...model.players.values()].map(({ player }) =>
      describe(
        player.playerId,
        slots.get(player.playerId),
        null,
        isUnavailable(player.flag) ? 0 : projectedFor(player.playerId)
      )
    )
    return { rosterId, week, score, players: inOrder(players, [...slots.keys()]) }
  }

  const row = data.matchups.get(week)?.get(rosterId)
  if (!row || !score) return { rosterId, week, score, players: [] }
  const points = playerPoints(db, data, bracket.format.scoring, row)
  const roster = weekPlayers(data, row)
  const slots = new Map<string, string>()
  if (score.lineupUsed === 'starters') {
    row.starters.forEach((id, i) => {
      if (id !== EMPTY_STARTER) slots.set(id, data.startingSlots[i] ?? BENCH)
    })
  } else {
    const optimal = optimalLineup(
      lineupSlots(data.sleeperRules?.rosterSlots ?? []),
      roster.map((p) => ({ ...p, value: points[p.id] ?? 0 }))
    )
    for (const s of optimal.starters) if (s.player) slots.set(s.player.id, s.slot)
  }
  const played = storedPoints(db, data, week)
  const players = roster.map(({ id }) => {
    // Sleeper lists 0 for a player whose game has not started: shown as no score yet.
    const waiting = isOpen(data, week) && !points[id] && !played.has(id)
    return describe(id, slots.get(id), waiting ? null : (points[id] ?? null), projectedFor(id))
  })
  return { rosterId, week, score, players: inOrder(players, [...slots.keys()]) }
}

/**
 * Standard deviation of each team's weekly score over the finished weeks (spec §10). A team with
 * fewer than two gets the league's average.
 */
export function weeklySpread(data: PlayoffsData): Record<number, number> {
  const known = new Map<number, number>()
  for (const { rosterId } of data.teams) {
    const scores = [...data.matchups]
      .filter(([week]) => !isOpen(data, week) && !data.partialWeeks.has(week))
      .flatMap(([, rows]) => rows.get(rosterId)?.points || [])
    if (scores.length < 2) continue
    const mean = scores.reduce((sum, p) => sum + p, 0) / scores.length
    const squares = scores.reduce((sum, p) => sum + (p - mean) ** 2, 0)
    known.set(rosterId, Math.sqrt(squares / (scores.length - 1)))
  }
  const average =
    known.size === 0
      ? DEFAULT_SPREAD
      : [...known.values()].reduce((sum, s) => sum + s, 0) / known.size
  return Object.fromEntries(
    data.teams.map((t) => [t.rosterId, round2(known.get(t.rosterId) ?? average) ?? 0])
  )
}
