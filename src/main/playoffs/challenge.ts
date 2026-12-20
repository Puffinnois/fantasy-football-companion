import {
  DEFAULT_ROUND_POINTS,
  type Bracket,
  type BracketMatch,
  type BracketRound,
  type ChallengeEntry,
  type ChallengeSettings,
  type LeaderboardRow,
  type PicksPayload,
  type ResolvedBracket,
  type ResolvedMatch,
  type ResolvedSide,
  type Slot
} from '@shared/playoffs'

/**
 * Playoffs spec §6: the bracket challenge, as pure functions over a bracket, its resolved state and
 * the entries. Main section only. A pick says who advances, so placement games (third place and
 * below) are not part of the challenge.
 */

type Mode = ChallengeSettings['mode']

const round2 = (n: number): number => Math.round(n * 100) / 100

function mainRounds(bracket: Bracket): BracketRound[] {
  return bracket.rounds.filter((r) => r.section === 'main').sort((x, y) => x.index - y.index)
}

/** The matches a member picks, in round order. */
export function challengeMatches(bracket: Bracket): BracketMatch[] {
  return bracket.matches
    .filter((m) => m.section === 'main' && (m.place === undefined || m.place === 1))
    .sort((x, y) => x.round - y.round)
}

function finalMatch(bracket: Bracket): BracketMatch | undefined {
  const matches = challengeMatches(bracket)
  return matches.find((m) => m.place === 1) ?? matches.at(-1)
}

/** The main points rounds a member picks, in round order. */
export function challengePointsRounds(bracket: Bracket): BracketRound[] {
  return mainRounds(bracket).filter((r) => r.kind === 'points')
}

// --- settings ---

/** Re-seeding and points rounds hide the later pairings, so those brackets allow `byRound` only. */
export function allowedModes(bracket: Bracket): Mode[] {
  const unknownPairings = bracket.format.reseed || bracket.rounds.some((r) => r.kind === 'points')
  return unknownPairings ? ['byRound'] : ['full', 'byRound']
}

/** `base` cut or extended to `count` rounds; each added round is worth twice the one before. */
export function extendRoundPoints(base: number[], count: number): number[] {
  const out = base.slice(0, count)
  while (out.length < count) out.push(out.length > 0 ? out[out.length - 1] * 2 : 1)
  return out
}

function roundCount(bracket: Bracket): number {
  return Math.max(0, ...mainRounds(bracket).map((r) => r.index))
}

/** `locks`: the first NFL kickoff of each main round's first week, from the `games` table. */
export function defaultChallengeSettings(
  bracket: Bracket,
  locks: ChallengeSettings['locks']
): ChallengeSettings {
  return {
    bracketId: bracket.id,
    mode: allowedModes(bracket)[0],
    roundPoints: extendRoundPoints(DEFAULT_ROUND_POINTS, roundCount(bracket)),
    upsetBonus: false,
    tiebreak: true,
    locks
  }
}

// --- locks ---

/**
 * Whether picks for a main round are locked at `at` (ISO 8601); the lock time itself is locked.
 * `full` locks every round at round 1. A round without a lock time is open; a time that cannot be
 * read counts as locked.
 */
export function isRoundLocked(
  settings: Pick<ChallengeSettings, 'mode' | 'locks'>,
  round: number,
  at: string
): boolean {
  const lock = settings.locks.find((l) => l.round === (settings.mode === 'full' ? 1 : round))
  return lock !== undefined && !(Date.parse(at) < Date.parse(lock.at))
}

// --- who can play in a match ---

/** The teams of the main section: the entrants, less those placed straight into the consolation. */
function mainField(bracket: Bracket): number[] {
  const elsewhere = new Set<number>()
  for (const m of bracket.matches) {
    if (m.section !== 'consolation') continue
    for (const slot of [m.a, m.b]) {
      const team = directTeam(bracket, slot)
      if (team !== null) elsewhere.add(team)
    }
  }
  return bracket.entrants.map((e) => e.rosterId).filter((id) => !elsewhere.has(id))
}

/** The team a slot names outright, without any result; null for a fed slot. */
function directTeam(bracket: Bracket, slot: Slot): number | null {
  if ('rosterId' in slot) return slot.rosterId
  if ('seed' in slot) return bracket.entrants.find((e) => e.seed === slot.seed)?.rosterId ?? null
  return null
}

interface MatchTeams {
  a: number[]
  b: number[]
}

