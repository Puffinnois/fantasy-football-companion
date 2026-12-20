import { describe, expect, it } from 'vitest'
import {
  DEFAULT_BRACKET_FORMAT,
  type Bracket,
  type BracketPayload,
  type ChallengeEntry,
  type PicksPayload,
  type SharePayload,
  type StandingsPayload
} from '@shared/playoffs'
import {
  MAX_CODE_LENGTH,
  MAX_PAYLOAD_BYTES,
  ShareCodeError,
  decodeShareCode,
  encodeShareCode,
  parseSharePayload
} from '@shared/playoffsCodes'

const bracket = (over: Partial<Bracket> = {}): Bracket => ({
  id: 'b1',
  leagueId: 'L1',
  season: 2026,
  name: 'Everyone in 🏈',
  source: 'custom',
  official: true,
  entrants: [1, 2, 3, 4, 5, 6].map((n) => ({ rosterId: n + 10, seed: n })),
  rounds: [
    { section: 'main', index: 1, weeks: [15], kind: 'points', advance: 4 },
    { section: 'main', index: 2, weeks: [16], kind: 'h2h' },
    { section: 'main', index: 3, weeks: [17, 18], kind: 'h2h' },
    { section: 'consolation', index: 1, weeks: [16], kind: 'h2h' }
  ],
  matches: [
    {
      id: 's1',
      section: 'main',
      round: 2,
      a: { qualifier: { section: 'main', round: 1, rank: 1 } },
      b: { qualifier: { section: 'main', round: 1, rank: 4 } }
    },
    { id: 's2', section: 'main', round: 2, a: { seed: 2 }, b: { rosterId: 13 } },
    {
      id: 'f',
      section: 'main',
      round: 3,
      a: { winnerOf: 's1' },
      b: { winnerOf: 's2' },
      place: 1
    },
    { id: 't', section: 'main', round: 3, a: { loserOf: 's1' }, b: { loserOf: 's2' }, place: 3 }
  ],
  format: { ...DEFAULT_BRACKET_FORMAT, scoring: { kind: 'preset', preset: 'half' } },
  overrides: [{ matchId: 's1', winner: 11, note: 'forfeit' }],
  decided: [{ matchId: 's2', winner: 12, loser: 13 }],
  seedsKnown: false,
  revision: 3,
  ...over
})

const bracketPayload = (over: Partial<BracketPayload> = {}): BracketPayload => ({
  v: 1,
  kind: 'bracket',
  leagueId: 'L1',
  season: 2026,
  bracket: bracket(),
  challenge: {
    bracketId: 'b1',
    mode: 'byRound',
    roundPoints: [1, 2, 4],
    upsetBonus: true,
    tiebreak: true,
    locks: [{ round: 1, at: '2026-12-18T01:15:00.000Z' }]
  },
  ...over
})

const entry = (over: Partial<ChallengeEntry> = {}): ChallengeEntry => ({
  id: 'e1',
  name: 'Ana',
  sleeperUserId: '123',
  picks: { s1: 11, f: 11 },
  roundPicks: { '1': [11, 12, 13, 14] },
  tiebreakGuess: 244.5,
  lockedRounds: { '1': '2026-12-17T20:00:00.000Z' },
  bracketRevision: 3,
  origin: 'local',
  house: false,
  lateAccepted: false,
  ...over
})

const picks = (over: Partial<PicksPayload> = {}): PicksPayload => ({
  v: 1,
  kind: 'picks',
  leagueId: 'L1',
  season: 2026,
  bracketId: 'b1',
  revision: 3,
  entry: entry(),
  createdAt: '2026-12-17T20:00:00.000Z',
  ...over
})

const standings = (): StandingsPayload => ({
  v: 1,
  kind: 'standings',
  leagueId: 'L1',
  season: 2026,
  bracketId: 'b1',
  revision: 3,
  entries: [entry(), entry({ id: 'h', house: true, sleeperUserId: null, tiebreakGuess: null })],
  createdAt: '2026-12-17T20:00:00.000Z'
})

/** A code around any JSON text, without the encoder's checks. */
async function rawCode(json: string, prefix = 'FCP1.'): Promise<string> {
  const stream = new Blob([json]).stream().pipeThrough(new CompressionStream('deflate'))
  const bytes = await new Response(stream).arrayBuffer()
  return prefix + Buffer.from(bytes).toString('base64url')
}

