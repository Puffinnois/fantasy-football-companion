import {
  SHARE_CODE_PREFIX,
  type Bracket,
  type BracketEntrant,
  type BracketFormat,
  type BracketMatch,
  type BracketPayload,
  type BracketRound,
  type BracketScoring,
  type ChallengeEntry,
  type ChallengeSettings,
  type PicksPayload,
  type SharePayload,
  type Slot,
  type StandingsPayload
} from './playoffs'

/**
 * Playoffs spec §7: share codes. A code is a prefix, then the payload's JSON deflated and
 * base64url-encoded. Web-platform APIs only, so main, the renderer and the service run this file.
 *
 * A code is untrusted text pasted from a chat: everything is checked by hand, sizes are capped
 * before memory is spent, and unknown keys are dropped. Whether a code belongs to this league,
 * season or bracket is the caller's question.
 */

/** Longest code accepted, in characters. */
export const MAX_CODE_LENGTH = 128 * 1024
/** Largest decompressed payload, in bytes. */
export const MAX_PAYLOAD_BYTES = 512 * 1024

const MAX_TEAMS = 32
const MAX_ROUNDS = 40
const MAX_MATCHES = 128
const MAX_ENTRIES = 200
const MAX_ID = 100
const MAX_NAME = 200
const MAX_NOTE = 1000
const MAX_ROSTER_ID = 10_000
const MAX_WEEK = 22
const MAX_POINTS = 100_000
const MAX_REVISION = 1_000_000_000

export type ShareCodeProblem = 'malformed' | 'unsupportedVersion' | 'tooLarge'

const MESSAGES: Record<ShareCodeProblem, string> = {
  malformed: 'This is not a valid share code. Copy the whole code and try again.',
  unsupportedVersion: 'This code was made by a different version of the app.',
  tooLarge: 'This code is too large.'
}

/** `message` can be shown as it is; `detail` names the field that failed, for logs and tests. */
export class ShareCodeError extends Error {
  constructor(
    readonly reason: ShareCodeProblem,
    readonly detail?: string
  ) {
    super(MESSAGES[reason])
    this.name = 'ShareCodeError'
  }
}

export async function encodeShareCode(payload: SharePayload): Promise<string> {
  // The same checks as decoding, so a code is never made that cannot be read back.
  const clean = parseSharePayload(payload)
  const json = new TextEncoder().encode(JSON.stringify(clean))
  if (json.length > MAX_PAYLOAD_BYTES) throw new ShareCodeError('tooLarge')
  // 'deflate' (zlib) rather than 'deflate-raw': its checksum catches a mistyped or altered code.
  const packed = await pump(json, new CompressionStream('deflate'), Infinity)
  const code = SHARE_CODE_PREFIX[clean.kind] + toBase64Url(packed)
  if (code.length > MAX_CODE_LENGTH) throw new ShareCodeError('tooLarge')
  return code
}

export async function decodeShareCode(code: string): Promise<SharePayload> {
  if (code.length > MAX_CODE_LENGTH) throw new ShareCodeError('tooLarge')
  const text = code.replace(/\s+/g, '') // chat apps wrap long lines
  const kind = kindOf(text)
  const packed = fromBase64Url(text.slice(SHARE_CODE_PREFIX[kind].length))
  const json = await pump(packed, new DecompressionStream('deflate'), MAX_PAYLOAD_BYTES)
  let value: unknown
  try {
    value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(json))
  } catch {
    throw new ShareCodeError('malformed', 'json')
  }
  const payload = parseSharePayload(value)
  if (payload.kind !== kind) throw new ShareCodeError('malformed', 'kind')
  return payload
}

function kindOf(text: string): SharePayload['kind'] {
  for (const kind of ['bracket', 'picks', 'standings'] as const) {
    const prefix = SHARE_CODE_PREFIX[kind]
    if (text.startsWith(prefix)) return kind
    // The same letters with another number: a version this app does not know.
    const version = /^\d+\./.exec(text.slice(prefix.length - 2))
    if (version && text.startsWith(prefix.slice(0, -2)))
      throw new ShareCodeError('unsupportedVersion')
  }
  throw new ShareCodeError('malformed', 'prefix')
}