/**
 * The teams that can reach each side of every match, from the bracket's shape alone. With `picks`,
 * a picked match sends on its picked team (and its other teams as losers).
 */
function reachable(bracket: Bracket, picks: Record<string, number> = {}): Map<string, MatchTeams> {
  const byId = new Map(bracket.matches.map((m) => [m.id, m]))
  const firstRound = mainRounds(bracket)[0]?.index ?? 1
  const field = mainField(bracket)
  const done = new Map<string, MatchTeams>()

  const teamsOf = (match: BracketMatch): MatchTeams => {
    let teams = done.get(match.id)
    if (!teams) {
      teams = { a: sideOf(match, match.a), b: sideOf(match, match.b) }
      done.set(match.id, teams)
    }
    return teams
  }
  const sideOf = (match: BracketMatch, slot: Slot): number[] => {
    // Re-seeding pairs later rounds afresh, and a points round can let anyone through.
    if ((bracket.format.reseed && match.round > firstRound) || 'qualifier' in slot) return field
    if ('seed' in slot || 'rosterId' in slot) {
      const team = directTeam(bracket, slot)
      return team === null ? [] : [team]
    }
    const feed = byId.get('winnerOf' in slot ? slot.winnerOf : slot.loserOf)
    if (!feed) return []
    const { a, b } = teamsOf(feed)
    const teams = [...new Set([...a, ...b])]
    const picked = picks[feed.id]
    if (picked === undefined) return teams
    return 'winnerOf' in slot ? [picked] : teams.filter((t) => t !== picked)
  }

  for (const m of bracket.matches) teamsOf(m)
  return done
}

// --- validation ---

export type EntryProblemCode =
  | 'oldRevision'
  | 'unknownMatch'
  | 'unknownRound'
  | 'notInMatch'
  | 'notInRound'
  | 'inconsistent'
  | 'wrongCount'
  | 'notOpen'
  | 'locked'

export interface EntryProblem {
  code: EntryProblemCode
  matchId?: string
  round?: number
}

export interface EntryCheck {
  /** Check locks at this time (ISO 8601); without it locks are not checked. */
  at?: string
  /** The entry as stored: what it already held for a locked round may stay. */
  previous?: ChallengeEntry | null
  /** In `byRound` mode, narrows each match to its real teams and refuses rounds not paired yet. */
  resolved?: ResolvedBracket
}

const sameTeams = (x: number[], y: number[]): boolean => {
  const set = new Set(x)
  return set.size === new Set(y).size && y.every((id) => set.has(id))
}

/** What the entry changes in rounds locked at `at`. Leaving a pick out is not a change. */
function lockedChanges(
  bracket: Bracket,
  settings: ChallengeSettings,
  entry: ChallengeEntry,
  at: string,
  previous: ChallengeEntry | null | undefined
): EntryProblem[] {
  const out: EntryProblem[] = []
  for (const m of challengeMatches(bracket)) {
    const pick = entry.picks[m.id]
    if (pick === undefined || pick === previous?.picks[m.id]) continue
    if (isRoundLocked(settings, m.round, at))
      out.push({ code: 'locked', matchId: m.id, round: m.round })
  }
  for (const r of challengePointsRounds(bracket)) {
    const pick = entry.roundPicks[r.index]
    const before = previous?.roundPicks[r.index]
    if (pick === undefined || (before && sameTeams(pick, before))) continue
    if (isRoundLocked(settings, r.index, at)) out.push({ code: 'locked', round: r.index })
  }
  // The tiebreak guess is about the final, so it locks with the last round.
  const last = roundCount(bracket)
  const guess = entry.tiebreakGuess
  if (settings.tiebreak && guess !== null && guess !== (previous?.tiebreakGuess ?? null))
    if (isRoundLocked(settings, last, at)) out.push({ code: 'locked', round: last })
  return out
}

