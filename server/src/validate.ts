import type {
  Bracket,
  BracketFormat,
  BracketMatch,
  BracketPayload,
  BracketRound,
  ChallengeSettings,
  Slot
} from '../../src/shared/playoffs'
import type { SaveEntryRequest } from './api'
import { ApiError } from './errors'

/**
 * Every payload is checked by hand and rebuilt field by field: what is stored holds only the fields
 * below, in this order, whatever the client sent.
 */

type Json = Record<string, unknown>

const MAX_WEEK = 18
const MAX_ENTRANTS = 32
const MAX_ROUNDS = 12
const MAX_MATCHES = 64
const MAX_NAME = 80
// As wide as the app's own share codes allow, so what it can save it can also publish.
const MAX_BRACKET_NAME = 200
const MAX_NOTE = 1_000
const MAX_POINTS = 100_000
const MAX_TIEBREAK = 10_000

/** Starts with a letter or digit, so a key such as `__proto__` never passes. */
const ID = /^[A-Za-z0-9][\w:.#/-]{0,99}$/
const SLEEPER_ID = /^[0-9]{1,24}$/
const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,9})?)?(Z|[+-]\d{2}:\d{2})$/

function fail(path: string, expected: string): never {
  throw new ApiError(400, 'invalid_request', `${path}: ${expected}`, { path })
}

export function object(value: unknown, path: string): Json {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    fail(path, 'must be an object')
  }
  return value as Json
}

function array(value: unknown, path: string, max: number): unknown[] {
  if (!Array.isArray(value)) fail(path, 'must be an array')
  if (value.length > max) fail(path, `must have at most ${max} items`)
  return value
}

function number(value: unknown, path: string, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
    fail(path, `must be a number from ${min} to ${max}`)
  }
  return value
}

export function integer(value: unknown, path: string, min: number, max: number): number {
  if (!Number.isInteger(number(value, path, min, max))) fail(path, 'must be a whole number')
  return value as number
}

export function boolean(value: unknown, path: string): boolean {
  if (typeof value !== 'boolean') fail(path, 'must be true or false')
  return value
}

export const optionalBoolean = (value: unknown, path: string): boolean | undefined =>
  value === undefined ? undefined : boolean(value, path)

/** A short text: trimmed, not empty, no control characters except a pasted tab or line break. */
export function text(value: unknown, path: string, max = MAX_NAME): string {
  if (typeof value !== 'string') fail(path, 'must be a text')
  const trimmed = value.trim()
  if (!trimmed || trimmed.length > max) fail(path, `must have 1 to ${max} characters`)
  if (/[^\P{Cc}\t\n\r]/u.test(trimmed)) fail(path, 'must not have control characters')
  return trimmed
}

function oneOf<T extends string>(value: unknown, path: string, options: readonly T[]): T {
  if (!options.includes(value as T)) fail(path, `must be one of ${options.join(', ')}`)
  return value as T
}

function id(value: unknown, path: string): string {
  if (typeof value !== 'string' || !ID.test(value)) fail(path, 'must be an id')
  return value
}

export function sleeperId(value: unknown, path: string): string {
  if (typeof value !== 'string' || !SLEEPER_ID.test(value)) fail(path, 'must be a Sleeper id')
  return value
}

const rosterId = (value: unknown, path: string): number => integer(value, path, 1, 1_000)

function time(value: unknown, path: string): string {
  const ms = typeof value === 'string' && ISO_TIME.test(value) ? Date.parse(value) : NaN
  if (Number.isNaN(ms)) fail(path, 'must be an ISO 8601 time with a zone')
  return new Date(ms).toISOString()
}

function unique(values: readonly (string | number)[], path: string, what: string): void {
  if (new Set(values).size !== values.length) fail(path, `${what} must not repeat`)
}

const SECTIONS = ['main', 'consolation'] as const

