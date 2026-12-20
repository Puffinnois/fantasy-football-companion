import type {
  Bracket,
  BracketEntrant,
  BracketMatch,
  BracketRound,
  BracketSection,
  GenerateOptions,
  Slot
} from '@shared/playoffs'

/** The NFL regular season's last week: no round may run past it. */
export const LAST_WEEK = 18

interface RoundPlan {
  weeks: number[]
  /** Set for a points round. */
  advance?: number
}

const ID_PREFIX: Record<BracketSection, string> = { main: 'main', consolation: 'con' }

/** Rounds of head-to-head play a field needs. */
function h2hRounds(teams: number): number {
  let rounds = 0
  for (let size = 1; size < teams; size *= 2) rounds++
  return rounds
}

/** Seed positions of a bracket of `size` (a power of two): 1, 8, 4, 5, 2, 7, 3, 6. */
function seedOrder(size: number): number[] {
  let order = [1]
  while (order.length < size) {
    const next = order.length * 2 + 1
    order = order.flatMap((s) => [s, next - s])
  }
  return order
}

/**
 * One section from its entry slots, best first. A head-to-head round after the start or after a
 * points round seeds the bracket afresh, its top slots taking the byes; later ones pair neighbours.
 */
function buildSection(
  section: BracketSection,
  entry: Slot[],
  plan: RoundPlan[]
): { rounds: BracketRound[]; matches: BracketMatch[] } {
  const rounds: BracketRound[] = []
  const matches: BracketMatch[] = []
  let alive = entry
  let inSeedOrder = true
  plan.forEach(({ weeks, advance }, i) => {
    const round = i + 1
    if (advance !== undefined) {
      rounds.push({ section, index: round, weeks: [...weeks], kind: 'points', advance })
      alive = Array.from({ length: advance }, (_, k) => ({
        qualifier: { section, round, rank: k + 1 }
      }))
      inSeedOrder = true
      return
    }
    rounds.push({ section, index: round, weeks: [...weeks], kind: 'h2h' })
    const positions: (Slot | undefined)[] = inSeedOrder
      ? seedOrder(2 ** h2hRounds(alive.length)).map((s) => alive[s - 1])
      : alive
    const isFinal = alive.length === 2
    const next: Slot[] = []
    let number = 0
    for (let p = 0; p < positions.length; p += 2) {
      const a = positions[p]!
      const b = positions[p + 1]
      if (!b) {
        next.push(a)
        continue
      }
      const id = `${ID_PREFIX[section]}-r${round}-m${++number}`
      matches.push({ id, section, round, a, b, ...(isFinal ? { place: 1 } : {}) })
      next.push({ winnerOf: id })
    }
    alive = next
    inSeedOrder = false
  })
  return { rounds, matches }
}

/** Each main round in order: how many a points round lets through, undefined for head-to-head. */
function planMain(options: GenerateOptions): (number | undefined)[] {
  const pointsRounds = options.pointsRounds ?? {}
  const advances: (number | undefined)[] = []
  let alive = options.rosterIds.length
  while (alive > 1) {
    const round = advances.length + 1
    const advance = pointsRounds[round]
    if (advance === undefined) {
      alive = 2 ** (h2hRounds(alive) - 1)
    } else {
      if (!Number.isInteger(advance) || advance < 2 || advance >= alive) {
        throw new Error(
          `Round ${round} has ${alive} teams: a points round there must let through between 2 and ${alive - 1}, not ${advance}.`
        )
      }
      alive = advance
    }
    advances.push(advance)
  }
  const extra = Object.keys(pointsRounds).find((r) => advances[Number(r) - 1] === undefined)
  if (extra !== undefined) {
    throw new Error(`There is no round ${extra} to play as a points round.`)
  }
  return advances
}

function scheduleWeeks(startWeek: number, weeksPerRound: number[]): number[][] {
  if (!Number.isInteger(startWeek) || startWeek < 1) {
    throw new Error(`The start week must be a week of the season, not ${startWeek}.`)
  }
  let week = startWeek
  const weeks = weeksPerRound.map((count) => {
    if (count !== 1 && count !== 2) throw new Error('A round lasts one or two weeks.')
    return Array.from({ length: count }, () => week++)
  })
  if (week - 1 > LAST_WEEK) {
    throw new Error(`This format ends in week ${week - 1}, past week ${LAST_WEEK}.`)
  }
  return weeks
}

/** Entry slots of a consolation fed by the main first round's losers, best expected team first. */
function firstRoundLosers(main: BracketMatch[], field: number, advance?: number): Slot[] {
  if (advance !== undefined) {
    return Array.from({ length: field - advance }, (_, i) => ({
      qualifier: { section: 'main', round: 1, rank: advance + i + 1 }
    }))
  }
  const lowerSeed = (m: BracketMatch): number => ('seed' in m.b ? m.b.seed : 0)
  return main
    .filter((m) => m.round === 1)
    .sort((x, y) => lowerSeed(x) - lowerSeed(y))
    .map((m) => ({ loserOf: m.id }))
}

