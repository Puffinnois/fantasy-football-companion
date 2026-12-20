import {
  DEFAULT_BRACKET_FORMAT,
  type Bracket,
  type BracketRound,
  type LineupRule,
  type ScoringPreset
} from '@shared/playoffs'
import { ShareCodeError, parseSharePayload } from '@shared/playoffsCodes'
import type { PlayoffsData } from './appData'
import { sleeperBracketId } from './fromSleeper'
import { generateBracket, mainField, setRoundWeeks } from './generate'

/** Weeks of each round by Sleeper's round type: 1 gives the final two weeks, 2 every round. */
function sleeperWeeks(rounds: number, type: number): number[] {
  return Array.from({ length: rounds }, (_, i) =>
    type === 2 || (type === 1 && i === rounds - 1) ? 2 : 1
  )
}

/**
 * Spec §9.2: the bracket Sleeper would publish today, from current standings and the league's
 * playoff settings. Its consolation takes the next best teams that fit the main rounds, as in the
 * league of spec §3.1 (6 teams in three rounds, then 8). Null without playoff settings, or when
 * they do not make a bracket.
 */
export function projectedSleeperBracket(data: PlayoffsData): Bracket | null {
  const { settings, seeds, leagueId, season } = data
  if (!settings?.playoffStartWeek) return null
  const field = Math.min(settings.playoffTeams ?? 0, seeds.length)
  if (field < 2) return null
  const rounds = Math.ceil(Math.log2(field))
  const order = seeds.map((s) => s.rosterId)
  const leftOut = order.slice(field, field + 2 ** rounds)
  try {
    const bracket = generateBracket({
      id: sleeperBracketId(leagueId, season),
      leagueId,
      season,
      name: 'Sleeper',
      rosterIds: order.slice(0, field),
      startWeek: settings.playoffStartWeek,
      weeksPerRound: sleeperWeeks(rounds, settings.playoffRoundType ?? 0),
      thirdPlace: field >= 4,
      consolation: leftOut.length >= 2 ? 'leftOut' : 'none',
      leftOut,
      format: {
        ...DEFAULT_BRACKET_FORMAT,
        reseed: settings.playoffSeedType === 1,
        lineup: 'starters'
      }
    })
    return { ...bracket, source: 'sleeper', seedsKnown: true }
  } catch {
    return null
  }
}

const PRESET_LABELS: Record<ScoringPreset, string> = {
  ppr: 'PPR',
  half: 'half-PPR',
  standard: 'standard scoring'
}
const LINEUP_LABELS: Record<LineupRule, string> = {
  starters: 'starters only',
  optimal: 'best lineup',
  startersElseOptimal: 'best lineup if unset'
}

function scoringLabel({ scoring }: Bracket['format']): string {
  if (scoring.kind === 'league') return 'league scoring'
  return scoring.kind === 'rules' ? 'app rules' : PRESET_LABELS[scoring.preset]
}

const mainRounds = (b: Bracket): BracketRound[] =>
  b.rounds.filter((r) => r.section === 'main').sort((x, y) => x.index - y.index)

function byeCount(b: Bracket): number {
  if (mainRounds(b)[0]?.kind === 'points') return 0
  const opening = b.matches.filter((m) => m.section === 'main' && m.round === 1)
  return mainField(b).length - 2 * opening.length
}

const weeksLabel = (weeks: number[]): string =>
  weeks.length === 1 ? `week ${weeks[0]}` : `weeks ${weeks[0]}–${weeks[weeks.length - 1]}`

function roundChanges(base: Bracket, custom: Bracket): string[] {
  const before = mainRounds(base)
  const after = mainRounds(custom)
  const out: string[] = []
  if (before.length !== after.length)
    out.push(`${after.length} round${after.length === 1 ? '' : 's'}`)
  for (const round of after) {
    const old = before.find((r) => r.index === round.index)
    if (round.kind === 'points') out.push(`round ${round.index}: top ${round.advance} by points`)
    if (old ? String(old.weeks) !== String(round.weeks) : round.weeks.length > 1)
      out.push(`round ${round.index}: ${weeksLabel(round.weeks)}`)
  }
  return out
}

