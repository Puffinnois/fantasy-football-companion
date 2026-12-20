import type {
  API_VERSION,
  API_VERSION_HEADER,
  CheckVerificationRequest,
  ClaimRequest,
  DiscoverResponse,
  EntryResponse,
  ErrorCode,
  GuestRequest,
  LockRequest,
  MeResponse,
  PublishRequest,
  PublishResponse,
  SaveEntryRequest,
  SettingsRequest,
  SettingsResponse,
  StartVerificationRequest,
  StartVerificationResponse,
  StateResponse,
  TokenResponse,
  UndoClaimRequest
} from '../../../server/src/api'
import type { OnlineError } from '@shared/playoffsApi'

/**
 * The HTTP client of the playoffs service (spec §8; server/README.md). The request and response
 * types are the service's own, imported as types only, so none of its code ends up in the app. The
 * two constants are typed by the service's: a change there fails to compile here.
 */
const VERSION: typeof API_VERSION = 1
const VERSION_HEADER: typeof API_VERSION_HEADER = 'x-ffc-api-version'

const TIMEOUT_MS = 15_000

/** Codes the client makes itself. */
type ClientCode = 'unreachable' | 'bad_response'

const MESSAGES: Record<ErrorCode | ClientCode, string> = {
  unreachable: 'The online service cannot be reached. What is shown may be out of date.',
  bad_response: 'The online service gave an answer the app cannot read.',
  invalid_request: 'The online service did not accept this.',
  payload_too_large: 'This is too large for the online service.',
  not_found: 'The online service does not know this request. Update the app.',
  method_not_allowed: 'The online service does not know this request. Update the app.',
  version_required: 'The online service did not accept this version of the app. Update the app.',
  version_unknown: 'The online service is older than this version of the app. Try again later.',
  update_required: 'This version of the app is too old for the online service. Update the app.',
  unauthorized: 'You are signed out of the online service. Sign in again.',
  rate_limited: 'Too many requests. Wait a minute and try again.',
  internal: 'The online service has a problem. Try again later.',
  sleeper_unavailable: 'The online service got no answer from Sleeper. Try again later.',
  league_not_found: 'Sleeper does not know this league.',
  season_over: 'This league’s season is over.',
  not_in_league: 'Your Sleeper account is not in this league.',
  verification_not_found: 'This code is not valid any more. Start again.',
  verification_expired: 'The code has expired. Start again.',
  too_many_attempts: 'Too many tries. Wait an hour, then start again.',
  code_not_in_team_name: 'The code is not in your Sleeper team name yet.',
  not_commissioner: 'Only the league’s commissioner, signed in through Sleeper, can do this.',
  join_code_invalid: 'No league has this join code.',
  join_code_disabled: 'This league asks members to sign in through Sleeper.',
  proof_required: 'This account has to sign in through Sleeper.',
  already_claimed:
    'Someone has claimed this member. Sign in through Sleeper, or ask the commissioner.',
  not_claimed: 'This member did not come in with the join code.',
  not_published: 'No bracket is published for this league.',
  no_challenge: 'The published bracket has no challenge.',
  stale_bracket: 'The bracket has changed. Look at the new one, then save again.',
  round_locked: 'The picks for that round are locked.',
  nothing_to_lock: 'There are no picks to lock for that round.',
  entries_exist: 'Another bracket is published and has picks, which would be deleted.',
  entry_not_found: 'Save your picks before locking them.',
  too_many_guests: 'This league has all the guest entries it can have.',
  conflict: 'Something changed at the same moment. Try again.'
}

export type Answer<T> = { ok: true; value: T } | { ok: false; error: OnlineError }

export function failure(
  code: ErrorCode | ClientCode,
  over: Partial<OnlineError> = {}
): OnlineError {
  return { code, message: MESSAGES[code], ...over }
}

/** The service's refusal as the screen shows it; null when the body is not one. */
function readError(body: unknown): OnlineError | null {
  const error = (body as { error?: unknown } | null)?.error
  if (typeof error !== 'object' || error === null) return null
  const { code, details } = error as { code?: unknown; details?: unknown }
  if (typeof code !== 'string') return null
  if (!Object.hasOwn(MESSAGES, code))
    // A code newer than this app: its meaning is unknown, but it is a refusal all the same.
    return { code, message: MESSAGES.invalid_request }
  const d = (typeof details === 'object' && details !== null ? details : {}) as {
    rounds?: unknown
    attemptsLeft?: unknown
    path?: unknown
  }
  const out = failure(code as ErrorCode)
  if (Array.isArray(d.rounds)) out.rounds = d.rounds.filter((r) => typeof r === 'number')
  if (typeof d.attemptsLeft === 'number') out.attemptsLeft = d.attemptsLeft
  if (code === 'invalid_request' && typeof d.path === 'string')
    out.message = `The online service did not accept this (${d.path}).`
  return out
}