/** Runs bytes through a (de)compression stream, stopping as soon as the output passes `limit`. */
async function pump(
  bytes: Uint8Array<ArrayBuffer>,
  transform: CompressionStream | DecompressionStream,
  limit: number
): Promise<Uint8Array<ArrayBuffer>> {
  const reader = new Blob([bytes]).stream().pipeThrough(transform).getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  for (;;) {
    let next: { done: boolean; value?: Uint8Array }
    try {
      next = await reader.read()
    } catch {
      throw new ShareCodeError('malformed', 'compression')
    }
    if (next.done || !next.value) break
    size += next.value.length
    if (size > limit) {
      await reader.cancel().catch(() => undefined)
      throw new ShareCodeError('tooLarge')
    }
    chunks.push(next.value)
  }
  const out = new Uint8Array(size)
  let at = 0
  for (const chunk of chunks) {
    out.set(chunk, at)
    at += chunk.length
  }
  return out
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = ''
  for (let i = 0; i < bytes.length; i += 0x8000)
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function fromBase64Url(text: string): Uint8Array<ArrayBuffer> {
  if (!/^[A-Za-z0-9_-]+$/.test(text)) throw new ShareCodeError('malformed', 'base64')
  let bytes: Uint8Array<ArrayBuffer>
  try {
    bytes = Uint8Array.from(atob(text.replace(/-/g, '+').replace(/_/g, '/')), (c) =>
      c.charCodeAt(0)
    )
  } catch {
    throw new ShareCodeError('malformed', 'base64')
  }
  // One text per payload: leftover bits in the last character are refused, not ignored.
  if (toBase64Url(bytes) !== text) throw new ShareCodeError('malformed', 'base64')
  return bytes
}

// --- validation: each reader returns a clean copy with only the known keys, or throws ---

type Fields = Record<string, unknown>
type Read<T> = (value: unknown, path: string) => T

function bad(path: string): never {
  throw new ShareCodeError('malformed', path)
}

function fields(value: unknown, path: string): Fields {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) bad(path)
  return value as Fields
}

function text(max: number): Read<string> {
  return (value, path) => {
    if (typeof value !== 'string') bad(path)
    if (value.length > max) throw new ShareCodeError('tooLarge', path)
    return value
  }
}

const name = text(MAX_NAME)

const id: Read<string> = (value, path) => {
  const s = text(MAX_ID)(value, path)
  return s === '' ? bad(path) : s
}

function num(min: number, max: number): Read<number> {
  return (value, path) =>
    typeof value === 'number' && value >= min && value <= max ? value : bad(path)
}

function int(min: number, max: number): Read<number> {
  return (value, path) => (Number.isInteger(value) ? num(min, max)(value, path) : bad(path))
}

const rosterId = int(1, MAX_ROSTER_ID)
const roundIndex = int(1, MAX_ROUNDS)
const revision = int(0, MAX_REVISION)
const season = int(2000, 2200)

const bool: Read<boolean> = (value, path) => (typeof value === 'boolean' ? value : bad(path))

function oneOf<T extends string>(...allowed: T[]): Read<T> {
  return (value, path) => (allowed.includes(value as T) ? (value as T) : bad(path))
}

const section = oneOf('main', 'consolation')

const instant: Read<string> = (value, path) => {
  const s = text(40)(value, path)
  const iso = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/
  return iso.test(s) && Number.isFinite(Date.parse(s)) ? s : bad(path)
}

function nullable<T>(read: Read<T>): Read<T | null> {
  return (value, path) => (value === null ? null : read(value, path))
}

function list<T>(read: Read<T>, max: number): Read<T[]> {
  return (value, path) => {
    if (!Array.isArray(value)) bad(path)
    if (value.length > max) throw new ShareCodeError('tooLarge', path)
    return value.map((v, i) => read(v, `${path}[${i}]`))
  }
}

function record<T>(key: Read<string>, read: Read<T>, max: number): Read<Record<string, T>> {
  return (value, path) => {
    const pairs = Object.entries(fields(value, path))
    if (pairs.length > max) throw new ShareCodeError('tooLarge', path)
    return Object.fromEntries(pairs.map(([k, v]) => [key(k, path), read(v, `${path}.${k}`)]))
  }
}

/** A main round index used as an object key: "1", "2", … */
const roundKey: Read<string> = (value, path) => {
  const s = text(2)(value, path)
  return /^[1-9]\d?$/.test(s) ? s : bad(path)
}

function unique<T>(items: T[], key: (item: T) => string | number, path: string): void {
  if (new Set(items.map(key)).size !== items.length) bad(path)
}

const slot: Read<Slot> = (value, path) => {
  const o = fields(value, path)
  if ('seed' in o) return { seed: int(1, MAX_TEAMS)(o.seed, `${path}.seed`) }
  if ('rosterId' in o) return { rosterId: rosterId(o.rosterId, `${path}.rosterId`) }
  if ('winnerOf' in o) return { winnerOf: id(o.winnerOf, `${path}.winnerOf`) }
  if ('loserOf' in o) return { loserOf: id(o.loserOf, `${path}.loserOf`) }
  const q = fields(o.qualifier, `${path}.qualifier`)
  return {
    qualifier: {
      section: section(q.section, `${path}.qualifier.section`),
      round: roundIndex(q.round, `${path}.qualifier.round`),
      rank: int(1, MAX_TEAMS)(q.rank, `${path}.qualifier.rank`)
    }
  }
}