/** Everything wrong with an entry's picks; empty when it is valid. Missing picks are allowed. */
export function validateEntry(
  bracket: Bracket,
  settings: ChallengeSettings,
  entry: ChallengeEntry,
  check: EntryCheck = {}
): EntryProblem[] {
  // Picks name matches of the revision they were made on; against another they mean nothing.
  if (entry.bracketRevision !== bracket.revision) return [{ code: 'oldRevision' }]

  const problems: EntryProblem[] = []
  const matches = new Map(challengeMatches(bracket).map((m) => [m.id, m]))
  const possible = reachable(bracket)
  const predicted = settings.mode === 'full' ? reachable(bracket, entry.picks) : null
  const resolved = settings.mode === 'byRound' ? check.resolved : undefined

  for (const [matchId, team] of Object.entries(entry.picks)) {
    const match = matches.get(matchId)
    if (!match) {
      problems.push({ code: 'unknownMatch', matchId })
      continue
    }
    const where = { matchId, round: match.round }
    const now = resolved?.matches.find((m) => m.id === matchId)
    if (now && (now.a.rosterId === null || now.b.rosterId === null)) {
      problems.push({ code: 'notOpen', ...where })
      continue
    }
    const teams = now ? { a: [now.a.rosterId], b: [now.b.rosterId] } : possible.get(matchId)!
    const path = predicted?.get(matchId)
    if (!teams.a.includes(team) && !teams.b.includes(team))
      problems.push({ code: 'notInMatch', ...where })
    else if (path && !path.a.includes(team) && !path.b.includes(team))
      problems.push({ code: 'inconsistent', ...where })
  }

  const rounds = new Map(challengePointsRounds(bracket).map((r) => [String(r.index), r]))
  const field = mainField(bracket)
  for (const [key, picked] of Object.entries(entry.roundPicks)) {
    const round = rounds.get(key)
    if (!round) {
      problems.push({ code: 'unknownRound', round: Number(key) })
      continue
    }
    const rows = resolved?.pointsRounds.find(
      (r) => r.section === 'main' && r.round === round.index
    )?.rows
    if (rows && (rows.length === 0 || rows.some((r) => r.rosterId === null))) {
      problems.push({ code: 'notOpen', round: round.index })
      continue
    }
    const teams = rows ? rows.map((r) => r.rosterId) : field
    if (picked.some((id) => !teams.includes(id)))
      problems.push({ code: 'notInRound', round: round.index })
    if (picked.length !== round.advance || new Set(picked).size !== picked.length)
      problems.push({ code: 'wrongCount', round: round.index })
  }

  if (check.at !== undefined)
    problems.push(...lockedChanges(bracket, settings, entry, check.at, check.previous))
  return problems
}

// --- scoring ---

interface Scorer {
  bracket: Bracket
  settings: ChallengeSettings
  resolved: Map<string, ResolvedMatch>
  pointsRounds: Map<number, ResolvedBracket['pointsRounds'][number]>
  roundPoints: number[]
  /** Main teams still able to win something: not beaten, and not cut in a points round. */
  alive: number[]
  seedOf: Map<number, number>
}

function scorer(bracket: Bracket, resolved: ResolvedBracket, settings: ChallengeSettings): Scorer {
  const byId = new Map(resolved.matches.map((m) => [m.id, m]))
  const pointsRounds = new Map(
    resolved.pointsRounds.filter((r) => r.section === 'main').map((r) => [r.round, r])
  )
  const out = new Set<number | null>()
  for (const m of challengeMatches(bracket)) out.add(byId.get(m.id)?.loser ?? null)
  for (const r of pointsRounds.values())
    for (const row of r.rows) if (row.advanced === false) out.add(row.rosterId)
  return {
    bracket,
    settings,
    resolved: byId,
    pointsRounds,
    roundPoints: extendRoundPoints(settings.roundPoints, roundCount(bracket)),
    alive: mainField(bracket).filter((id) => !out.has(id)),
    // Without known seeds there is no upset to reward.
    seedOf: new Map(
      bracket.seedsKnown === false ? [] : bracket.entrants.map((e) => [e.rosterId, e.seed])
    )
  }
}

/** What a right pick of `winner` over `loser` is worth in `match`. */
function pickValue(s: Scorer, match: BracketMatch, winner: number, loser: number | null): number {
  const base = s.roundPoints[match.round - 1]
  const won = s.seedOf.get(winner)
  const lost = loser === null ? undefined : s.seedOf.get(loser)
  if (!s.settings.upsetBonus || won === undefined || lost === undefined) return base
  return base + Math.max(0, won - lost)
}

function pointsSoFar(s: Scorer, entry: ChallengeEntry): { points: number; correct: number } {
  let points = 0
  let correct = 0
  for (const m of challengeMatches(s.bracket)) {
    const r = s.resolved.get(m.id)
    if (!r || r.winner === null || r.winner !== entry.picks[m.id]) continue
    points += pickValue(s, m, r.winner, r.loser)
    correct++
  }
  for (const [round, r] of s.pointsRounds) {
    const picked = new Set(entry.roundPicks[round])
    const right = r.rows.filter((x) => x.advanced && x.rosterId !== null && picked.has(x.rosterId))
    points += right.length
    correct += right.length
  }
  return { points, correct }
}

