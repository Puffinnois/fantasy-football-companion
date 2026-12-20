import type { Bracket, ResolveContext, TeamOdds, TeamWeekScore } from '@shared/playoffs'
import { mainField } from './generate'
import { resolveBracket } from './resolve'

export interface OddsInput {
  bracket: Bracket
  /** Every known week score; `projected` is the mean for weeks not yet final. */
  scores: TeamWeekScore[]
  ctx: ResolveContext
  /** Standard deviation of each team's weekly score this season, by roster id. */
  spread: Record<number, number>
  /** Simulated seasons; a sensible default when omitted. */
  runs?: number
  /** A source of uniform numbers in [0, 1), for repeatable tests; `Math.random` when omitted. */
  random?: () => number
}

/** Keeps the sampling error of a probability under about one point (one standard error: 0.8). */
const DEFAULT_RUNS = 4000
/** Weekly standard deviation when no team in the league has one. */
const DEFAULT_SPREAD = 25
/** A smaller spread comes from too few weeks, not from a team that steady. */
const MIN_SPREAD = 10
/** Mean when there is neither a projection nor a past score: every such team is equal. */
const DEFAULT_MEAN = 100

/** A score to draw again in every run. */
interface Draw {
  row: TeamWeekScore
  mean: number
  sd: number
}

const isNumber = (n: number | null | undefined): n is number =>
  typeof n === 'number' && Number.isFinite(n)

const average = (values: number[]): number | null =>
  values.length === 0 ? null : values.reduce((sum, v) => sum + v, 0) / values.length

/** Standard normal numbers from uniform ones (Box–Muller, which makes them in pairs). */
function normalSource(random: () => number): () => number {
  let spare: number | null = null
  return () => {
    if (spare !== null) {
      const value = spare
      spare = null
      return value
    }
    const radius = Math.sqrt(-2 * Math.log(1 - random()))
    const angle = 2 * Math.PI * random()
    spare = radius * Math.sin(angle)
    return radius * Math.cos(angle)
  }
}

/**
 * The bracket to play out: the main section only, with every match open to be decided by score.
 * Sleeper's results become overrides, which the resolver honours in custom brackets. Re-seeding is
 * off for Sleeper, as in the resolver: its matches already say who meets whom.
 */
function playable(bracket: Bracket, field: number[]): Bracket {
  const main: Bracket = {
    ...bracket,
    entrants: bracket.entrants.filter((e) => field.includes(e.rosterId)),
    rounds: bracket.rounds.filter((r) => r.section === 'main'),
    matches: bracket.matches.filter((m) => m.section === 'main')
  }
  if (bracket.source !== 'sleeper') return main
  return {
    ...main,
    source: 'custom',
    format: { ...bracket.format, reseed: false },
    overrides: (bracket.decided ?? []).map(({ matchId, winner }) => ({
      matchId,
      winner,
      note: ''
    })),
    decided: undefined
  }
}

/** The rows the simulation resolves: stored ones for weeks already over, the rest to be drawn. */
function plan(
  input: OddsInput,
  bracket: Bracket,
  field: number[]
): { rows: TeamWeekScore[]; draws: Draw[] } {
  const { scores, ctx, spread } = input
  const isOver = (week: number): boolean => ctx.seasonComplete || ctx.nflWeek > week
  const scoreAt = new Map(scores.map((s) => [`${s.rosterId}:${s.week}`, s]))
  const past = scores.filter((s) => isOver(s.week))
  const upcoming = scores.filter((s) => !isOver(s.week) && isNumber(s.projected))

  const leagueMean =
    average(upcoming.map((s) => s.projected ?? 0)) ??
    average(past.map((s) => s.points)) ??
    DEFAULT_MEAN
  const meanOf = (id: number, week: number): number => {
    const projected = scoreAt.get(`${id}:${week}`)?.projected
    if (isNumber(projected)) return projected
    return average(past.filter((s) => s.rosterId === id).map((s) => s.points)) ?? leagueMean
  }

  const usable = (sd: number | undefined): sd is number => isNumber(sd) && sd > 0
  const leagueSpread = average(Object.values(spread).filter(usable)) ?? DEFAULT_SPREAD
  const spreadOf = (id: number): number => {
    const own = spread[id]
    return Math.max(MIN_SPREAD, usable(own) ? own : leagueSpread)
  }

  const rows: TeamWeekScore[] = []
  const draws: Draw[] = []
  for (const week of new Set(bracket.rounds.flatMap((r) => r.weeks))) {
    for (const rosterId of field) {
      const stored = scoreAt.get(`${rosterId}:${week}`)
      if (stored && isOver(week)) {
        rows.push(stored)
        continue
      }
      // Also a past week with no stored score: its result is still unknown.
      const row: TeamWeekScore = {
        rosterId,
        week,
        points: 0,
        benchPoints: 0,
        projected: null,
        lineupUsed: 'starters'
      }
      rows.push(row)
      draws.push({ row, mean: meanOf(rosterId, week), sd: spreadOf(rosterId) })
    }
  }
  return { rows, draws }
}

/**
 * Playoffs spec §10: each team's chance to get through every main round and to win the title.
 * Every run draws the scores still to come, then resolves the bracket with the real rules as if
 * the season were over. A bye counts as getting through.
 */
export function simulateOdds(input: OddsInput): TeamOdds[] {
  const field = mainField(input.bracket)
  const bracket = playable(input.bracket, field)
  const { rows, draws } = plan(input, bracket, field)
  const ctx: ResolveContext = { ...input.ctx, seasonComplete: true }
  const normal = normalSource(input.random ?? Math.random)
  // With nothing left to draw, every run would be the same.
  const runs = draws.length === 0 ? 1 : Math.max(1, Math.floor(input.runs ?? DEFAULT_RUNS))

  const rounds = bracket.rounds.map((r) => r.index).sort((a, b) => a - b)
  const through = new Map(field.map((id) => [id, rounds.map(() => 0)]))
  const titles = new Map(field.map((id) => [id, 0]))

  for (let run = 0; run < runs; run++) {
    for (const { row, mean, sd } of draws) row.points = mean + sd * normal()
    const result = resolveBracket(bracket, rows, ctx)

    const alive = new Set(field)
    rounds.forEach((round, i) => {
      for (const m of result.matches) {
        if (m.round === round && m.loser !== null) alive.delete(m.loser)
      }
      for (const p of result.pointsRounds) {
        if (p.round !== round) continue
        for (const r of p.rows) if (r.rosterId !== null && !r.advanced) alive.delete(r.rosterId)
      }
      for (const id of alive) through.get(id)![i]++
    })
    const champion = result.places.find((p) => p.place === 1)?.rosterId
    if (champion !== undefined) titles.set(champion, (titles.get(champion) ?? 0) + 1)
  }

  return field.map((rosterId) => ({
    rosterId,
    advance: through.get(rosterId)!.map((n) => n / runs),
    title: (titles.get(rosterId) ?? 0) / runs
  }))
}