const round: Read<BracketRound> = (value, path) => {
  const o = fields(value, path)
  const weeks = list(int(1, MAX_WEEK), 2)(o.weeks, `${path}.weeks`)
  if (weeks.length === 0) bad(`${path}.weeks`)
  return {
    section: section(o.section, `${path}.section`),
    index: roundIndex(o.index, `${path}.index`),
    weeks,
    kind: oneOf('h2h', 'points')(o.kind, `${path}.kind`),
    ...(o.advance !== undefined && { advance: int(1, MAX_TEAMS)(o.advance, `${path}.advance`) })
  }
}

const match: Read<BracketMatch> = (value, path) => {
  const o = fields(value, path)
  return {
    id: id(o.id, `${path}.id`),
    section: section(o.section, `${path}.section`),
    round: roundIndex(o.round, `${path}.round`),
    a: slot(o.a, `${path}.a`),
    b: slot(o.b, `${path}.b`),
    ...(o.place !== undefined && { place: int(1, MAX_TEAMS)(o.place, `${path}.place`) })
  }
}

const entrant: Read<BracketEntrant> = (value, path) => {
  const o = fields(value, path)
  return {
    rosterId: rosterId(o.rosterId, `${path}.rosterId`),
    seed: int(1, MAX_TEAMS)(o.seed, `${path}.seed`)
  }
}

const scoring: Read<BracketScoring> = (value, path) => {
  const o = fields(value, path)
  const kind = oneOf('league', 'preset', 'rules')(o.kind, `${path}.kind`)
  if (kind !== 'preset') return { kind }
  return { kind, preset: oneOf('ppr', 'half', 'standard')(o.preset, `${path}.preset`) }
}

const format: Read<BracketFormat> = (value, path) => {
  const o = fields(value, path)
  const seedRule = oneOf('record', 'pointsFor', 'allPlay', 'strength', 'manual')
  const lineup = oneOf('starters', 'optimal', 'startersElseOptimal')
  const tiebreaker = oneOf('bench', 'higherSeed', 'seasonPoints')
  return {
    seedRule: seedRule(o.seedRule, `${path}.seedRule`),
    reseed: bool(o.reseed, `${path}.reseed`),
    scoring: scoring(o.scoring, `${path}.scoring`),
    lineup: lineup(o.lineup, `${path}.lineup`),
    seedBonus: num(0, MAX_POINTS)(o.seedBonus, `${path}.seedBonus`),
    tiebreakers: list(tiebreaker, 10)(o.tiebreakers, `${path}.tiebreakers`)
  }
}

/** Every feed must name a match of the bracket, and no match may feed itself, however indirectly. */
function checkFeeds(matches: BracketMatch[], path: string): void {
  const byId = new Map(matches.map((m) => [m.id, m]))
  const state = new Map<string, 'open' | 'done'>()
  const visit = (m: BracketMatch): void => {
    if (state.get(m.id) === 'done') return
    if (state.get(m.id) === 'open') bad(path)
    state.set(m.id, 'open')
    for (const s of [m.a, m.b]) {
      const feed = 'winnerOf' in s ? s.winnerOf : 'loserOf' in s ? s.loserOf : null
      if (feed !== null) visit(byId.get(feed) ?? bad(path))
    }
    state.set(m.id, 'done')
  }
  matches.forEach(visit)
}

const bracket: Read<Bracket> = (value, path) => {
  const o = fields(value, path)
  const entrants = list(entrant, MAX_TEAMS)(o.entrants, `${path}.entrants`)
  unique(entrants, (e) => e.rosterId, `${path}.entrants`)
  unique(entrants, (e) => e.seed, `${path}.entrants`)
  const rounds = list(round, MAX_ROUNDS)(o.rounds, `${path}.rounds`)
  unique(rounds, (r) => `${r.section}${r.index}`, `${path}.rounds`)
  const matches = list(match, MAX_MATCHES)(o.matches, `${path}.matches`)
  unique(matches, (m) => m.id, `${path}.matches`)
  checkFeeds(matches, `${path}.matches`)
  const override: Read<Bracket['overrides'][number]> = (v, p) => {
    const x = fields(v, p)
    return {
      matchId: id(x.matchId, `${p}.matchId`),
      winner: rosterId(x.winner, `${p}.winner`),
      note: text(MAX_NOTE)(x.note, `${p}.note`)
    }
  }
  const decided: Read<NonNullable<Bracket['decided']>[number]> = (v, p) => {
    const x = fields(v, p)
    return {
      matchId: id(x.matchId, `${p}.matchId`),
      winner: rosterId(x.winner, `${p}.winner`),
      loser: rosterId(x.loser, `${p}.loser`)
    }
  }
  return {
    id: id(o.id, `${path}.id`),
    leagueId: id(o.leagueId, `${path}.leagueId`),
    season: season(o.season, `${path}.season`),
    name: name(o.name, `${path}.name`),
    source: oneOf('sleeper', 'custom')(o.source, `${path}.source`),
    official: bool(o.official, `${path}.official`),
    entrants,
    rounds,
    matches,
    format: format(o.format, `${path}.format`),
    overrides: list(override, MAX_MATCHES)(o.overrides, `${path}.overrides`),
    ...(o.decided !== undefined && {
      decided: list(decided, MAX_MATCHES)(o.decided, `${path}.decided`)
    }),
    ...(o.seedsKnown !== undefined && { seedsKnown: bool(o.seedsKnown, `${path}.seedsKnown`) }),
    revision: revision(o.revision, `${path}.revision`)
  }
}

