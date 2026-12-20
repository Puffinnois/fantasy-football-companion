import { getBracket, getSleeperBracket } from '@main/db/repos/brackets'
import type { Bracket, ResolveContext, ResolvedBracket, TeamWeekScore } from '@shared/playoffs'
import { loadPlayoffsData, resolveContext, type PlayoffsData, type PlayoffsDeps } from './appData'
import { bracketScores } from './appScores'
import { projectedSleeperBracket } from './appViews'
import { resolveBracket } from './resolve'

export interface Found {
  bracket: Bracket
  /** Built from current standings and not stored (spec §9.2). */
  projected: boolean
}

export interface Computed {
  scores: TeamWeekScore[]
  ctx: ResolveContext
  resolved: ResolvedBracket
}

/** The active league's data and brackets, shared by every part of the app layer. */
export interface PlayoffsContext {
  deps: PlayoffsDeps
  now: () => string
  /** Null without an imported league. */
  dataOrNull: () => PlayoffsData | null
  data: () => PlayoffsData
  /** Sleeper's bracket as stored, else the projected one, else null. */
  sleeper: () => Found | null
  find: (bracketId: string) => Found
  /** A stored custom bracket; `action` ends the refusal of a Sleeper one. */
  findCustom: (bracketId: string, action: string) => Bracket
  compute: (bracket: Bracket) => Computed
  invalidate: () => void
}

export function createContext(deps: PlayoffsDeps): PlayoffsContext {
  let cached: PlayoffsData | null = null

  const dataOrNull = (): PlayoffsData | null => {
    const id = deps.leagueId()
    if (!id) return null
    if (cached?.leagueId !== id) cached = loadPlayoffsData(deps, id)
    return cached
  }
  const data = (): PlayoffsData => {
    const loaded = dataOrNull()
    if (!loaded) throw new Error('No league imported')
    return loaded
  }
  const sleeper = (): Found | null => {
    const d = data()
    const stored = getSleeperBracket(deps.db, d.leagueId, d.season)
    if (stored) return { bracket: stored, projected: false }
    const bracket = projectedSleeperBracket(d)
    return bracket && { bracket, projected: true }
  }
  const find = (bracketId: string): Found => {
    const d = data()
    const stored = getBracket(deps.db, bracketId)
    if (stored?.leagueId === d.leagueId && stored.season === d.season)
      return { bracket: stored, projected: false }
    const fromSleeper = sleeper()
    if (fromSleeper?.bracket.id === bracketId) return fromSleeper
    throw new Error('This bracket does not exist any more.')
  }

  return {
    deps,
    now: () => (deps.now?.() ?? new Date()).toISOString(),
    dataOrNull,
    data,
    sleeper,
    find,
    findCustom: (bracketId, action) => {
      const { bracket } = find(bracketId)
      if (bracket.source !== 'custom') throw new Error(`The Sleeper bracket cannot be ${action}.`)
      return bracket
    },
    compute: (bracket) => {
      const d = data()
      const scores = bracketScores(deps.db, d, bracket)
      const ctx = resolveContext(d, bracket)
      return { scores, ctx, resolved: resolveBracket(bracket, scores, ctx) }
    },
    invalidate: () => {
      cached = null
    }
  }
}