/**
 * Spec §4.2: a seeded single-elimination bracket. Left-out teams become entrants seeded after the
 * field. The consolation uses the main rounds' weeks; when its teams need more rounds than there
 * are, it opens with a points round that cuts them to the number the remaining rounds can hold.
 * Throws with a message for the user when the options do not make a bracket.
 */
export function generateBracket(options: GenerateOptions): Bracket {
  const { rosterIds, consolation } = options
  const field = rosterIds.length
  const leftOut = consolation === 'leftOut' ? (options.leftOut ?? []) : []
  const teams = [...rosterIds, ...leftOut]
  if (field < 2) throw new Error('A bracket needs at least two teams.')
  if (new Set(teams).size !== teams.length) throw new Error('A team is in the bracket twice.')

  const advances = planMain(options)
  const needed = advances.length
  if (options.weeksPerRound.length !== needed) {
    throw new Error(
      `This format has ${needed} round${needed === 1 ? '' : 's'}, but weeks are given for ${options.weeksPerRound.length}.`
    )
  }
  const weeks = scheduleWeeks(options.startWeek, options.weeksPerRound)
  const main = buildSection(
    'main',
    rosterIds.map((_, i) => ({ seed: i + 1 })),
    advances.map((advance, i) => ({ weeks: weeks[i], advance }))
  )
  const rounds = main.rounds
  const matches = main.matches

  if (options.thirdPlace) {
    const semis = matches.filter((m) => m.round === needed - 1)
    if (semis.length !== 2) {
      throw new Error('A third-place match needs a round with two semi-finals.')
    }
    if (consolation === 'firstRoundLosers' && needed === 2) {
      throw new Error(
        'The first-round losers already play for third place: turn off the third-place match or the consolation.'
      )
    }
    matches.push({
      id: `main-r${needed}-third`,
      section: 'main',
      round: needed,
      a: { loserOf: semis[0].id },
      b: { loserOf: semis[1].id },
      place: 3
    })
  }

  if (consolation !== 'none') {
    const fromLosers = consolation === 'firstRoundLosers'
    const entry: Slot[] = fromLosers
      ? firstRoundLosers(matches, field, advances[0])
      : leftOut.map((_, i) => ({ seed: field + i + 1 }))
    if (entry.length < 2) throw new Error('A consolation bracket needs at least two teams.')
    const available = fromLosers ? weeks.slice(1) : weeks
    const rest = h2hRounds(entry.length)
    const cut = rest > available.length
    if (cut && !fromLosers && advances[0] !== undefined) {
      throw new Error(
        `The ${entry.length} teams left out need ${rest} rounds, but there are only ${available.length}.`
      )
    }
    const plan: RoundPlan[] = cut
      ? available.map((w, i) => ({
          weeks: w,
          advance: i === 0 ? 2 ** (available.length - 1) : undefined
        }))
      : available.slice(0, rest).map((w) => ({ weeks: w }))
    const section = buildSection('consolation', entry, plan)
    rounds.push(...section.rounds)
    matches.push(...section.matches)
  }

  return {
    id: options.id,
    leagueId: options.leagueId,
    season: options.season,
    name: options.name,
    source: 'custom',
    official: false,
    entrants: teams.map((rosterId, i) => ({ rosterId, seed: i + 1 })),
    rounds,
    matches,
    format: structuredClone(options.format),
    overrides: [],
    revision: 1
  }
}

/** Spec §4.2: a warning when a round uses week 18, when NFL teams rest starters; else null. */
export function week18Warning(bracket: Pick<Bracket, 'rounds'>): string | null {
  return bracket.rounds.some((r) => r.weeks.includes(LAST_WEEK))
    ? `A round uses week ${LAST_WEEK}, when many NFL teams rest their starters.`
    : null
}

/** Teams placed straight into a section's matches, by seed or roster id. */
function placedIn(bracket: Bracket, section: BracketSection): Set<number> {
  const bySeed = new Map(bracket.entrants.map((e) => [e.seed, e.rosterId]))
  const out = new Set<number>()
  for (const m of bracket.matches) {
    if (m.section !== section) continue
    for (const slot of [m.a, m.b]) {
      const id =
        'rosterId' in slot ? slot.rosterId : 'seed' in slot ? bySeed.get(slot.seed) : undefined
      if (id !== undefined) out.add(id)
    }
  }
  return out
}

/**
 * Who starts in the main section, in seed order; every other entrant was left out of it. A points
 * round has no slots, so a team that enters in one is not named by any main match:
 * - a field that opens on points is everyone not placed in the consolation;
 * - byes that lead into a points round go to the top seeds, and the field's last seed always plays
 *   in round 1, so the field is every seed down to the lowest one placed.
 */
export function mainField(bracket: Bracket): number[] {
  const kindOf = (index: number): BracketRound['kind'] | undefined =>
    bracket.rounds.find((r) => r.section === 'main' && r.index === index)?.kind
  const entrants = [...bracket.entrants].sort((a, b) => a.seed - b.seed)
  const field = (isIn: (entrant: BracketEntrant) => boolean): number[] =>
    entrants.filter(isIn).map((e) => e.rosterId)

  if (kindOf(1) === 'points') {
    const elsewhere = placedIn(bracket, 'consolation')
    return field((e) => !elsewhere.has(e.rosterId))
  }
  const placed = placedIn(bracket, 'main')
  if (kindOf(2) !== 'points') return field((e) => placed.has(e.rosterId))
  const lastSeed = Math.max(...entrants.filter((e) => placed.has(e.rosterId)).map((e) => e.seed))
  return field((e) => e.seed <= lastSeed)
}