async function reason(work: Promise<unknown>): Promise<string> {
  try {
    await work
  } catch (e) {
    if (e instanceof ShareCodeError) return e.reason
    throw e
  }
  return 'accepted'
}
const parseReason = (value: unknown): Promise<string> =>
  reason((async () => parseSharePayload(value))())

describe('share codes: round trip (spec §7)', () => {
  it.each<[string, SharePayload]>([
    ['FCB1.', bracketPayload()],
    ['FCB1.', bracketPayload({ challenge: null })],
    ['FCP1.', picks()],
    ['FCS1.', standings()]
  ])('%s', async (prefix, payload) => {
    const code = await encodeShareCode(payload)
    expect(code.startsWith(prefix)).toBe(true)
    expect(code.slice(prefix.length)).toMatch(/^[A-Za-z0-9_-]+$/)
    expect(await decodeShareCode(code)).toEqual(payload)
  })

  it('carries a full challenge of 32 entries', async () => {
    const payload = standings()
    const ids = Array.from({ length: 31 }, (_, i) => `m${i}`)
    payload.entries = Array.from({ length: 32 }, (_, i) =>
      entry({ id: `e${i}`, picks: Object.fromEntries(ids.map((m, j) => [m, ((i * j) % 32) + 1])) })
    )
    expect(await decodeShareCode(await encodeShareCode(payload))).toEqual(payload)
  })

  it('ignores the spaces and line breaks a chat adds', async () => {
    const code = await encodeShareCode(picks())
    const wrapped = `\n ${code.match(/.{1,40}/g)!.join('\n')} \n`
    expect(await decodeShareCode(wrapped)).toEqual(picks())
  })

  it('drops unknown keys at every level', async () => {
    const dirty = { ...picks(), extra: 1, entry: { ...entry(), admin: true } }
    expect(await decodeShareCode(await rawCode(JSON.stringify(dirty)))).toEqual(picks())
  })

  it('refuses to encode a payload it could not read back', async () => {
    expect(await reason(encodeShareCode(picks({ createdAt: 'yesterday' })))).toBe('malformed')
  })
})

describe('share codes: refused input', () => {
  it('has a message the screen can show', async () => {
    await expect(decodeShareCode('hello')).rejects.toThrow('This is not a valid share code')
  })

  it.each(['', 'FCP1.', 'FCP1', 'FCX1.abc', 'fcp1.abc', 'FCP1.a+b/', 'FCP1.a', 'FCP1.aGVsbG8'])(
    'malformed: %j',
    async (code) => {
      expect(await reason(decodeShareCode(code))).toBe('malformed')
    }
  )

  it('refuses a code cut anywhere', async () => {
    const code = await encodeShareCode(picks())
    for (let n = 0; n < code.length; n++)
      expect(await reason(decodeShareCode(code.slice(0, n))), `${n} characters`).toBe('malformed')
  })

  it('refuses a code with any character changed', async () => {
    const code = await encodeShareCode(picks())
    for (let i = 5; i < code.length; i++) {
      const changed = code.slice(0, i) + (code[i] === 'A' ? 'B' : 'A') + code.slice(i + 1)
      expect(await reason(decodeShareCode(changed)), `character ${i}`).not.toBe('accepted')
    }
  })

  it('refuses text added after the code', async () => {
    const code = await encodeShareCode(picks())
    expect(await reason(decodeShareCode(`${code}AAAA`))).toBe('malformed')
  })

  it('refuses a prefix of another kind', async () => {
    const code = await encodeShareCode(picks())
    expect(await reason(decodeShareCode(code.replace('FCP1.', 'FCS1.')))).toBe('malformed')
  })

  it('names an unsupported version, in the prefix or in the payload', async () => {
    const code = await encodeShareCode(picks())
    expect(await reason(decodeShareCode(code.replace('FCP1.', 'FCP2.')))).toBe('unsupportedVersion')
    expect(await reason(decodeShareCode(code.replace('FCP1.', 'FCP12.')))).toBe(
      'unsupportedVersion'
    )
    const next = await rawCode(JSON.stringify({ ...picks(), v: 2 }))
    expect(await reason(decodeShareCode(next))).toBe('unsupportedVersion')
  })

  it('refuses bytes that are not JSON or not UTF-8', async () => {
    expect(await reason(decodeShareCode(await rawCode('{"v":1')))).toBe('malformed')
    expect(await reason(decodeShareCode(await rawCode('null')))).toBe('malformed')
  })

  it('caps the code, the decompressed size and every list', async () => {
    expect(await reason(decodeShareCode('FCP1.' + 'A'.repeat(MAX_CODE_LENGTH)))).toBe('tooLarge')

    const bomb = await rawCode(' '.repeat(MAX_PAYLOAD_BYTES * 20))
    expect(bomb.length).toBeLessThan(MAX_CODE_LENGTH)
    expect(await reason(decodeShareCode(bomb))).toBe('tooLarge')

    const many = Array.from({ length: 1000 }, (_, i) => i + 1)
    const manyPicks = Object.fromEntries(many.map((n) => [`m${n}`, n]))
    expect(await parseReason(picks({ entry: entry({ picks: manyPicks }) }))).toBe('tooLarge')
    expect(await parseReason(picks({ entry: entry({ roundPicks: { '1': many } }) }))).toBe(
      'tooLarge'
    )
    expect(await parseReason(picks({ entry: entry({ name: 'x'.repeat(5000) }) }))).toBe('tooLarge')
    const entries = many.map((n) => entry({ id: `e${n}` }))
    expect(await parseReason({ ...standings(), entries })).toBe('tooLarge')
  })
})

