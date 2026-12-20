/** The Customise panel's draft (playoffs spec §9.3): from a bracket, edited, and back to one. */
import {
  DEFAULT_BRACKET_FORMAT,
  type Bracket,
  type BracketOverride,
  type BracketSection,
  type StandingRow
} from '@shared/playoffs'
import type { BracketView, NewBracketInput, PlayoffsOverview } from '@shared/playoffsApi'
import { sectionRounds } from './playoffsView'

export type Draft = NewBracketInput

const DEFAULT_START_WEEK = 15

/** Teams placed straight into a section's matches, by seed or roster id. */
function placedIn(bracket: Bracket, section: BracketSection): Set<number> {
  const bySeed = new Map(bracket.entrants.map((e) => [e.seed, e.rosterId]))
  const out = new Set<number>()
  for (const m of bracket.matches) {
    if (m.section !== section) continue
    for (const s of [m.a, m.b]) {
      const id = 'rosterId' in s ? s.rosterId : 'seed' in s ? bySeed.get(s.seed) : undefined
      if (id !== undefined) out.add(id)
    }
  }
  return out
}

/**
 * The main section's teams in seed order, by the engine's rule (`mainField` in
 * src/main/playoffs/generate.ts, which the renderer cannot import; a test compares the two). A
 * points round has no slots, so teams that enter in one are found otherwise: a field that opens on
 * points is everyone not placed in the consolation, and byes into a points round 2 are the seeds
 * above the lowest one placed.
 */
export function fieldOf(bracket: Bracket): number[] {
  const [first, second] = sectionRounds(bracket, 'main')
  const entrants = [...bracket.entrants].sort((a, b) => a.seed - b.seed)
  const placed = placedIn(bracket, first?.kind === 'points' ? 'consolation' : 'main')
  const named = entrants.filter((e) => placed.has(e.rosterId))
  const field =
    first?.kind === 'points'
      ? entrants.filter((e) => !placed.has(e.rosterId))
      : second?.kind === 'points'
        ? entrants.filter((e) => e.seed <= Math.max(...named.map((n) => n.seed)))
        : named
  return field.map((e) => e.rosterId)
}

/** My team's place in the field, for the masthead; null when out of it or seeds are unknown. */
export function mySeed(bracket: Bracket, me: number | null): { seed: number; of: number } | null {
  if (me === null || bracket.seedsKnown === false) return null
  const field = fieldOf(bracket)
  const seed = bracket.entrants.find((e) => e.rosterId === me)?.seed
  return seed !== undefined && field.includes(me) ? { seed, of: field.length } : null
}

/** The options that would generate this bracket. */
export function draftOf(bracket: Bracket): Draft {
  const rounds = sectionRounds(bracket, 'main')
  const rosterIds = fieldOf(bracket)
  const consolation =
    sectionRounds(bracket, 'consolation').length === 0
      ? 'none'
      : bracket.entrants.length > rosterIds.length
        ? 'leftOut'
        : 'firstRoundLosers'
  return {
    name: bracket.name,
    rosterIds,
    startWeek: rounds[0]?.weeks[0] ?? DEFAULT_START_WEEK,
    weeksPerRound: rounds.map((r) => r.weeks.length),
    pointsRounds: Object.fromEntries(
      rounds.flatMap((r) => (r.kind === 'points' ? [[r.index, r.advance ?? 2]] : []))
    ),
    thirdPlace: bracket.matches.some((m) => m.section === 'main' && m.place === 3),
    consolation,
    format: structuredClone(bracket.format)
  }
}

/** A new bracket: Sleeper's field and start week when it has them, else every team from week 15. */
export function newDraft(overview: PlayoffsOverview): Draft {
  const order = bySeed(overview.standings)
  const everyone = order.length > 0 ? order : overview.teams.map((t) => t.rosterId)
  const size = overview.sleeper.teams ?? everyone.length
  return normalizeDraft({
    name: 'Custom bracket',
    rosterIds: everyone.slice(0, Math.max(2, size)),
    startWeek: overview.sleeper.startWeek ?? DEFAULT_START_WEEK,
    weeksPerRound: [],
    pointsRounds: {},
    thirdPlace: false,
    consolation: 'none',
    format: structuredClone(DEFAULT_BRACKET_FORMAT)
  })
}

export interface PlannedRound {
  index: number
  teams: number
  /** Set for a points round. */
  advance?: number
  /** Teams left after it. */
  left: number
}

