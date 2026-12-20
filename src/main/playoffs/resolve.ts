import { round2 } from '@main/db/repos/points'
import type {
  Bracket,
  BracketMatch,
  BracketRound,
  BracketSection,
  MatchState,
  ResolveContext,
  ResolvedBracket,
  ResolvedMatch,
  ResolvedPointsRound,
  ResolvedSide,
  Slot,
  TeamWeekScore,
  Tiebreaker
} from '@shared/playoffs'
import { mainField } from './generate'

/** A team's round, before any seed bonus. */
interface RoundScore {
  score: number | null
  projected: number | null
  bench: number
  /** Every week of the round has a stored score: without that no result is computed. */
  complete: boolean
}

interface Verdict {
  winner: number
  tiebreaker?: Tiebreaker
}

/** Section state carried from round to round. */
interface SectionState {
  /** Teams still in; null while an earlier result they depend on is undecided. */
  field: number[] | null
  /** How many teams are in, known even when the teams are not. */
  size: number
  /** Teams that have played a match since the start or the last points round. */
  played: Set<number>
  previous: MatchState
}

const UNDECIDED: ResolvedSide = { rosterId: null, seed: null, score: null, projected: null }

function roundState(weeks: number[], ctx: ResolveContext): MatchState {
  if (ctx.seasonComplete || ctx.nflWeek > Math.max(...weeks)) return 'final'
  return ctx.nflWeek >= Math.min(...weeks) ? 'live' : 'scheduled'
}

/** A match between two losers of the section (third place): its loser was already out. */
function isPlacement(match: BracketMatch, sectionOf: Map<string, BracketSection>): boolean {
  return [match.a, match.b].every(
    (s) => 'loserOf' in s && sectionOf.get(s.loserOf) === match.section
  )
}

/**
 * Spec §4.3: every match and points round with its teams, scores, state and result. A result is
 * computed only when the round is over and every score it needs is there; overrides and Sleeper's
 * own results hold in any state. An override naming a team that is not in the match is ignored.
 */