function assertEditable(bracket: Bracket): void {
  if (bracket.source === 'sleeper') throw new Error('The Sleeper bracket cannot be edited.')
}

function mapRosterSlots(matches: BracketMatch[], map: (id: number) => number): BracketMatch[] {
  const slot = (s: Slot): Slot => ('rosterId' in s ? { rosterId: map(s.rosterId) } : s)
  return matches.map((m) => ({ ...m, a: slot(m.a), b: slot(m.b) }))
}

/** The teams on two seeds trade places. */
export function swapSeeds(bracket: Bracket, seedA: number, seedB: number): Bracket {
  assertEditable(bracket)
  const teamOn = (seed: number): number => {
    const entrant = bracket.entrants.find((e) => e.seed === seed)
    if (!entrant) throw new Error(`There is no seed ${seed} in this bracket.`)
    return entrant.rosterId
  }
  const a = teamOn(seedA)
  const b = teamOn(seedB)
  const swap = (id: number): number => (id === a ? b : id === b ? a : id)
  return {
    ...bracket,
    entrants: bracket.entrants.map((e) => ({ ...e, rosterId: swap(e.rosterId) })),
    matches: mapRosterSlots(bracket.matches, swap),
    revision: bracket.revision + 1
  }
}

/** `incoming` takes the seed of `outgoing`, whose manual results are dropped. */
export function replaceTeam(bracket: Bracket, outgoing: number, incoming: number): Bracket {
  assertEditable(bracket)
  if (!bracket.entrants.some((e) => e.rosterId === outgoing)) {
    throw new Error('The team to replace is not in this bracket.')
  }
  if (bracket.entrants.some((e) => e.rosterId === incoming)) {
    throw new Error('That team is already in this bracket: swap the two seeds instead.')
  }
  const replace = (id: number): number => (id === outgoing ? incoming : id)
  return {
    ...bracket,
    entrants: bracket.entrants.map((e) => ({ ...e, rosterId: replace(e.rosterId) })),
    matches: mapRosterSlots(bracket.matches, replace),
    overrides: bracket.overrides.filter((o) => o.winner !== outgoing),
    revision: bracket.revision + 1
  }
}

/** Rounds whose results decide who plays in `round`. */
function feedersOf(bracket: Bracket, round: BracketRound): BracketRound[] {
  const find = (section: BracketSection, index: number): BracketRound[] =>
    bracket.rounds.filter((r) => r.section === section && r.index === index)
  const out = find(round.section, round.index - 1)
  for (const m of bracket.matches) {
    if (m.section !== round.section || m.round !== round.index) continue
    for (const slot of [m.a, m.b]) {
      if ('qualifier' in slot) out.push(...find(slot.qualifier.section, slot.qualifier.round))
      const id = 'winnerOf' in slot ? slot.winnerOf : 'loserOf' in slot ? slot.loserOf : null
      const source = bracket.matches.find((x) => x.id === id)
      if (source) out.push(...find(source.section, source.round))
    }
  }
  const opensOnPoints =
    round.section === 'consolation' && round.index === 1 && round.kind === 'points'
  if (opensOnPoints && mainField(bracket).length === bracket.entrants.length) {
    out.push(...find('main', 1))
  }
  return out
}

/** Moves one round. Refused when a round would start before the rounds that feed it are over. */
export function setRoundWeeks(
  bracket: Bracket,
  section: BracketSection,
  index: number,
  weeks: number[]
): Bracket {
  assertEditable(bracket)
  if (!bracket.rounds.some((r) => r.section === section && r.index === index)) {
    throw new Error(`There is no round ${index} in this section.`)
  }
  const [first, second] = weeks
  if (
    weeks.length < 1 ||
    weeks.length > 2 ||
    !weeks.every((w) => Number.isInteger(w) && w >= 1) ||
    (second !== undefined && second !== first + 1)
  ) {
    throw new Error('A round lasts one week or two weeks in a row.')
  }
  if (weeks[weeks.length - 1] > LAST_WEEK) {
    throw new Error(`A round cannot run past week ${LAST_WEEK}.`)
  }
  const edited: Bracket = {
    ...bracket,
    rounds: bracket.rounds.map((r) =>
      r.section === section && r.index === index ? { ...r, weeks: [...weeks] } : r
    ),
    revision: bracket.revision + 1
  }
  for (const round of edited.rounds) {
    for (const feeder of feedersOf(edited, round)) {
      if (Math.max(...feeder.weeks) >= Math.min(...round.weeks)) {
        throw new Error(
          `Round ${round.index} cannot start in week ${round.weeks[0]}: round ${feeder.index} is not over before it.`
        )
      }
    }
  }
  return edited
}