/** The main rounds a field needs, as the generator counts them. */
export function planRounds(field: number, pointsRounds: Record<number, number>): PlannedRound[] {
  const out: PlannedRound[] = []
  let teams = field
  while (teams > 1) {
    const index = out.length + 1
    const advance = pointsRounds[index]
    let left = 1
    if (advance !== undefined && teams > 2) {
      // An impossible number is the generator's to refuse; the plan only has to end.
      left = Math.min(Math.max(2, advance), teams - 1)
      out.push({ index, teams, advance, left })
    } else {
      while (left * 2 < teams) left *= 2
      out.push({ index, teams, left })
    }
    teams = left
  }
  return out
}

/** Weeks and points rounds fitted to the rounds the field needs: added rounds last one week. */
export function normalizeDraft(draft: Draft): Draft {
  const rounds = planRounds(draft.rosterIds.length, draft.pointsRounds ?? {})
  return {
    ...draft,
    weeksPerRound: rounds.map((_, i) => draft.weeksPerRound[i] ?? 1),
    pointsRounds: Object.fromEntries(
      rounds.flatMap((r) => (r.advance === undefined ? [] : [[r.index, r.advance]]))
    )
  }
}

/** Turns a main round into a points round (the largest power of two goes through) or back. */
export function setRoundKind(draft: Draft, index: number, kind: 'h2h' | 'points'): Draft {
  const pointsRounds = { ...draft.pointsRounds }
  if (kind === 'h2h') delete pointsRounds[index]
  else {
    const teams = planRounds(draft.rosterIds.length, pointsRounds)[index - 1]?.teams ?? 0
    let advance = 2
    while (advance * 2 < teams) advance *= 2
    pointsRounds[index] = advance
  }
  return normalizeDraft({ ...draft, pointsRounds })
}

export function setAdvance(draft: Draft, index: number, advance: number): Draft {
  return normalizeDraft({ ...draft, pointsRounds: { ...draft.pointsRounds, [index]: advance } })
}

export function setWeeks(draft: Draft, index: number, weeks: number): Draft {
  return {
    ...draft,
    weeksPerRound: draft.weeksPerRound.map((w, i) => (i === index - 1 ? weeks : w))
  }
}

const bySeed = (rows: StandingRow[]): number[] =>
  [...rows].sort((a, b) => a.seed - b.seed).map((r) => r.rosterId)

/** A field edited by hand: the seed rule no longer describes it. */
export function setField(draft: Draft, rosterIds: number[]): Draft {
  return normalizeDraft({
    ...draft,
    rosterIds,
    format: { ...draft.format, seedRule: 'manual' }
  })
}

export function moveTeam(ids: number[], from: number, to: number): number[] {
  if (from === to || from < 0 || to < 0 || from >= ids.length || to >= ids.length) return ids
  const out = [...ids]
  out.splice(to, 0, ...out.splice(from, 1))
  return out
}

/** The same number of teams, taken and seeded under another rule. */
export function applySeedRule(
  draft: Draft,
  rule: Draft['format']['seedRule'],
  rows: StandingRow[]
): Draft {
  return normalizeDraft({
    ...draft,
    rosterIds: bySeed(rows).slice(0, draft.rosterIds.length),
    format: { ...draft.format, seedRule: rule }
  })
}

/** A smaller field loses its last seeds; a larger one takes the best teams not in it. */
export function resizeField(draft: Draft, size: number, rows: StandingRow[]): Draft {
  const extra = bySeed(rows).filter((id) => !draft.rosterIds.includes(id))
  return normalizeDraft({ ...draft, rosterIds: [...draft.rosterIds, ...extra].slice(0, size) })
}

/** Does the draft play a different bracket, rather than the same one under other scoring? */
export function shapeChanged(a: Draft, b: Draft): boolean {
  const shape = (d: Draft): string =>
    JSON.stringify([
      d.rosterIds,
      d.startWeek,
      d.weeksPerRound,
      Object.entries(d.pointsRounds ?? {}),
      d.thirdPlace,
      d.consolation
    ])
  return shape(a) !== shape(b)
}

/** A change after which picks no longer mean the same: the shape, or how later rounds are paired. */
export function structuralChange(a: Draft, b: Draft): boolean {
  return shapeChanged(a, b) || a.format.reseed !== b.format.reseed
}

export const sameDraft = (a: Draft, b: Draft): boolean => JSON.stringify(a) === JSON.stringify(b)

/** Everything the preview depends on: all but the name. */
export const previewKey = (d: Draft): string => JSON.stringify({ ...d, name: '' })