function slot(value: unknown, path: string): Slot {
  const o = object(value, path)
  if ('seed' in o) return { seed: integer(o.seed, `${path}.seed`, 1, 1_000) }
  if ('rosterId' in o) return { rosterId: rosterId(o.rosterId, `${path}.rosterId`) }
  if ('winnerOf' in o) return { winnerOf: id(o.winnerOf, `${path}.winnerOf`) }
  if ('loserOf' in o) return { loserOf: id(o.loserOf, `${path}.loserOf`) }
  if ('qualifier' in o) {
    const q = object(o.qualifier, `${path}.qualifier`)
    return {
      qualifier: {
        section: oneOf(q.section, `${path}.qualifier.section`, SECTIONS),
        round: integer(q.round, `${path}.qualifier.round`, 1, MAX_ROUNDS),
        rank: integer(q.rank, `${path}.qualifier.rank`, 1, MAX_ENTRANTS)
      }
    }
  }
  return fail(path, 'must be a seed, rosterId, winnerOf, loserOf or qualifier')
}

function round(value: unknown, path: string): BracketRound {
  const o = object(value, path)
  const weeks = array(o.weeks, `${path}.weeks`, 2).map((w, i) =>
    integer(w, `${path}.weeks[${i}]`, 1, MAX_WEEK)
  )
  if (weeks.length === 0) fail(`${path}.weeks`, 'must have one or two weeks')
  unique(weeks, `${path}.weeks`, 'weeks')
  const kind = oneOf(o.kind, `${path}.kind`, ['h2h', 'points'] as const)
  return {
    section: oneOf(o.section, `${path}.section`, SECTIONS),
    index: integer(o.index, `${path}.index`, 1, MAX_ROUNDS),
    weeks,
    kind,
    ...(kind === 'points' && { advance: integer(o.advance, `${path}.advance`, 1, MAX_ENTRANTS) })
  }
}

function match(value: unknown, path: string): BracketMatch {
  const o = object(value, path)
  return {
    id: id(o.id, `${path}.id`),
    section: oneOf(o.section, `${path}.section`, SECTIONS),
    round: integer(o.round, `${path}.round`, 1, MAX_ROUNDS),
    a: slot(o.a, `${path}.a`),
    b: slot(o.b, `${path}.b`),
    ...(o.place !== undefined && { place: integer(o.place, `${path}.place`, 1, MAX_ENTRANTS) })
  }
}

function format(value: unknown, path: string): BracketFormat {
  const o = object(value, path)
  const s = object(o.scoring, `${path}.scoring`)
  const kind = oneOf(s.kind, `${path}.scoring.kind`, ['league', 'preset', 'rules'] as const)
  const tiebreakers = array(o.tiebreakers, `${path}.tiebreakers`, 3).map((t, i) =>
    oneOf(t, `${path}.tiebreakers[${i}]`, ['bench', 'higherSeed', 'seasonPoints'] as const)
  )
  unique(tiebreakers, `${path}.tiebreakers`, 'tiebreakers')
  return {
    seedRule: oneOf(o.seedRule, `${path}.seedRule`, [
      'record',
      'pointsFor',
      'allPlay',
      'strength',
      'manual'
    ] as const),
    reseed: boolean(o.reseed, `${path}.reseed`),
    scoring:
      kind === 'preset'
        ? {
            kind,
            preset: oneOf(s.preset, `${path}.scoring.preset`, ['ppr', 'half', 'standard'] as const)
          }
        : { kind },
    lineup: oneOf(o.lineup, `${path}.lineup`, [
      'starters',
      'optimal',
      'startersElseOptimal'
    ] as const),
    seedBonus: number(o.seedBonus, `${path}.seedBonus`, 0, MAX_POINTS),
    tiebreakers
  }
}