describe('share codes: every field is checked', () => {
  /** Replaces each leaf and container of a payload, one at a time, with a value of a wrong type. */
  function* corruptions(value: unknown, path = ''): Generator<[string, unknown]> {
    const wrong = typeof value === 'boolean' ? 'yes' : true
    yield [path, wrong]
    if (typeof value !== 'object' || value === null) return
    for (const key of Object.keys(value)) {
      const child = (value as Record<string, unknown>)[key]
      for (const [p, v] of corruptions(child, `${path}.${key}`)) {
        const copy = (Array.isArray(value) ? [...value] : { ...value }) as Record<string, unknown>
        copy[key] = v
        yield [p, copy]
      }
    }
  }

  it.each<[string, SharePayload]>([
    ['bracket', bracketPayload()],
    ['picks', picks()],
    ['standings', standings()]
  ])('a wrong type anywhere in a %s payload is malformed', async (_kind, payload) => {
    let count = 0
    for (const [path, value] of corruptions(payload)) {
      expect(await parseReason(value), path).toBe('malformed')
      count++
    }
    expect(count).toBeGreaterThan(20)
  })

  it.each<[string, Partial<Bracket>]>([
    ['a feed to no match', { matches: [{ ...bracket().matches[2] }] }],
    [
      'matches feeding each other',
      {
        matches: [
          { id: 'x', section: 'main', round: 2, a: { winnerOf: 'y' }, b: { seed: 1 } },
          { id: 'y', section: 'main', round: 2, a: { loserOf: 'x' }, b: { seed: 2 } }
        ]
      }
    ],
    ['a match id used twice', { matches: [bracket().matches[1], bracket().matches[1]] }],
    [
      'a seed used twice',
      {
        entrants: [
          { rosterId: 1, seed: 1 },
          { rosterId: 2, seed: 1 }
        ]
      }
    ],
    ['a round without weeks', { rounds: [{ section: 'main', index: 1, weeks: [], kind: 'h2h' }] }],
    ['another league inside', { leagueId: 'L2' }]
  ])('refuses a bracket with %s', async (_what, over) => {
    expect(await parseReason(bracketPayload({ bracket: bracket(over) }))).toBe('malformed')
  })

  it('refuses challenge settings for another bracket', async () => {
    const challenge = { ...bracketPayload().challenge!, bracketId: 'b2' }
    expect(await parseReason(bracketPayload({ challenge }))).toBe('malformed')
  })

  it('refuses numbers JSON can hold but the app cannot use', async () => {
    expect(await parseReason(picks({ entry: entry({ tiebreakGuess: 1e308 }) }))).toBe('malformed')
    expect(await parseReason(picks({ entry: entry({ picks: { s1: 1.5 } }) }))).toBe('malformed')
    expect(await parseReason(picks({ entry: entry({ roundPicks: { x: [1] } }) }))).toBe('malformed')
  })
})
