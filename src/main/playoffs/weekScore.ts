import { round2 } from '@main/db/repos/points'
import { lineupSlots, optimalLineup, RESERVE_SLOTS } from '@main/lineup/optimal'
import type { LineupRule, TeamWeekScore } from '@shared/playoffs'
import type { RosterSlotCount } from '@shared/rules'

const EMPTY_STARTER = '0'

export interface WeekPlayer {
  id: string
  name: string
  position: string | null
}

export interface TeamWeekInput {
  rosterId: number
  week: number
  /** Sleeper's `starters` in slot order; `'0'` = empty slot. */
  starters: string[]
  /** The roster that week, starters included. */
  players: WeekPlayer[]
  /** Points by player id under the bracket's scoring; a missing player scored 0. */
  points: Record<string, number>
  rosterSlots: RosterSlotCount[]
  lineup: LineupRule
  /** Players who did not play at all that week, for `startersElseOptimal`. */
  outAllWeek?: ReadonlySet<string>
  /** Sleeper's own total (commissioner corrections included); used only when the starters count. */
  officialPoints?: number
  /** The lineup model's projected total, passed through. */
  projected?: number | null
}

function lineupIsSet(input: TeamWeekInput): boolean {
  const slots = input.rosterSlots
    .filter((s) => !RESERVE_SLOTS.has(s.slot))
    .reduce((n, s) => n + s.count, 0)
  return (
    input.starters.length >= slots &&
    input.starters.every((id) => id !== EMPTY_STARTER && !input.outAllWeek?.has(id))
  )
}

/**
 * Spec §4.3: a team's week under the lineup rule. The optimal lineup covers the slots the app's
 * lineup model knows, so IDP slots add nothing to it.
 */
export function teamWeekScore(input: TeamWeekInput): TeamWeekScore {
  const pointsOf = (id: string): number => input.points[id] ?? 0
  const useStarters =
    input.lineup === 'starters' || (input.lineup === 'startersElseOptimal' && lineupIsSet(input))

  let counted: string[]
  if (useStarters) {
    counted = input.starters.filter((id) => id !== EMPTY_STARTER)
  } else {
    const optimal = optimalLineup(
      lineupSlots(input.rosterSlots),
      input.players.map((p) => ({ ...p, value: pointsOf(p.id) }))
    )
    counted = optimal.starters.flatMap((s) => (s.player ? [s.player.id] : []))
  }

  const total = (ids: string[]): number =>
    round2(ids.reduce((sum, id) => sum + pointsOf(id), 0)) ?? 0
  const inLineup = new Set(counted)
  return {
    rosterId: input.rosterId,
    week: input.week,
    points:
      useStarters && input.officialPoints !== undefined ? input.officialPoints : total(counted),
    benchPoints: total(input.players.map((p) => p.id).filter((id) => !inLineup.has(id))),
    projected: input.projected ?? null,
    lineupUsed: useStarters ? 'starters' : 'optimal'
  }
}