function bracket(value: unknown, path: string): Bracket {
  const o = object(value, path)
  const source = oneOf(o.source, `${path}.source`, ['sleeper', 'custom'] as const)

  const entrants = array(o.entrants, `${path}.entrants`, MAX_ENTRANTS).map((e, i) => {
    const entrant = object(e, `${path}.entrants[${i}]`)
    return {
      rosterId: rosterId(entrant.rosterId, `${path}.entrants[${i}].rosterId`),
      // Sleeper brackets may carry seeds that mean nothing (`seedsKnown: false`).
      seed: integer(
        entrant.seed,
        `${path}.entrants[${i}].seed`,
        source === 'sleeper' ? 0 : 1,
        1_000
      )
    }
  })
  if (entrants.length < 2) fail(`${path}.entrants`, 'must have at least two teams')
  unique(
    entrants.map((e) => e.rosterId),
    `${path}.entrants`,
    'teams'
  )
  if (source === 'custom') {
    unique(
      entrants.map((e) => e.seed),
      `${path}.entrants`,
      'seeds'
    )
  }

  const rounds = array(o.rounds, `${path}.rounds`, MAX_ROUNDS).map((r, i) =>
    round(r, `${path}.rounds[${i}]`)
  )
  if (!rounds.some((r) => r.section === 'main')) fail(`${path}.rounds`, 'must have a main round')
  unique(
    rounds.map((r) => `${r.section}:${r.index}`),
    `${path}.rounds`,
    'rounds'
  )

  const matches = array(o.matches, `${path}.matches`, MAX_MATCHES).map((m, i) =>
    match(m, `${path}.matches[${i}]`)
  )
  unique(
    matches.map((m) => m.id),
    `${path}.matches`,
    'match ids'
  )
  matches.forEach((m, i) => {
    const at = `${path}.matches[${i}]`
    const own = rounds.find((r) => r.section === m.section && r.index === m.round)
    if (own?.kind !== 'h2h') fail(`${at}.round`, 'must be a head-to-head round of the bracket')
    checkSlot(m.a, m, `${at}.a`, entrants, rounds, matches)
    checkSlot(m.b, m, `${at}.b`, entrants, rounds, matches)
  })

  const teams = new Set(entrants.map((e) => e.rosterId))
  const matchIds = new Set(matches.map((m) => m.id))
  const team = (v: unknown, p: string): number =>
    teams.has(v as number) ? (v as number) : fail(p, 'must be a team of the bracket')
  const matchId = (v: unknown, p: string): string =>
    matchIds.has(v as string) ? (v as string) : fail(p, 'must be a match of the bracket')

  const overrides = array(o.overrides, `${path}.overrides`, MAX_MATCHES).map((v, i) => {
    const at = `${path}.overrides[${i}]`
    const override = object(v, at)
    return {
      matchId: matchId(override.matchId, `${at}.matchId`),
      winner: team(override.winner, `${at}.winner`),
      note: override.note === '' ? '' : text(override.note, `${at}.note`, MAX_NOTE)
    }
  })
  const decided =
    o.decided === undefined
      ? undefined
      : array(o.decided, `${path}.decided`, MAX_MATCHES).map((v, i) => {
          const at = `${path}.decided[${i}]`
          const result = object(v, at)
          return {
            matchId: matchId(result.matchId, `${at}.matchId`),
            winner: team(result.winner, `${at}.winner`),
            loser: team(result.loser, `${at}.loser`)
          }
        })
  const seedsKnown = optionalBoolean(o.seedsKnown, `${path}.seedsKnown`)

  return {
    id: id(o.id, `${path}.id`),
    leagueId: sleeperId(o.leagueId, `${path}.leagueId`),
    season: integer(o.season, `${path}.season`, 2000, 2100),
    name: text(o.name, `${path}.name`, MAX_BRACKET_NAME),
    source,
    official: boolean(o.official, `${path}.official`),
    entrants,
    rounds,
    matches,
    format: format(o.format, `${path}.format`),
    overrides,
    ...(decided && { decided }),
    ...(seedsKnown !== undefined && { seedsKnown }),
    revision: integer(o.revision, `${path}.revision`, 0, 1_000_000)
  }
}