export interface OnlineClient {
  health(): Promise<Answer<{ ok: true; apiVersion: number }>>
  verifyStart(body: StartVerificationRequest): Promise<Answer<StartVerificationResponse>>
  verifyCheck(body: CheckVerificationRequest): Promise<Answer<TokenResponse>>
  claim(body: ClaimRequest): Promise<Answer<TokenResponse>>
  me(token: string): Promise<Answer<MeResponse>>
  signOut(token: string): Promise<Answer<object>>
  published(
    by: { leagueId: string; season: number } | { joinCode: string }
  ): Promise<Answer<DiscoverResponse>>
  publish(token: string, body: PublishRequest): Promise<Answer<PublishResponse>>
  settings(token: string, body: SettingsRequest): Promise<Answer<SettingsResponse>>
  undoClaim(token: string, body: UndoClaimRequest): Promise<Answer<object>>
  deleteLeague(token: string, leagueId: string): Promise<Answer<object>>
  /** `since`: the last revision received; null asks for the whole state. */
  state(token: string, since: number | null): Promise<Answer<StateResponse>>
  saveEntry(token: string, body: SaveEntryRequest): Promise<Answer<EntryResponse>>
  lockEntry(token: string, body: LockRequest): Promise<Answer<EntryResponse>>
  addGuest(token: string, body: GuestRequest): Promise<Answer<EntryResponse>>
  saveGuest(
    token: string,
    id: string,
    body: SaveEntryRequest & Partial<GuestRequest>
  ): Promise<Answer<EntryResponse>>
  lockGuest(token: string, id: string, body: LockRequest): Promise<Answer<EntryResponse>>
  deleteGuest(token: string, id: string): Promise<Answer<object>>
}

export interface OnlineClientOptions {
  /** Without a trailing slash (`serviceAddress` in `onlineStore.ts`). */
  address: string
  fetch?: typeof fetch
  timeoutMs?: number
}

export function createOnlineClient(options: OnlineClientOptions): OnlineClient {
  const { address, timeoutMs = TIMEOUT_MS } = options

  async function call<T>(
    method: string,
    path: string,
    { token, body }: { token?: string; body?: object } = {}
  ): Promise<Answer<T>> {
    let response: Response
    let answer: unknown
    try {
      response = await (options.fetch ?? fetch)(address + path, {
        method,
        headers: {
          [VERSION_HEADER]: String(VERSION),
          ...(token && { authorization: `Bearer ${token}` }),
          ...(body && { 'content-type': 'application/json' })
        },
        ...(body && { body: JSON.stringify(body) }),
        // A token must not follow a redirect to another place.
        redirect: 'error',
        signal: AbortSignal.timeout(timeoutMs)
      })
      const text = await response.text()
      try {
        answer = JSON.parse(text)
      } catch {
        answer = null
      }
    } catch {
      return { ok: false, error: failure('unreachable') }
    }
    if (!response.ok) {
      // Something in front of the service (a proxy, the host) answers without its error body.
      const fallback = response.status >= 500 ? 'unreachable' : 'bad_response'
      return { ok: false, error: readError(answer) ?? failure(fallback) }
    }
    if (typeof answer !== 'object' || answer === null || Array.isArray(answer))
      return { ok: false, error: failure('bad_response') }
    return { ok: true, value: answer as T }
  }

  const guest = (id: string): string => `/guests/${encodeURIComponent(id)}`
  const query = (params: Record<string, string>): string => `?${new URLSearchParams(params)}`

  return {
    health: () => call('GET', '/health'),
    verifyStart: (body) => call('POST', '/verify/start', { body }),
    verifyCheck: (body) => call('POST', '/verify/check', { body }),
    claim: (body) => call('POST', '/claims', { body }),
    me: (token) => call('GET', '/me', { token }),
    signOut: (token) => call('DELETE', '/me/token', { token }),
    published: (by) =>
      call(
        'GET',
        `/published${query('joinCode' in by ? { joinCode: by.joinCode } : { leagueId: by.leagueId, season: String(by.season) })}`
      ),
    publish: (token, body) => call('PUT', '/published', { token, body }),
    settings: (token, body) => call('PATCH', '/settings', { token, body }),
    undoClaim: (token, body) => call('POST', '/claims/undo', { token, body }),
    deleteLeague: (token, leagueId) => call('DELETE', `/league${query({ leagueId })}`, { token }),
    state: (token, since) =>
      call('GET', `/state${since === null ? '' : query({ since: String(since) })}`, { token }),
    saveEntry: (token, body) => call('PUT', '/entry', { token, body }),
    lockEntry: (token, body) => call('POST', '/entry/lock', { token, body }),
    addGuest: (token, body) => call('POST', '/guests', { token, body }),
    saveGuest: (token, id, body) => call('PUT', guest(id), { token, body }),
    lockGuest: (token, id, body) => call('POST', `${guest(id)}/lock`, { token, body }),
    deleteGuest: (token, id) => call('DELETE', guest(id), { token })
  }
}