/**
 * The most the entry can finish with, over every way the undecided matches can still go.
 *
 * Each match gets "best total of this part of the bracket if team X wins here", built from its two
 * feeding matches. That keeps the answer exact with the upset bonus, where the opponent matters:
 * an upset over a team the entry picked against earlier would cost that earlier pick.
 */
function mostPossible(s: Scorer, entry: ChallengeEntry): number {
  const matches = challengeMatches(s.bracket)
  const byId = new Map(matches.map((m) => [m.id, m]))
  // Only `full` picks span rounds; round by round, each match stands alone.
  const linked = s.settings.mode === 'full'
  const fed = new Set<string>()
  const done = new Map<string, Map<number, number>>()

  const sideBest = (slot: Slot, side: ResolvedSide | undefined): Map<number, number> => {
    const feed = linked && 'winnerOf' in slot ? byId.get(slot.winnerOf) : undefined
    const before = feed ? bestByWinner(feed) : null
    const known = side?.rosterId ?? directTeam(s.bracket, slot)
    if (known === null) return before ?? new Map(s.alive.map((id) => [id, 0]))
    if (!before) return new Map([[known, 0]])
    // An override can place a team its feeding match did not send; that match's points still count.
    return new Map([[known, before.get(known) ?? Math.max(0, ...before.values())]])
  }

  const bestByWinner = (match: BracketMatch): Map<number, number> => {
    const cached = done.get(match.id)
    if (cached) return cached
    const r = s.resolved.get(match.id)
    const a = sideBest(match.a, r?.a)
    const b = sideBest(match.b, r?.b)
    const pick = entry.picks[match.id]
    const best = new Map<number, number>()
    for (const [x, xBest] of a) {
      for (const [y, yBest] of b) {
        if (x === y) continue
        for (const [winner, loser] of [
          [x, y],
          [y, x]
        ]) {
          if (r && r.winner !== null && r.winner !== winner) continue
          const total = xBest + yBest + (winner === pick ? pickValue(s, match, winner, loser) : 0)
          best.set(winner, Math.max(best.get(winner) ?? 0, total))
        }
      }
    }
    done.set(match.id, best)
    return best
  }

  if (linked)
    for (const m of matches)
      for (const slot of [m.a, m.b]) if ('winnerOf' in slot) fed.add(slot.winnerOf)
  let total = 0
  for (const m of matches) if (!fed.has(m.id)) total += Math.max(0, ...bestByWinner(m).values())

  for (const round of challengePointsRounds(s.bracket)) {
    const rows = s.pointsRounds.get(round.index)?.rows ?? []
    const known = rows.length > 0 && rows.every((r) => r.rosterId !== null)
    for (const id of new Set(entry.roundPicks[round.index])) {
      const row = rows.find((r) => r.rosterId === id)
      if (row ? (row.advanced ?? s.alive.includes(id)) : !known && s.alive.includes(id)) total++
    }
  }
  return total
}

/** The combined score of the final once it is over; null before. */
function finalTotal(s: Scorer): number | null {
  const final = finalMatch(s.bracket)
  const r = final && s.resolved.get(final.id)
  if (!r || r.state !== 'final' || r.a.score === null || r.b.score === null) return null
  return r.a.score + r.b.score
}

/**
 * Best first: points, then (with the tiebreak on and the final over) the closest guess. Rows equal
 * on both share a rank and the next rank is skipped; the house entry sits among them without one.
 * Entries are scored as given: leave out those made on another revision of the bracket.
 */