/** True when both brackets pair the same slots in the same rounds. */
export function sameShape(a: Bracket, b: Bracket): boolean {
  const shape = (x: Bracket): string =>
    JSON.stringify([
      x.rounds.map((r) => [r.section, r.index, r.weeks, r.kind, r.advance ?? null]),
      x.matches.map((m) => [m.id, m.section, m.round, m.a, m.b, m.place ?? null]),
      [...x.entrants].sort((p, q) => p.seed - q.seed).map((e) => [e.seed, e.rosterId])
    ])
  return shape(a) === shape(b)
}

/** Who a match is between, spelled out to the teams it starts from. */
function lineage(bracket: Bracket, matchId: string): string {
  const m = bracket.matches.find((x) => x.id === matchId)
  if (!m) return '?'
  const side = (s: typeof m.a): string => {
    if ('rosterId' in s) return String(s.rosterId)
    if ('seed' in s)
      return String(bracket.entrants.find((e) => e.seed === s.seed)?.rosterId ?? `seed ${s.seed}`)
    if ('winnerOf' in s) return `W(${lineage(bracket, s.winnerOf)})`
    if ('loserOf' in s) return `L(${lineage(bracket, s.loserOf)})`
    const { section, round, rank } = s.qualifier
    return `Q${section}${round}.${rank}(${fieldOf(bracket).join()})`
  }
  return `${side(m.a)} v ${side(m.b)}`
}

/** Manual results that still belong to the same pairing in the rebuilt bracket. */
export function keptOverrides(before: Bracket, after: Bracket): BracketOverride[] {
  return before.overrides.filter(
    (o) =>
      after.matches.some((m) => m.id === o.matchId) &&
      lineage(before, o.matchId) === lineage(after, o.matchId)
  )
}

/**
 * What to save: the stored bracket under its new name and format, or, when the shape changed, the
 * generated one with the stored one's identity and the manual results that still apply.
 */
export function draftToBracket(base: Bracket, draft: Draft, generated: Bracket | null): Bracket {
  const name = draft.name.trim()
  if (!shapeChanged(draftOf(base), draft))
    return { ...base, name, format: structuredClone(draft.format) }
  if (!generated) throw new Error('The changed bracket has not been built yet.')
  return {
    ...generated,
    id: base.id,
    leagueId: base.leagueId,
    season: base.season,
    name,
    source: 'custom',
    official: base.official,
    overrides: keptOverrides(base, generated),
    revision: base.revision
  }
}

/** The preview to draw: none when a format-only edit would show a shape that is not the saved one. */
export function previewFits(base: BracketView | null, draft: Draft, preview: BracketView): boolean {
  if (!base) return true
  return shapeChanged(draftOf(base.bracket), draft) || sameShape(base.bracket, preview.bracket)
}

/**
 * True when the rebuilt bracket has other matches than the stored one although the draft asks for
 * the same format: a copied Sleeper bracket, whose placement games the generator does not make.
 */
export function losesMatches(base: Bracket, draft: Draft, generated: Bracket): boolean {
  const before = draftOf(base)
  const sameFormat =
    before.rosterIds.length === draft.rosterIds.length &&
    before.thirdPlace === draft.thirdPlace &&
    before.consolation === draft.consolation &&
    JSON.stringify(before.pointsRounds) === JSON.stringify(draft.pointsRounds)
  return sameFormat && base.matches.length !== generated.matches.length
}

/** What the customiser should know before saving, in one or more sentences; null when nothing. */
export function draftNote(
  base: BracketView,
  draft: Draft,
  preview: BracketView | null,
  hasChallenge: boolean
): string | null {
  const before = draftOf(base.bracket)
  const out: string[] = []
  if (shapeChanged(before, draft)) {
    if (preview && losesMatches(base.bracket, draft, preview.bracket))
      out.push('The bracket is rebuilt from these settings: Sleeper’s placement games are dropped.')
    const manual = base.bracket.overrides.length
    if (manual > 0) {
      const kept = preview ? keptOverrides(base.bracket, preview.bracket).length : 0
      out.push(
        `${kept} of ${manual} result${manual === 1 ? '' : 's'} set by hand still fit${kept === 1 ? 's' : ''} and will be kept; the preview leaves them out.`
      )
    }
  } else if (preview && !previewFits(base, draft, preview)) {
    out.push('Scores under these settings show once you save.')
  }
  if (hasChallenge && structuralChange(before, draft))
    out.push('Everyone in the challenge will need new picks.')
  return out.length > 0 ? out.join(' ') : null
}