/** Feeds must come from an earlier round, or from the main section: so they can never form a loop. */
function checkSlot(
  from: Slot,
  into: BracketMatch,
  path: string,
  entrants: Bracket['entrants'],
  rounds: BracketRound[],
  matches: BracketMatch[]
): void {
  const feeds = (section: string, index: number): boolean =>
    section === into.section ? index < into.round : section === 'main'
  if ('seed' in from) {
    if (!entrants.some((e) => e.seed === from.seed)) fail(path, 'must be a seed of the bracket')
  } else if ('rosterId' in from) {
    if (!entrants.some((e) => e.rosterId === from.rosterId)) {
      fail(path, 'must be a team of the bracket')
    }
  } else if ('qualifier' in from) {
    const q = from.qualifier
    const source = rounds.find((r) => r.section === q.section && r.index === q.round)
    if (source?.kind !== 'points' || !feeds(q.section, q.round)) {
      fail(path, 'must be a place of an earlier points round')
    }
    // The consolation also takes teams the main round knocked out: the ranks below its cut.
    const last =
      into.section === 'consolation' && q.section === 'main'
        ? mainTeamsIn(q.round, entrants, rounds, matches)
        : (source.advance ?? 0)
    if (q.rank > last) fail(path, `must be one of the first ${last} places of that round`)
  } else {
    const sourceId = 'winnerOf' in from ? from.winnerOf : from.loserOf
    const source = matches.find((m) => m.id === sourceId)
    if (!source || !feeds(source.section, source.round)) fail(path, 'must be an earlier match')
  }
}

/**
 * How many teams play in a main round. Everyone starts there but the teams placed straight into the
 * consolation; a first-round bye has no slot of its own when a points round comes next.
 */
function mainTeamsIn(
  index: number,
  entrants: Bracket['entrants'],
  rounds: BracketRound[],
  matches: BracketMatch[]
): number {
  const elsewhere = new Set<number>()
  for (const m of matches) {
    if (m.section !== 'consolation') continue
    for (const s of [m.a, m.b]) {
      const team = knownTeam(s, entrants)
      if (team !== null) elsewhere.add(team)
    }
  }
  let teams = entrants.length - elsewhere.size
  const main = rounds.filter((r) => r.section === 'main').sort((a, b) => a.index - b.index)
  for (const round of main) {
    if (round.index === index) break
    if (round.kind === 'points') teams = round.advance ?? 0
    else {
      // Every match knocks one team out, except those between teams that had already lost.
      teams -= matches.filter(
        (m) =>
          m.section === 'main' && m.round === round.index && !('loserOf' in m.a && 'loserOf' in m.b)
      ).length
    }
  }
  return teams
}

function challenge(value: unknown, path: string, of: Bracket): ChallengeSettings {
  const o = object(value, path)
  if (o.bracketId !== of.id) fail(`${path}.bracketId`, 'must be the id of the bracket')
  const main = of.rounds.filter((r) => r.section === 'main')

  const mode = oneOf(o.mode, `${path}.mode`, ['full', 'byRound'] as const)
  if (mode === 'full' && (of.format.reseed || main.some((r) => r.kind === 'points'))) {
    fail(`${path}.mode`, 'must be byRound when the bracket re-seeds or has a points round')
  }

  const locks = array(o.locks, `${path}.locks`, MAX_ROUNDS).map((l, i) => {
    const at = `${path}.locks[${i}]`
    const lock = object(l, at)
    const index = integer(lock.round, `${at}.round`, 1, MAX_ROUNDS)
    if (!main.some((r) => r.index === index)) fail(`${at}.round`, 'must be a main round')
    return { round: index, at: time(lock.at, `${at}.at`) }
  })
  unique(
    locks.map((l) => l.round),
    `${path}.locks`,
    'rounds'
  )
  // Without a lock time a round would stay open for ever.
  const first = Math.min(...main.map((r) => r.index))
  const needed = mode === 'full' ? [first] : main.map((r) => r.index)
  const missing = needed.filter((r) => !locks.some((l) => l.round === r))
  if (missing.length) fail(`${path}.locks`, `must have a lock for round ${missing.join(', ')}`)

  return {
    bracketId: of.id,
    mode,
    roundPoints: array(o.roundPoints, `${path}.roundPoints`, MAX_ROUNDS).map((p, i) =>
      number(p, `${path}.roundPoints[${i}]`, 0, MAX_POINTS)
    ),
    upsetBonus: boolean(o.upsetBonus, `${path}.upsetBonus`),
    tiebreak: boolean(o.tiebreak, `${path}.tiebreak`),
    locks: locks.sort((a, b) => a.round - b.round)
  }
}