export function leaderboard(
  bracket: Bracket,
  resolved: ResolvedBracket,
  settings: ChallengeSettings,
  entries: ChallengeEntry[]
): LeaderboardRow[] {
  const s = scorer(bracket, resolved, settings)
  const total = settings.tiebreak ? finalTotal(s) : null
  const rows = entries.map((e): LeaderboardRow => {
    const { points, correct } = pointsSoFar(s, e)
    return {
      entryId: e.id,
      name: e.name,
      points: round2(points),
      correct,
      possible: round2(mostPossible(s, e)),
      tiebreakGuess: e.tiebreakGuess,
      tiebreakDiff:
        total === null || e.tiebreakGuess === null
          ? null
          : round2(Math.abs(total - e.tiebreakGuess)),
      rank: null,
      house: e.house
    }
  })
  const miss = (r: LeaderboardRow): number => r.tiebreakDiff ?? Number.MAX_VALUE
  rows.sort((x, y) => y.points - x.points || miss(x) - miss(y) || x.name.localeCompare(y.name))

  const ranked = rows.filter((r) => !r.house)
  ranked.forEach((row, i) => {
    const above = ranked[i - 1]
    const tied = above && above.points === row.points && miss(above) === miss(row)
    row.rank = tied ? above.rank : i + 1
  })
  return rows
}

// --- house entry ---

export interface HouseOptions {
  /** A team's projected score for a main round, for rounds whose teams are not known yet. */
  projection?: (rosterId: number, round: number) => number | null
  /** With `previous`: rounds locked at this time keep the picks they had. */
  at?: string
  previous?: ChallengeEntry | null
}

/**
 * The app's benchmark entry: the higher projected score in each match, the higher seed when a
 * projection is unknown or equal. Projections disappear once a round is over, so store the entry
 * and pass it back as `previous`; otherwise past picks would be made again without them.
 */
export function houseEntry(
  bracket: Bracket,
  resolved: ResolvedBracket,
  settings: ChallengeSettings,
  options: HouseOptions = {}
): ChallengeEntry {
  const { projection, at, previous } = options
  const seeds = new Map(bracket.entrants.map((e) => [e.rosterId, e.seed]))
  const seed = (id: number): number => seeds.get(id) ?? Infinity
  const higherSeed = (x: number, y: number): number => (seed(x) <= seed(y) ? x : y)
  const keep = (round: number): boolean =>
    !!previous && at !== undefined && isRoundLocked(settings, round, at)

  const picks: Record<string, number> = {}
  let finalGuess: number | null = null
  for (const m of challengeMatches(bracket)) {
    if (keep(m.round)) {
      if (previous!.picks[m.id] !== undefined) picks[m.id] = previous!.picks[m.id]
      continue
    }
    const r = resolved.matches.find((x) => x.id === m.id)
    let teams = [r?.a.rosterId ?? null, r?.b.rosterId ?? null]
    if (settings.mode === 'full') {
      // Follows its own earlier picks, whatever has happened since.
      const path = reachable(bracket, picks).get(m.id)!
      teams = [path.a, path.b].map((side) => (side.length === 1 ? side[0] : null))
    }
    const [a, b] = teams
    if (a === null || b === null) continue
    const projected = (id: number): number | null => {
      const side = [r?.a, r?.b].find((x) => x?.rosterId === id)
      return side?.projected ?? projection?.(id, m.round) ?? null
    }
    const pa = projected(a)
    const pb = projected(b)
    if (pa === null || pb === null || pa === pb) picks[m.id] = higherSeed(a, b)
    else picks[m.id] = pa > pb ? a : b
    if (m.id === finalMatch(bracket)?.id && pa !== null && pb !== null) finalGuess = round2(pa + pb)
  }

  const roundPicks: Record<string, number[]> = {}
  for (const round of challengePointsRounds(bracket)) {
    const key = String(round.index)
    if (keep(round.index)) {
      if (previous!.roundPicks[key]) roundPicks[key] = previous!.roundPicks[key]
      continue
    }
    const rows =
      resolved.pointsRounds.find((r) => r.section === 'main' && r.round === round.index)?.rows ?? []
    if (rows.length === 0 || rows.some((r) => r.rosterId === null)) continue
    const teams = rows.map((r) => ({
      id: r.rosterId!,
      projected: r.projected ?? projection?.(r.rosterId!, round.index) ?? null
    }))
    const known = teams.every((t) => t.projected !== null)
    teams.sort((x, y) => (known ? y.projected! - x.projected! : 0) || seed(x.id) - seed(y.id))
    roundPicks[key] = teams.slice(0, round.advance ?? 0).map((t) => t.id)
  }

  const guess = keep(roundCount(bracket)) ? previous!.tiebreakGuess : finalGuess
  return {
    id: `house:${bracket.id}`,
    name: 'House',
    sleeperUserId: null,
    picks,
    roundPicks,
    tiebreakGuess: settings.tiebreak ? guess : null,
    lockedRounds: {},
    bracketRevision: bracket.revision,
    origin: 'local',
    house: true,
    lateAccepted: false
  }
}

