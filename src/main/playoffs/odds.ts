import type { Bracket, ResolveContext, TeamOdds, TeamWeekScore } from '@shared/playoffs'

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

/** Playoffs spec §10: each team's chance to get through every main round and to win the title. */
export function simulateOdds(input: OddsInput): TeamOdds[] {
  void input
  throw new Error('Title odds are not built yet')
}