function seedChanges(base: Bracket, custom: Bracket): string[] {
  if (base.seedsKnown === false) return []
  const seeds = (b: Bracket): Map<number, number> =>
    new Map(b.entrants.map((e) => [e.rosterId, e.seed]))
  const before = seeds(base)
  const after = seeds(custom)
  const moved = [...after]
    .flatMap(([id, seed]) => {
      const old = before.get(id)
      return old === undefined || old === seed ? [] : [{ old, seed }]
    })
    .sort((x, y) => x.old - y.old)
  const isSwap = (m: { old: number; seed: number }): boolean =>
    moved.some((o) => o.old === m.seed && o.seed === m.old)
  const out = moved
    .filter((m) => isSwap(m) && m.old < m.seed)
    .map((m) => `seeds ${m.old} ↔ ${m.seed}`)
  if (moved.some((m) => !isSwap(m))) out.push('other seeds')
  return out
}

/** Spec §9.1: how a custom bracket differs from the Sleeper one, as short labels. */
export function changesFrom(base: Bracket, custom: Bracket): string[] {
  const out: string[] = []
  const field = mainField(custom).length
  if (field !== mainField(base).length) out.push(`${field} teams`)
  const byes = byeCount(custom)
  if (byes !== byeCount(base))
    out.push(byes === 0 ? 'no byes' : `${byes} bye${byes > 1 ? 's' : ''}`)
  out.push(...roundChanges(base, custom))
  const [old, now] = [base.format, custom.format]
  if (scoringLabel(old) !== scoringLabel(now)) out.push(scoringLabel(now))
  if (old.lineup !== now.lineup) out.push(LINEUP_LABELS[now.lineup])
  if (old.seedBonus !== now.seedBonus) out.push(`+${now.seedBonus} to the higher seed`)
  if (old.reseed !== now.reseed) out.push(now.reseed ? 're-seeded each round' : 'no re-seeding')
  return [...out, ...seedChanges(base, custom)]
}

/**
 * A custom bracket from outside the main process, checked field by field and reduced to the known
 * ones. What only Sleeper brackets carry is dropped.
 */
export function cleanCustom(bracket: Bracket): Bracket {
  const { leagueId, season } = bracket
  try {
    const payload = parseSharePayload({
      v: 1,
      kind: 'bracket',
      leagueId,
      season,
      bracket,
      challenge: null
    })
    if (payload.kind !== 'bracket') throw new Error('Not a bracket')
    const clean: Bracket = { ...payload.bracket, source: 'custom', official: false }
    delete clean.decided
    delete clean.seedsKnown
    return clean
  } catch (err) {
    if (!(err instanceof ShareCodeError)) throw err
    throw new Error(`This bracket is not valid (${err.detail ?? err.reason}).`)
  }
}

/** Refuses, with a message for the user, a bracket whose parts do not fit together or the league. */
export function checkCustom(data: PlayoffsData, bracket: Bracket): void {
  if (!bracket.name.trim()) throw new Error('Give the bracket a name.')
  const league = new Set(data.teams.map((t) => t.rosterId))
  if (bracket.entrants.length < 2) throw new Error('A bracket needs at least two teams.')
  if (bracket.entrants.some((e) => !league.has(e.rosterId)))
    throw new Error('A team of this bracket is not in the league.')

  const teams = new Set(bracket.entrants.map((e) => e.rosterId))
  const seeds = new Set(bracket.entrants.map((e) => e.seed))
  for (const m of bracket.matches) {
    if (!bracket.rounds.some((r) => r.section === m.section && r.index === m.round))
      throw new Error(`A match is in round ${m.round}, which this bracket does not have.`)
    for (const slot of [m.a, m.b]) {
      if ('seed' in slot && !seeds.has(slot.seed))
        throw new Error(`No team has seed ${slot.seed}, which a match needs.`)
      if ('rosterId' in slot && !teams.has(slot.rosterId))
        throw new Error('A match has a team that is not in this bracket.')
    }
  }
  if (mainRounds(bracket).length === 0) throw new Error('A bracket needs at least one round.')
  for (const r of bracket.rounds) {
    if (r.kind === 'points' && r.advance === undefined)
      throw new Error(`Round ${r.index} needs the number of teams that go through.`)
    // Setting the weeks it already has runs every check of the editor: length, order, week 18.
    setRoundWeeks(bracket, r.section, r.index, r.weeks)
  }
}

/** What picks depend on (spec §4.1): a change here bumps `revision`. */
export const structureOf = (b: Bracket): string =>
  JSON.stringify([[...b.entrants].sort((x, y) => x.seed - y.seed), b.rounds, b.matches])