const challenge: Read<ChallengeSettings> = (value, path) => {
  const o = fields(value, path)
  const lock: Read<ChallengeSettings['locks'][number]> = (v, p) => {
    const x = fields(v, p)
    return { round: roundIndex(x.round, `${p}.round`), at: instant(x.at, `${p}.at`) }
  }
  const locks = list(lock, MAX_ROUNDS)(o.locks, `${path}.locks`)
  unique(locks, (l) => l.round, `${path}.locks`)
  return {
    bracketId: id(o.bracketId, `${path}.bracketId`),
    mode: oneOf('full', 'byRound')(o.mode, `${path}.mode`),
    roundPoints: list(num(0, MAX_POINTS), MAX_ROUNDS)(o.roundPoints, `${path}.roundPoints`),
    upsetBonus: bool(o.upsetBonus, `${path}.upsetBonus`),
    tiebreak: bool(o.tiebreak, `${path}.tiebreak`),
    locks
  }
}

const entry: Read<ChallengeEntry> = (value, path) => {
  const o = fields(value, path)
  return {
    id: id(o.id, `${path}.id`),
    name: name(o.name, `${path}.name`),
    sleeperUserId: nullable(id)(o.sleeperUserId, `${path}.sleeperUserId`),
    picks: record(id, rosterId, MAX_MATCHES)(o.picks, `${path}.picks`),
    roundPicks: record(
      roundKey,
      list(rosterId, MAX_TEAMS),
      MAX_ROUNDS
    )(o.roundPicks, `${path}.roundPicks`),
    tiebreakGuess: nullable(num(0, MAX_POINTS))(o.tiebreakGuess, `${path}.tiebreakGuess`),
    lockedRounds: record(roundKey, instant, MAX_ROUNDS)(o.lockedRounds, `${path}.lockedRounds`),
    bracketRevision: revision(o.bracketRevision, `${path}.bracketRevision`),
    origin: oneOf('local', 'code', 'service')(o.origin, `${path}.origin`),
    house: bool(o.house, `${path}.house`),
    lateAccepted: bool(o.lateAccepted, `${path}.lateAccepted`)
  }
}

/**
 * Checks an untrusted value as a share payload and returns a clean copy with only the known keys.
 * The decoder's own check, exported for the service, which receives the same objects as JSON.
 */
export function parseSharePayload(value: unknown): SharePayload {
  const o = fields(value, 'payload')
  const kind = oneOf('bracket', 'picks', 'standings')(o.kind, 'kind')
  if (!Number.isInteger(o.v)) bad('v')
  if (o.v !== 1) throw new ShareCodeError('unsupportedVersion')
  const leagueId = id(o.leagueId, 'leagueId')
  const year = season(o.season, 'season')

  if (kind === 'bracket') {
    const b = bracket(o.bracket, 'bracket')
    const c = nullable(challenge)(o.challenge, 'challenge')
    if (b.leagueId !== leagueId || b.season !== year) bad('bracket')
    if (c && c.bracketId !== b.id) bad('challenge.bracketId')
    const out: BracketPayload = { v: 1, kind, leagueId, season: year, bracket: b, challenge: c }
    return out
  }

  const common = {
    v: 1,
    leagueId,
    season: year,
    bracketId: id(o.bracketId, 'bracketId'),
    revision: revision(o.revision, 'revision'),
    createdAt: instant(o.createdAt, 'createdAt')
  } as const
  if (kind === 'picks') {
    const out: PicksPayload = { ...common, kind, entry: entry(o.entry, 'entry') }
    return out
  }
  const entries = list(entry, MAX_ENTRIES)(o.entries, 'entries')
  unique(entries, (e) => e.id, 'entries')
  const out: StandingsPayload = { ...common, kind, entries }
  return out
}