// --- pick codes ---

export type PickCodeRefusal =
  | 'otherLeague'
  | 'otherSeason'
  | 'otherBracket'
  | 'olderRevision'
  | 'newerRevision'
  | 'invalid'
  /** The only refusal the commissioner can override. */
  | 'locked'

export type PickCodeResult =
  | { ok: true; entry: ChallengeEntry }
  | { ok: false; reason: PickCodeRefusal; problems: EntryProblem[] }

export interface PickCodeContext {
  bracket: Bracket
  settings: ChallengeSettings
  /** When the code is imported, by the importing side's clock (ISO 8601); decides what is locked. */
  importedAt: string
  resolved?: ResolvedBracket
  /** This member's entry as stored, when there is one. */
  existing?: ChallengeEntry | null
  commissionerOverride?: boolean
}

/**
 * Turns an imported pick code into the entry to store (spec §6). A round is late when the code
 * brings picks for it that the stored entry does not already have and it is locked at `importedAt`;
 * the code's own `createdAt` is the sender's word and decides nothing. A late round refuses the
 * code, or marks the entry `lateAccepted` under the override. Stored picks for locked rounds are
 * kept when the code leaves them out.
 */
export function acceptPickCode(payload: PicksPayload, context: PickCodeContext): PickCodeResult {
  const {
    bracket,
    settings,
    importedAt,
    resolved,
    existing,
    commissionerOverride = false
  } = context
  const refuse = (reason: PickCodeRefusal, problems: EntryProblem[] = []): PickCodeResult => ({
    ok: false,
    reason,
    problems
  })
  if (payload.leagueId !== bracket.leagueId) return refuse('otherLeague')
  if (payload.season !== bracket.season) return refuse('otherSeason')
  if (payload.bracketId !== bracket.id) return refuse('otherBracket')
  if (payload.revision < bracket.revision) return refuse('olderRevision')
  if (payload.revision > bracket.revision) return refuse('newerRevision')

  // Stored picks made on another revision name other matches: nothing of them carries over.
  const stored = existing?.bracketRevision === bracket.revision ? existing : null
  const sent = payload.entry
  const late = lockedChanges(bracket, settings, sent, importedAt, stored)
  const wrong = validateEntry(bracket, settings, sent, { resolved })
  if (wrong.length > 0) return refuse('invalid', wrong)
  if (late.length > 0 && !commissionerOverride) return refuse('locked', late)

  const entry: ChallengeEntry = {
    ...sent,
    id: existing?.id ?? sent.id,
    ...(stored ? keepLocked(bracket, settings, sent, stored, importedAt, late) : {}),
    lockedRounds: { ...sent.lockedRounds, ...stored?.lockedRounds },
    // What a code says about itself is not trusted.
    origin: 'code',
    house: false,
    lateAccepted: late.length > 0 || (stored?.lateAccepted ?? false)
  }
  const merged = validateEntry(bracket, settings, entry, { resolved })
  return merged.length > 0 ? refuse('invalid', merged) : { ok: true, entry }
}

/** The sent picks, with the stored ones back in every locked round the code left out. */
function keepLocked(
  bracket: Bracket,
  settings: ChallengeSettings,
  sent: ChallengeEntry,
  stored: ChallengeEntry,
  at: string,
  late: EntryProblem[]
): Pick<ChallengeEntry, 'picks' | 'roundPicks' | 'tiebreakGuess'> {
  const { picks, roundPicks, tiebreakGuess } = sent
  const kept = {
    picks: { ...picks },
    roundPicks: { ...roundPicks },
    tiebreakGuess: tiebreakGuess ?? null
  }
  // A full bracket accepted late replaces the stored one whole: its picks only fit each other.
  if (settings.mode === 'full' && late.some((p) => p.matchId !== undefined)) return kept
  for (const m of challengeMatches(bracket))
    if (isRoundLocked(settings, m.round, at) && stored.picks[m.id] !== undefined)
      kept.picks[m.id] ??= stored.picks[m.id]
  for (const r of challengePointsRounds(bracket))
    if (isRoundLocked(settings, r.index, at) && stored.roundPicks[r.index])
      kept.roundPicks[r.index] ??= stored.roundPicks[r.index]
  if (isRoundLocked(settings, roundCount(bracket), at)) kept.tiebreakGuess ??= stored.tiebreakGuess
  return kept
}
