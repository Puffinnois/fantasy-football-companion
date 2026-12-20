import { describe, expect, it, vi } from 'vitest'
import { createSleeperClient, SleeperHttpError } from '@main/sources/sleeper'
import * as po from '../../fixtures/playoffs'
import * as fx from '../../fixtures/sleeper'

function fakeFetch(responses: Array<{ status: number; body?: unknown }>): typeof fetch {
  const queue = [...responses]
  return vi.fn(async () => {
    const next = queue.shift()
    if (!next) throw new Error('no more fake responses')
    const body = next.body === undefined ? null : JSON.stringify(next.body)
    return new Response(body, {
      status: next.status,
      headers: { 'content-type': 'application/json' }
    })
  }) as unknown as typeof fetch
}

describe('createSleeperClient', () => {
  it('parses JSON and builds the URL from the base', async () => {
    const fetchImpl = fakeFetch([
      {
        status: 200,
        body: {
          season: '2026',
          week: 2,
          display_week: 1,
          season_type: 'regular',
          league_season: '2026'
        }
      }
    ])
    const client = createSleeperClient({ fetchImpl, baseUrl: 'https://example.test/v1' })
    const state = await client.getNflState()
    expect(state.week).toBe(2)
    expect(fetchImpl).toHaveBeenCalledWith('https://example.test/v1/state/nfl', expect.anything())
  })

  it('returns null on 404 and on a JSON null body', async () => {
    const client = createSleeperClient({
      fetchImpl: fakeFetch([{ status: 404 }, { status: 200, body: null }])
    })
    expect(await client.getUser('nobody')).toBeNull()
    expect(await client.getLeague('123')).toBeNull()
  })

  it('retries once on 429 then succeeds', async () => {
    const fetchImpl = fakeFetch([
      { status: 429, body: 'slow down' },
      { status: 200, body: [] }
    ])
    const client = createSleeperClient({ fetchImpl, retryDelayMs: 0 })
    expect(await client.getLeagueUsers('123')).toEqual([])
    expect(fetchImpl).toHaveBeenCalledTimes(2)
  })

  it('retries once on 501 then succeeds', async () => {
    const fetchImpl = fakeFetch([
      { status: 501, body: 'not implemented' },
      { status: 200, body: [] }
    ])
    const client = createSleeperClient({ fetchImpl, retryDelayMs: 0 })
    expect(await client.getLeagueUsers('123')).toEqual([])
    expect(fetchImpl).toHaveBeenCalledTimes(2)
  })

  it('throws SleeperHttpError after a second failure', async () => {
    const fetchImpl = fakeFetch([
      { status: 500, body: 'boom' },
      { status: 500, body: 'boom' }
    ])
    const client = createSleeperClient({ fetchImpl, retryDelayMs: 0 })
    await expect(client.getLeagueRosters('123')).rejects.toBeInstanceOf(SleeperHttpError)
    expect(fetchImpl).toHaveBeenCalledTimes(2)
  })

  it('does not retry 4xx client errors', async () => {
    const fetchImpl = fakeFetch([{ status: 400, body: 'bad' }])
    const client = createSleeperClient({ fetchImpl, retryDelayMs: 0 })
    await expect(client.getLeagueRosters('123')).rejects.toMatchObject({ status: 400 })
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })

  it('treats a missing required resource as an error', async () => {
    const client = createSleeperClient({ fetchImpl: fakeFetch([{ status: 404 }]) })
    await expect(client.getNflState()).rejects.toMatchObject({ status: 404 })
  })

  it('URL-encodes usernames', async () => {
    const fetchImpl = fakeFetch([{ status: 200, body: null }])
    const client = createSleeperClient({ fetchImpl, baseUrl: 'https://example.test/v1' })
    await client.getUser('a b')
    expect(fetchImpl).toHaveBeenCalledWith('https://example.test/v1/user/a%20b', expect.anything())
  })

  it('getProjections hits the un-versioned host with every scored position', async () => {
    const fetchImpl = fakeFetch([{ status: 200, body: fx.projections }])
    const items = await createSleeperClient({ fetchImpl }).getProjections('2026', 1)
    expect(items).toHaveLength(5)
    expect(fetchImpl).toHaveBeenCalledWith(
      'https://api.sleeper.app/projections/nfl/2026/1?season_type=regular&position[]=QB&position[]=RB&position[]=WR&position[]=TE&position[]=K&position[]=DEF',
      expect.anything()
    )
  })

  it('getProjections returns null when the endpoint is gone (404/410) and throws otherwise', async () => {
    const gone = createSleeperClient({ fetchImpl: fakeFetch([{ status: 404 }, { status: 410 }]) })
    expect(await gone.getProjections('2026', 1)).toBeNull()
    expect(await gone.getProjections('2026', 1)).toBeNull()
    const denied = createSleeperClient({ fetchImpl: fakeFetch([{ status: 403, body: 'nope' }]) })
    await expect(denied.getProjections('2026', 1)).rejects.toThrow(/403/)
  })

  it('getStats hits the projections host with the same positions, plus IDP when asked', async () => {
    const fetchImpl = fakeFetch([
      { status: 200, body: fx.statsWeek4 },
      { status: 200, body: [] }
    ])
    const client = createSleeperClient({ fetchImpl })
    expect(await client.getStats('2026', 4, false)).toHaveLength(fx.statsWeek4.length)
    await client.getStats('2026', 4, true)
    const base =
      'https://api.sleeper.app/stats/nfl/2026/4?season_type=regular&position[]=QB&position[]=RB&position[]=WR&position[]=TE&position[]=K&position[]=DEF'
    expect(fetchImpl).toHaveBeenNthCalledWith(1, base, expect.anything())
    expect(fetchImpl).toHaveBeenNthCalledWith(
      2,
      `${base}&position[]=DL&position[]=LB&position[]=DB`,
      expect.anything()
    )
  })

  it('getStats returns null when the endpoint is gone (404/410)', async () => {
    const gone = createSleeperClient({ fetchImpl: fakeFetch([{ status: 404 }, { status: 410 }]) })
    expect(await gone.getStats('2026', 4, false)).toBeNull()
    expect(await gone.getStats('2026', 4, false)).toBeNull()
  })

  it('getMatchups hits /league/{id}/matchups/{week} and maps an empty week to []', async () => {
    const fetchImpl = fakeFetch([
      { status: 200, body: fx.matchups(3) },
      { status: 200, body: [] }
    ])
    const client = createSleeperClient({ fetchImpl })
    const rows = await client.getMatchups('L1', 3)
    expect(rows).toHaveLength(2)
    expect(rows[0]).toMatchObject({
      roster_id: 1,
      matchup_id: 1,
      starters: ['4866', '6794', '0', 'LAR']
    })
    expect(fetchImpl).toHaveBeenCalledWith(
      'https://api.sleeper.app/v1/league/L1/matchups/3',
      expect.anything()
    )
    expect(await client.getMatchups('L1', 17)).toEqual([])
  })

  it('getTrendingAdds asks for the last 24 h of adds, top 100', async () => {
    const fetchImpl = fakeFetch([{ status: 200, body: [{ player_id: '4866', count: 1200 }] }])
    const rows = await createSleeperClient({ fetchImpl }).getTrendingAdds()
    expect(rows).toEqual([{ player_id: '4866', count: 1200 }])
    expect(fetchImpl).toHaveBeenCalledWith(
      'https://api.sleeper.app/v1/players/nfl/trending/add?lookback_hours=24&limit=100',
      expect.anything()
    )
  })

  it('reads both brackets and answers [] before they are published', async () => {
    const fetchImpl = fakeFetch([
      { status: 200, body: po.winnersBracket },
      { status: 200, body: po.losersBracket },
      { status: 200, body: null },
      { status: 404 }
    ])
    const client = createSleeperClient({ fetchImpl, baseUrl: 'https://example.test/v1' })
    expect(await client.getWinnersBracket('L1')).toEqual(po.winnersBracket)
    expect(await client.getLosersBracket('L1')).toEqual(po.losersBracket)
    expect(vi.mocked(fetchImpl).mock.calls.map((c) => c[0])).toEqual([
      'https://example.test/v1/league/L1/winners_bracket',
      'https://example.test/v1/league/L1/losers_bracket'
    ])
    expect(await client.getWinnersBracket('L1')).toEqual([])
    expect(await client.getLosersBracket('L1')).toEqual([])
  })

  it('getMatchups treats a 404 as an empty week and throws on other errors', async () => {
    expect(
      await createSleeperClient({ fetchImpl: fakeFetch([{ status: 404 }]) }).getMatchups('L1', 1)
    ).toEqual([])
    await expect(
      createSleeperClient({ fetchImpl: fakeFetch([{ status: 403, body: 'nope' }]) }).getMatchups(
        'L1',
        1
      )
    ).rejects.toThrow(/403/)
  })
})