export function bracketPayload(value: unknown, path: string): BracketPayload {
  const o = object(value, path)
  if (o.v !== 1) fail(`${path}.v`, 'must be 1')
  if (o.kind !== 'bracket') fail(`${path}.kind`, 'must be "bracket"')
  const checked = bracket(o.bracket, `${path}.bracket`)
  if (o.leagueId !== checked.leagueId) fail(`${path}.leagueId`, "must be the bracket's league")
  if (o.season !== checked.season) fail(`${path}.season`, "must be the bracket's season")
  return {
    v: 1,
    kind: 'bracket',
    leagueId: checked.leagueId,
    season: checked.season,
    bracket: checked,
    challenge: o.challenge === null ? null : challenge(o.challenge, `${path}.challenge`, checked)
  }
}

/** Picks for the main section of this bracket, each for a team that can be in that match. */
export function entryPicks(value: unknown, of: Bracket): SaveEntryRequest {
  const o = object(value, 'body')
  const teams = new Set(of.entrants.map((e) => e.rosterId))

  const picks: Record<string, number> = {}
  for (const [matchId, pick] of entriesOf(o.picks, 'picks')) {
    const at = `picks.${matchId}`
    const target = of.matches.find((m) => m.id === matchId && m.section === 'main')
    if (!target) fail(at, 'must be a main match of the bracket')
    // Re-seeding pairs every round after the first afresh, whatever its slots say.
    const repaired = of.format.reseed && target.round > 1
    const known = [target.a, target.b].map((s) => (repaired ? null : knownTeam(s, of.entrants)))
    const possible = known.every((t) => t !== null) ? known.includes(pick as number) : true
    if (!teams.has(pick as number) || !possible) fail(at, 'must be a team of that match')
    picks[matchId] = pick as number
  }

  const roundPicks: Record<string, number[]> = {}
  for (const [key, chosen] of entriesOf(o.roundPicks, 'roundPicks')) {
    const at = `roundPicks.${key}`
    const target = of.rounds.find((r) => r.section === 'main' && String(r.index) === key)
    if (target?.kind !== 'points') fail(at, 'must be a main points round of the bracket')
    const ids = array(chosen, at, target.advance ?? 0).map((t) =>
      teams.has(t as number) ? (t as number) : fail(at, 'must be teams of the bracket')
    )
    unique(ids, at, 'teams')
    if (ids.length) roundPicks[key] = ids.sort((a, b) => a - b)
  }

  return {
    bracketRevision: integer(o.bracketRevision, 'bracketRevision', 0, 1_000_000),
    picks,
    roundPicks,
    tiebreakGuess:
      o.tiebreakGuess === null ? null : number(o.tiebreakGuess, 'tiebreakGuess', 0, MAX_TIEBREAK)
  }
}

function entriesOf(value: unknown, path: string): [string, unknown][] {
  const entries = Object.entries(object(value, path))
  if (entries.length > MAX_MATCHES) fail(path, `must have at most ${MAX_MATCHES} items`)
  return entries
}

/** The team of a slot that depends on no result; null otherwise. */
function knownTeam(from: Slot, entrants: Bracket['entrants']): number | null {
  if ('rosterId' in from) return from.rosterId
  if ('seed' in from) return entrants.find((e) => e.seed === from.seed)?.rosterId ?? null
  return null
}
