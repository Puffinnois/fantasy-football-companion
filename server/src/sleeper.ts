/** The little of Sleeper the service needs, behind an interface so tests use a fake. */

export interface SleeperLeague {
  leagueId: string
  season: number
}

export interface SleeperUser {
  userId: string
  displayName: string
  teamName: string | null
  isCommissioner: boolean
}

export interface SleeperApi {
  /** Null when Sleeper has no such league. */
  getLeague(leagueId: string): Promise<SleeperLeague | null>
  /** Empty when Sleeper has no such league. Always a fresh read, never a cached one. */
  getLeagueUsers(leagueId: string): Promise<SleeperUser[]>
}

/** Sleeper did not answer, or answered something unreadable. */
export class SleeperUnavailable extends Error {}

const NAME_MAX = 100
const TIMEOUT_MS = 8_000

export function createHttpSleeper(
  baseUrl: string,
  fetchImpl: typeof fetch = (input, init) => fetch(input, init)
): SleeperApi {
  async function getJson(path: string): Promise<unknown> {
    let response: Response
    try {
      response = await fetchImpl(`${baseUrl}${path}`, {
        headers: { accept: 'application/json' },
        signal: AbortSignal.timeout(TIMEOUT_MS)
      })
      if (response.status === 404) return null
      if (response.ok) return await response.json()
    } catch {
      throw new SleeperUnavailable('Sleeper did not answer')
    }
    throw new SleeperUnavailable(`Sleeper answered ${response.status}`)
  }

  return {
    async getLeague(leagueId) {
      const body = await getJson(`/league/${leagueId}`)
      if (body === null) return null
      const season = Number((body as { season?: unknown }).season)
      if (!Number.isInteger(season)) throw new SleeperUnavailable('Unreadable league')
      return { leagueId, season }
    },

    async getLeagueUsers(leagueId) {
      // Sleeper's edge caches this answer for five minutes (seen 2026-12-19), which would hide a team
      // name changed a moment ago. An unused query parameter is a new cache key.
      const body = await getJson(`/league/${leagueId}/users?fresh=${crypto.randomUUID()}`)
      if (body === null) return []
      if (!Array.isArray(body)) throw new SleeperUnavailable('Unreadable league users')
      return body.flatMap((raw): SleeperUser[] => {
        const user = raw as {
          user_id?: unknown
          display_name?: unknown
          is_owner?: unknown
          metadata?: { team_name?: unknown } | null
        } | null
        if (typeof user?.user_id !== 'string') return []
        const teamName = user.metadata?.team_name
        return [
          {
            userId: user.user_id,
            displayName:
              typeof user.display_name === 'string' && user.display_name
                ? user.display_name.slice(0, NAME_MAX)
                : user.user_id,
            teamName: typeof teamName === 'string' && teamName ? teamName.slice(0, NAME_MAX) : null,
            isCommissioner: user.is_owner === true
          }
        ]
      })
    }
  }
}