export function resolveBracket(
  bracket: Bracket,
  scores: TeamWeekScore[],
  ctx: ResolveContext
): ResolvedBracket {
  const { format } = bracket
  const fromSleeper = bracket.source === 'sleeper'
  const reseed = format.reseed && !fromSleeper

  const teamBySeed = new Map(bracket.entrants.map((e) => [e.seed, e.rosterId]))
  const seedOf = new Map(bracket.entrants.map((e) => [e.rosterId, e.seed]))
  const seedRank = (id: number): number => seedOf.get(id) ?? Number.MAX_SAFE_INTEGER
  const bySeed = (a: number, b: number): number => seedRank(a) - seedRank(b) || a - b
  const scoreAt = new Map(scores.map((s) => [`${s.rosterId}:${s.week}`, s]))
  const sectionOf = new Map(bracket.matches.map((m) => [m.id, m.section]))
  const decided = new Map((bracket.decided ?? []).map((d) => [d.matchId, d]))
  const overrides = new Map(bracket.overrides.map((o) => [o.matchId, o]))

  const resolved = new Map<string, ResolvedMatch>()
  const pointsRounds: ResolvedPointsRound[] = []
  const byes: ResolvedBracket['byes'] = []
  /** Every team of a decided points round, best first. */
  const rankings = new Map<string, number[]>()
  /** Teams that went out in the main section's first round, once all known. */
  let firstOut: number[] | null = null
  let firstOutSize = 0

  const teamIn = (slot: Slot): number | null => {
    if ('rosterId' in slot) return slot.rosterId
    if ('seed' in slot) return teamBySeed.get(slot.seed) ?? null
    if ('winnerOf' in slot) return resolved.get(slot.winnerOf)?.winner ?? null
    if ('loserOf' in slot) return resolved.get(slot.loserOf)?.loser ?? null
    const { section, round, rank } = slot.qualifier
    return rankings.get(`${section}:${round}`)?.[rank - 1] ?? null
  }

  const roundScore = (id: number, weeks: number[], state: MatchState): RoundScore => {
    const rows = weeks.map((w) => scoreAt.get(`${id}:${w}`))
    const known = rows.flatMap((r) => (r ? [r] : []))
    const expected = rows.map((r, i) =>
      ctx.nflWeek > weeks[i] ? (r?.points ?? null) : (r?.projected ?? null)
    )
    return {
      score:
        state === 'scheduled' || known.length === 0
          ? null
          : round2(known.reduce((sum, r) => sum + r.points, 0)),
      projected:
        state === 'final' || expected.includes(null)
          ? null
          : round2(expected.reduce<number>((sum, p) => sum + (p ?? 0), 0)),
      bench: round2(known.reduce((sum, r) => sum + r.benchPoints, 0)) ?? 0,
      complete: known.length === weeks.length
    }
  }

  const side = (id: number, score: RoundScore, bonus = 0): ResolvedSide => ({
    rosterId: id,
    seed: bracket.seedsKnown === false ? null : (seedOf.get(id) ?? null),
    score: score.score === null ? null : round2(score.score + bonus),
    projected: score.projected === null ? null : round2(score.projected + bonus)
  })

  /** The better of two teams level on score. */
  const breakTie = (a: number, b: number, benchA: number, benchB: number): Verdict => {
    for (const tiebreaker of format.tiebreakers) {
      const diff =
        tiebreaker === 'bench'
          ? benchA - benchB
          : tiebreaker === 'seasonPoints'
            ? (ctx.seasonPoints[a] ?? 0) - (ctx.seasonPoints[b] ?? 0)
            : bySeed(b, a)
      if (diff !== 0) return { winner: diff > 0 ? a : b, tiebreaker }
    }
    return { winner: bySeed(a, b) <= 0 ? a : b, tiebreaker: 'higherSeed' }
  }

  const resolveMatch = (
    match: BracketMatch,
    weeks: number[],
    state: MatchState,
    a: number | null,
    b: number | null
  ): ResolvedMatch => {
    const scoreA = a === null ? null : roundScore(a, weeks, state)
    const scoreB = b === null ? null : roundScore(b, weeks, state)
    const aIsHigher = a !== null && b !== null && bySeed(a, b) < 0
    const bIsHigher = a !== null && b !== null && !aIsHigher
    const sideA =
      a === null || !scoreA ? UNDECIDED : side(a, scoreA, aIsHigher ? format.seedBonus : 0)
    const sideB =
      b === null || !scoreB ? UNDECIDED : side(b, scoreB, bIsHigher ? format.seedBonus : 0)
    const out: ResolvedMatch = {
      id: match.id,
      section: match.section,
      round: match.round,
      weeks: [...weeks],
      state,
      a: { ...sideA },
      b: { ...sideB },
      winner: null,
      loser: null,
      decidedBy: null,
      ...(match.place === undefined ? {} : { place: match.place })
    }
    if (fromSleeper) {
      const result = decided.get(match.id)
      return result
        ? { ...out, winner: result.winner, loser: result.loser, decidedBy: 'sleeper' }
        : out
    }
    if (a === null || b === null || !scoreA || !scoreB) return out
    const result = (winner: number): Pick<ResolvedMatch, 'winner' | 'loser'> => ({
      winner,
      loser: winner === a ? b : a
    })
    const override = overrides.get(match.id)
    if (override && (override.winner === a || override.winner === b)) {
      return {
        ...out,
        ...result(override.winner),
        decidedBy: 'override',
        overrideNote: override.note
      }
    }
    if (state !== 'final' || !scoreA.complete || !scoreB.complete) return out
    const diff = (sideA.score ?? 0) - (sideB.score ?? 0)
    if (diff !== 0) return { ...out, ...result(diff > 0 ? a : b), decidedBy: 'score' }
    const { winner, tiebreaker } = breakTie(a, b, scoreA.bench, scoreB.bench)
    return { ...out, ...result(winner), decidedBy: 'tiebreak', tiebreaker }
  }

  /** The teams still in, best score first, and the cut once the round is over. */
  const resolvePoints = (round: BracketRound, state: MatchState, section: SectionState): void => {
    const advance = round.advance ?? 0
    const base = { section: round.section, round: round.index, weeks: [...round.weeks], state }
    if (!section.field) {
      const rows = Array.from({ length: section.size }, () => ({ ...UNDECIDED, advanced: null }))
      pointsRounds.push({ ...base, advance, rows })
      return
    }
    const teams = section.field.map((id) => ({
      id,
      round: roundScore(id, round.weeks, state)
    }))
    const value = (score: number | null): number => score ?? -Number.MAX_VALUE
    teams.sort((x, y) => {
      if (state === 'scheduled') return bySeed(x.id, y.id)
      const diff = value(y.round.score) - value(x.round.score)
      if (diff !== 0) return diff
      return breakTie(x.id, y.id, x.round.bench, y.round.bench).winner === x.id ? -1 : 1
    })
    const over = state === 'final' && teams.every((t) => t.round.complete)
    if (over) {
      rankings.set(
        `${round.section}:${round.index}`,
        teams.map((t) => t.id)
      )
    }
    pointsRounds.push({
      ...base,
      advance,
      rows: teams.map((t, i) => ({ ...side(t.id, t.round), advanced: over ? i < advance : null }))
    })
  }

  /** Re-seeded pairings: best remaining seed against worst, the top seeds taking any byes. */
  const repair = (count: number, state: SectionState): [number, number][] | null => {
    if (!state.field || state.previous !== 'final') return null
    const teams = [...state.field].sort(bySeed)
    const playing = teams.slice(teams.length - 2 * count)
    return Array.from({ length: count }, (_, i) => [playing[i], playing[playing.length - 1 - i]])
  }

  const startOf = (section: BracketSection): SectionState => {
    const state: SectionState = { field: null, size: 0, played: new Set(), previous: 'final' }
    if (section === 'main') {
      state.field = mainField(bracket)
      state.size = state.field.length
      return state
    }
    const opening = bracket.rounds.find((r) => r.section === section && r.index === 1)
    if (opening?.kind === 'points') {
      // A points opening has no slots: it takes the teams left out of the main section, or else
      // those that went out in its first round.
      const inMain = new Set(mainField(bracket))
      const leftOut = bracket.entrants.map((e) => e.rosterId).filter((id) => !inMain.has(id))
      state.field = leftOut.length > 0 ? leftOut : firstOut
      state.size = leftOut.length > 0 ? leftOut.length : firstOutSize
      return state
    }
    const entries = bracket.matches
      .filter((m) => m.section === section)
      .flatMap((m) => [m.a, m.b])
      .filter((s) => {
        if ('winnerOf' in s) return sectionOf.get(s.winnerOf) !== section
        if ('loserOf' in s) return sectionOf.get(s.loserOf) !== section
        return !('qualifier' in s) || s.qualifier.section !== section
      })
    const teams = new Set(entries.map(teamIn))
    state.field = teams.has(null) ? null : [...teams].flatMap((id) => (id === null ? [] : [id]))
    state.size = entries.length
    return state
  }

  for (const section of ['main', 'consolation'] as const) {
    const state = startOf(section)
    const rounds = bracket.rounds
      .filter((r) => r.section === section)
      .sort((a, b) => a.index - b.index)
    for (const round of rounds) {
      const before = state.field
      const sizeBefore = state.size
      const now = roundState(round.weeks, ctx)
      if (round.kind === 'points') {
        resolvePoints(round, now, state)
        const ranking = rankings.get(`${section}:${round.index}`)
        state.size = round.advance ?? 0
        state.field = ranking?.slice(0, state.size) ?? null
        state.played.clear()
      } else {
        const matches = bracket.matches.filter(
          (m) => m.section === section && m.round === round.index
        )
        const knockout = matches.filter((m) => !isPlacement(m, sectionOf))
        const repaired = reseed && round.index > 1
        const pairs = repaired ? repair(knockout.length, state) : null
        for (const m of matches) {
          const k = knockout.indexOf(m)
          const [a, b] =
            repaired && k !== -1 ? (pairs?.[k] ?? [null, null]) : [teamIn(m.a), teamIn(m.b)]
          resolved.set(m.id, resolveMatch(m, round.weeks, now, a, b))
        }
        const results = knockout.flatMap((m) => resolved.get(m.id) ?? [])
        const sides = matches.flatMap((m) => {
          const r = resolved.get(m.id)
          return r ? [r.a.rosterId, r.b.rosterId] : []
        })
        if (state.field && !sides.includes(null)) {
          for (const id of [...state.field].sort(bySeed)) {
            if (!sides.includes(id) && !state.played.has(id)) {
              byes.push({ section, round: round.index, rosterId: id })
            }
          }
        }
        for (const id of sides) if (id !== null) state.played.add(id)
        state.size -= knockout.length
        const losers = results.map((r) => r.loser)
        state.field = losers.includes(null)
          ? null
          : (state.field?.filter((id) => !losers.includes(id)) ?? null)
      }
      state.previous = now
      if (section === 'main' && round.index === 1) {
        const left = state.field
        firstOut = before && left ? before.filter((id) => !left.includes(id)) : null
        firstOutSize = sizeBefore - state.size
      }
    }
  }

  const matches = bracket.matches.flatMap((m) => resolved.get(m.id) ?? [])
  const places = matches
    .flatMap((m) =>
      m.place === undefined || m.winner === null || m.loser === null
        ? []
        : [
            { section: m.section, place: m.place, rosterId: m.winner },
            { section: m.section, place: m.place + 1, rosterId: m.loser }
          ]
    )
    .sort((a, b) => (a.section === b.section ? a.place - b.place : a.section === 'main' ? -1 : 1))
  return { bracketId: bracket.id, revision: bracket.revision, matches, pointsRounds, byes, places }
}
