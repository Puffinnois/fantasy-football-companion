import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { app, dialog, ipcMain, safeStorage, type BrowserWindow } from 'electron'
import { safeStorageKeys } from '@main/analyst/keys'
import { withTransaction, type Db } from '@main/db/connection'
import { runEngine, runEngineStream } from '@main/engine/runEngine'
import { listExpertRanks } from '@main/db/repos/expertRanks'
import { getLeague, leagueRosterPositions } from '@main/db/repos/leagues'
import { listMatchups } from '@main/db/repos/matchups'
import { leagueOwnership, playerLink } from '@main/db/repos/ownership'
import { playersOptions, playersWeek } from '@main/db/repos/playersWeek'
import { latestPointsWeek, NO_POINTS_CONTEXT } from '@main/db/repos/points'
import { getRules, saveRules } from '@main/db/repos/rules'
import { getSetting, SETTING_ACTIVE_LEAGUE } from '@main/db/repos/settings'
import { getNflState } from '@main/db/repos/state'
import { deleteStatsView, listStatsViews, saveStatsView } from '@main/db/repos/statsViews'
import {
  getLastError,
  getLastFinishedLike,
  getLastSync,
  getLastSyncLike
} from '@main/db/repos/syncLog'
import { listRoster, listStarterIndexes, listTeams } from '@main/db/repos/teams'
import { listWatched, toggleWatch } from '@main/db/repos/watchlist'
import { buildLineups, lineupWeek, teamStrengths, type LineupBuild } from '@main/lineup/build'
import type { NewsCache } from '@main/news/newsCache'
import { createPlayoffsApp, type PlayoffsApp } from '@main/playoffs/app'
import { saveWindowImage } from '@main/playoffs/appImage'
import { createPlayoffsOnline, type PlayoffsOnline } from '@main/playoffs/online'
import { DEFAULT_PLAYOFFS_SERVICE } from '@main/playoffs/onlineStore'
import { evaluateTrade } from '@main/trade/evaluate'
import { tradePool } from '@main/trade/pool'
import { suggestRuns, type SuggestRuns } from '@main/trade/suggestRun'
import { normalizeRules } from '@main/scoring/normalize'
import type { StatsClient } from '@main/stats/client'
import { recomputePoints } from '@main/scoring/recompute'
import type { FantasyCalcClient } from '@main/sources/fantasycalc'
import type { FantasyProsClient } from '@main/sources/fantasypros'
import type { NflverseClient } from '@main/sources/nflverse'
import type { SleeperClient } from '@main/sources/sleeper'
import { thenInBackground } from '@main/sync/background'
import { mapLeagueSummary } from '@main/sync/mappers'
import { STATS_SOURCE_PREFIX } from '@main/sync/nflverseSync'
import { importAll, refreshAll, type AppSyncDeps } from '@main/sync/refresh'
import { reimportRules, SOURCE_LEAGUE } from '@main/sync/sleeperSync'
import { buildValueSeason, detailFor, type ValueBuild } from '@main/value/build'
import type { RefreshOptions } from '@main/sync/step'
import type { UpdateController } from '@main/updater'
import { IPC, type FindLeaguesResult } from '@shared/ipc'
import type {
  Bracket,
  ChallengeEntry,
  ChallengeSettings,
  SeedRule,
  SharePayload
} from '@shared/playoffs'
import type { NewBracketInput, PlayoffsApi, PlayoffsOnlineApi } from '@shared/playoffsApi'
import type { Rules } from '@shared/rules'
import type {
  GameForecast,
  GamesQuery,
  LeaderboardBoard,
  MetricInfo,
  OutlookQuery,
  PlayerBio,
  PlayerBioQuery,
  PlayerLink,
  PlayerOutlook,
  StatsOwnership,
  StatsQuery,
  StatsResult,
  StatsStatus,
  StatsView
} from '@shared/stats/types'
import { SYNC_SOURCE_GROUPS } from '@shared/syncSources'
import type {
  League,
  LineupWeek,
  PlayerDetail,
  PlayerNews,
  PlayersOptions,
  PlayersValue,
  PlayersWeek,
  PointsContext,
  RosterPlayer,
  StreamRow,
  SuggestSnapshot,
  SyncResult,
  SyncStatus,
  Team,
  TeamStrength,
  TradeEvaluation,
  TradeOpenSpots,
  TradePool,
  TradeProposal,
  TradeSuggestQuery,
  UpdateState,
  WaiverAdds,
  WeekQuery
} from '@shared/types'

export interface AppContext {
  db: Db
  /** The database file, so the trade and waiver searches can open their own connection in a worker thread. */
  dbPath: string
  sleeper: SleeperClient
  nflverse: NflverseClient
  fantasypros: FantasyProsClient
  fantasycalc: FantasyCalcClient
  /**
   * The stats worker and its `stats.duckdb` (stats-analysis spec §2); null when it could not start,
   * and the app then runs without it (the stats section reports it unavailable).
   */
  stats: StatsClient | null
  news: NewsCache
  getWindow: () => BrowserWindow | null
  update: UpdateController
}

/**
 * Cache of assembled player weeks: building one costs ~100–170 ms of SQL + JSON parsing, and the
 * Players screen filters, sorts and switches modes locally, so a week is built once per data change.
 */
const WEEK_CACHE_MAX = 8
const weekCache = new Map<string, PlayersWeek>()

export function invalidateWeekCache(): void {
  weekCache.clear()
}

function cachedWeek(ctx: AppContext, leagueId: string, query: WeekQuery): PlayersWeek {
  const key = `${leagueId}|${query.season}|${query.week}`
  const hit = weekCache.get(key)
  if (hit) return hit
  const built = playersWeek(ctx.db, leagueId, query.season, query.week)
  if (weekCache.size >= WEEK_CACHE_MAX) {
    const oldest = weekCache.keys().next().value
    if (oldest !== undefined) weekCache.delete(oldest)
  }
  weekCache.set(key, built)
  return built
}

/**
 * Cache of season value builds (one per league + season). Cleared with the week cache on sync and
 * rules changes, but not on watchlist toggles: `watched` is decorated at serve time instead.
 */
const VALUE_CACHE_MAX = 2
const valueCache = new Map<string, ValueBuild>()
/** Lineups derive from the value build and the same DB rows; same key, same invalidation. */
const lineupCache = new Map<string, LineupBuild>()

/** Multi-team spec §4.2: the one suggestion run main owns; set when the handlers register. */
let activeRuns: SuggestRuns | null = null

/** Playoffs spec §9: the app layer behind the Playoffs screen; set when the handlers register. */
let activePlayoffs: PlayoffsApp | null = null
/** Spec §8: the same for its online service. */
let activeOnline: PlayoffsOnline | null = null

export function invalidateCaches(): void {
  invalidateWeekCache()
  valueCache.clear()
  lineupCache.clear()
  activePlayoffs?.invalidate()
  activeOnline?.invalidate()
  // Spec §4.2: league data changed under the active or last search — its cards stay, marked stale.
  activeRuns?.stale()
}

function cachedValue(ctx: AppContext, leagueId: string, season: number): ValueBuild {
  const key = `${leagueId}|${season}`
  const hit = valueCache.get(key)
  if (hit) return hit
  const built = buildValueSeason(ctx.db, leagueId, season)
  if (valueCache.size >= VALUE_CACHE_MAX) {
    const oldest = valueCache.keys().next().value
    if (oldest !== undefined) valueCache.delete(oldest)
  }
  valueCache.set(key, built)
  return built
}

function cachedLineup(ctx: AppContext, leagueId: string, season: number): LineupBuild {
  const key = `${leagueId}|${season}`
  const hit = lineupCache.get(key)
  if (hit) return hit
  const rules = getRules(ctx.db, leagueId)
  const built = buildLineups({
    value: cachedValue(ctx, leagueId, season),
    teams: listTeams(ctx.db, leagueId),
    rosterSlots: rules?.rosterSlots ?? [],
    rosterPositions: leagueRosterPositions(ctx.db, leagueId),
    matchups: listMatchups(ctx.db, leagueId, season),
    starterIndexes: listStarterIndexes(ctx.db, leagueId),
    tradeDeadlineWeek: rules?.settings.tradeDeadlineWeek ?? null
  })
  if (lineupCache.size >= VALUE_CACHE_MAX) {
    const oldest = lineupCache.keys().next().value
    if (oldest !== undefined) lineupCache.delete(oldest)
  }
  lineupCache.set(key, built)
  return built
}

export function syncDeps(ctx: AppContext): AppSyncDeps {
  return {
    db: ctx.db,
    sleeper: ctx.sleeper,
    nflverse: ctx.nflverse,
    fantasypros: ctx.fantasypros,
    fantasycalc: ctx.fantasycalc,
    onStep: (entry) => {
      if (entry.status === 'ok') invalidateCaches()
      ctx.getWindow()?.webContents.send(IPC.syncProgress, entry)
    }
  }
}

let inFlight: Promise<SyncResult> | null = null

/**
 * Stats-analysis spec §4.4: the stats refresh, one at a time (the client single-flights it). Its
 * steps log to `stats.duckdb`'s own `sync_log`, so they neither invalidate caches nor reach the
 * status bar.
 */
export async function startStats(ctx: AppContext, options: RefreshOptions = {}): Promise<unknown> {
  if (!ctx.stats) return null
  await pushLeagueScoring(ctx)
  return ctx.stats.refresh(options)
}

/**
 * Stats-analysis spec §2, §5.2: the worker scores fantasy points under the league's rules too, so
 * it gets them on every refresh and whenever they change (it ignores rules it already has).
 */
export function pushLeagueScoring(ctx: AppContext): Promise<unknown> {
  if (!ctx.stats) return Promise.resolve(null)
  const id = getSetting(ctx.db, SETTING_ACTIVE_LEAGUE)
  const rules = id ? getRules(ctx.db, id) : null
  return ctx.stats
    .setLeague(
      rules ? { scoring: rules.scoring, positionOverrides: rules.positionOverrides } : null
    )
    .then((rescored) => {
      // Spec §5.3: screens showing league scoring query again.
      if (rescored) ctx.getWindow()?.webContents.send(IPC.statsChanged)
    })
    .catch((err: unknown) => console.error('could not send the league rules to stats', err))
}

/** Spec §5.3: what the status line shows when the stats worker could not start. */
const STATS_OFF: StatsStatus = { available: false, through: null, updatedAt: null, busy: false }

function statsClient(ctx: AppContext): StatsClient {
  if (!ctx.stats) throw new Error('The stats database could not be opened on this computer')
  return ctx.stats
}

function logStatsError(err: unknown): void {
  console.error('stats refresh failed', err)
}

/**
 * One refresh at a time: the on-launch refresh and the Refresh button share the same promise. The
 * stats refresh starts once it settles; the caller does not wait for it.
 */
export function startRefresh(ctx: AppContext, options: RefreshOptions = {}): Promise<SyncResult> {
  if (!inFlight) {
    inFlight = thenInBackground(
      refreshAll(syncDeps(ctx), options).finally(() => {
        inFlight = null
      }),
      () => startStats(ctx, options),
      logStatsError
    )
  }
  return inFlight
}

function pointsContext(ctx: AppContext, leagueId: string): PointsContext {
  const league = getLeague(ctx.db, leagueId)
  if (!league) return NO_POINTS_CONTEXT
  const season = Number(league.season)
  return { season, lastWeek: latestPointsWeek(ctx.db, leagueId, season) }
}

export function registerIpcHandlers(ctx: AppContext): void {
  const activeLeagueId = (): string | null => getSetting(ctx.db, SETTING_ACTIVE_LEAGUE)

  ipcMain.handle(
    IPC.setupFindLeagues,
    async (_event, username: string): Promise<FindLeaguesResult> => {
      const user = await ctx.sleeper.getUser(username.trim())
      if (!user) throw new Error(`No Sleeper user named "${username.trim()}"`)
      const state = await ctx.sleeper.getNflState()
      const leagues = await ctx.sleeper.getUserLeagues(
        user.user_id,
        state.league_season || state.season
      )
      return { userId: user.user_id, leagues: leagues.map(mapLeagueSummary) }
    }
  )

  ipcMain.handle(
    IPC.setupImportLeague,
    (_event, leagueId: string, userId: string | null): Promise<SyncResult> =>
      thenInBackground(
        importAll(syncDeps(ctx), leagueId, userId),
        () => startStats(ctx, {}),
        logStatsError
      )
  )

  ipcMain.handle(IPC.leagueGet, (): League | null => {
    const id = activeLeagueId()
    return id ? getLeague(ctx.db, id) : null
  })

  ipcMain.handle(IPC.leagueTeams, (): Team[] => {
    const id = activeLeagueId()
    return id ? listTeams(ctx.db, id) : []
  })

  ipcMain.handle(IPC.leagueRoster, (_event, rosterId: number): RosterPlayer[] => {
    const id = activeLeagueId()
    return id ? listRoster(ctx.db, id, rosterId, pointsContext(ctx, id)) : []
  })

  ipcMain.handle(IPC.leaguePointsContext, (): PointsContext => {
    const id = activeLeagueId()
    return id ? pointsContext(ctx, id) : NO_POINTS_CONTEXT
  })

  ipcMain.handle(IPC.rulesGet, (): Rules | null => {
    const id = activeLeagueId()
    return id ? getRules(ctx.db, id) : null
  })

  ipcMain.handle(IPC.rulesUpdate, (_event, input: Rules): Rules => {
    const id = activeLeagueId()
    if (!id) throw new Error('No league imported')
    const rules = normalizeRules(input, new Date().toISOString())
    withTransaction(ctx.db, () => {
      saveRules(ctx.db, id, rules)
      recomputePoints(ctx.db, id, rules.updatedAt) // spec §7: rules change → rebuild player_week_points
    })
    invalidateCaches()
    void pushLeagueScoring(ctx)
    return rules
  })

  ipcMain.handle(IPC.rulesReimport, async (): Promise<Rules> => {
    const id = activeLeagueId()
    if (!id) throw new Error('No league imported')
    const rules = await reimportRules(syncDeps(ctx), id)
    withTransaction(ctx.db, () => recomputePoints(ctx.db, id, rules.updatedAt))
    invalidateCaches()
    void pushLeagueScoring(ctx)
    return rules
  })

  ipcMain.handle(IPC.statsQuery, (_event, query: StatsQuery): Promise<StatsResult> =>
    statsClient(ctx).query(query)
  )
  ipcMain.handle(IPC.statsCatalogue, (): Promise<MetricInfo[]> => statsClient(ctx).catalogue())
  ipcMain.handle(IPC.statsGames, (_event, query: GamesQuery): Promise<GameForecast[]> =>
    statsClient(ctx).games(query)
  )
  ipcMain.handle(IPC.statsOutlook, (_event, query: OutlookQuery): Promise<PlayerOutlook> =>
    statsClient(ctx).outlook(query)
  )
  ipcMain.handle(IPC.statsPlayer, (_event, query: PlayerBioQuery): Promise<PlayerBio> =>
    statsClient(ctx).player(query)
  )
  ipcMain.handle(
    IPC.statsLink,
    (_event, id: { sleeper: string } | { gsis: string }): PlayerLink | null =>
      playerLink(ctx.db, id)
  )
  ipcMain.handle(IPC.statsStatus, (): Promise<StatsStatus> =>
    ctx.stats ? ctx.stats.status() : Promise.resolve(STATS_OFF)
  )
  ipcMain.handle(IPC.statsOwnership, (): StatsOwnership | null => {
    const id = activeLeagueId()
    return id ? leagueOwnership(ctx.db, id) : null
  })
  ipcMain.handle(IPC.statsViews, (): StatsView[] => listStatsViews(ctx.db))
  ipcMain.handle(IPC.statsSaveView, (_event, name: string, board: LeaderboardBoard): StatsView =>
    saveStatsView(ctx.db, name, board, new Date().toISOString())
  )
  ipcMain.handle(IPC.statsDeleteView, (_event, id: number): void => deleteStatsView(ctx.db, id))
  ipcMain.handle(
    IPC.statsExportCsv,
    async (_event, fileName: string, csv: string): Promise<string | null> => {
      const window = ctx.getWindow()
      const options = {
        defaultPath: join(app.getPath('downloads'), fileName),
        filters: [{ name: 'CSV', extensions: ['csv'] }]
      }
      const picked = window
        ? await dialog.showSaveDialog(window, options)
        : await dialog.showSaveDialog(options)
      if (picked.canceled || !picked.filePath) return null
      // A byte-order mark so Excel reads the names' accents as UTF-8.
      await writeFile(picked.filePath, `\uFEFF${csv}`, 'utf8')
      return picked.filePath
    }
  )

  ipcMain.handle(IPC.playersOptions, (): PlayersOptions => {
    const id = activeLeagueId()
    if (!id) throw new Error('No league imported')
    return playersOptions(ctx.db, id)
  })

  ipcMain.handle(IPC.playersWeek, (_event, query: WeekQuery): PlayersWeek => {
    const id = activeLeagueId()
    return id ? cachedWeek(ctx, id, query) : { rows: [] }
  })

  ipcMain.handle(IPC.playersValue, (_event, season: number): PlayersValue => {
    const id = activeLeagueId()
    if (!id) throw new Error('No league imported')
    const build = cachedValue(ctx, id, season)
    const watched = new Set(listWatched(ctx.db))
    return {
      context: build.context,
      rows: build.rows.map((r) => ({ ...r, watched: watched.has(r.playerId) }))
    }
  })

  ipcMain.handle(IPC.playersDetail, (_event, season: number, playerId: string): PlayerDetail => {
    const id = activeLeagueId()
    if (!id) throw new Error('No league imported')
    const detail = detailFor(cachedValue(ctx, id, season), playerId)
    if (!detail) throw new Error(`Unknown player ${playerId}`)
    const watched = listWatched(ctx.db).includes(playerId)
    return { ...detail, row: { ...detail.row, watched } }
  })

  ipcMain.handle(IPC.playersNews, (_event, playerId: string, force: boolean): Promise<PlayerNews> =>
    ctx.news.get(playerId, force)
  )

  ipcMain.handle(IPC.lineupWeek, (_event, query: WeekQuery): LineupWeek => {
    const id = activeLeagueId()
    if (!id) throw new Error('No league imported')
    const experts = new Map(
      listExpertRanks(ctx.db, query.season, query.week).map((r) => [r.playerId, r])
    )
    return lineupWeek(cachedLineup(ctx, id, query.season), query.week, experts)
  })

  ipcMain.handle(IPC.lineupStrength, (_event, season: number): TeamStrength[] => {
    const id = activeLeagueId()
    if (!id) throw new Error('No league imported')
    return teamStrengths(cachedLineup(ctx, id, season))
  })

  ipcMain.handle(IPC.tradePool, (_event, season: number): TradePool => {
    const id = activeLeagueId()
    if (!id) throw new Error('No league imported')
    return tradePool(cachedLineup(ctx, id, season))
  })

  ipcMain.handle(
    IPC.tradeEvaluate,
    (_event, season: number, proposal: TradeProposal): TradeEvaluation => {
      const id = activeLeagueId()
      if (!id) throw new Error('No league imported')
      return evaluateTrade(cachedLineup(ctx, id, season), proposal)
    }
  )

  const runs = suggestRuns({
    start: (query, onUpdate) => {
      const id = activeLeagueId()
      if (!id) throw new Error('No league imported')
      return runEngineStream(ctx.dbPath, id, { kind: 'tradeSuggest', query }, onUpdate)
    },
    send: (event) => {
      const win = ctx.getWindow()
      if (win && !win.isDestroyed()) win.webContents.send(IPC.tradeSuggestEvent, event)
    },
    refreshing: () => inFlight !== null
  })
  activeRuns = runs

  ipcMain.handle(IPC.tradeSuggestStart, (_event, query: TradeSuggestQuery): number => {
    if (!activeLeagueId()) throw new Error('No league imported')
    return runs.start(query)
  })
  ipcMain.handle(IPC.tradeSuggestStop, (): void => runs.stop())
  ipcMain.handle(IPC.tradeSuggestSnapshot, (): SuggestSnapshot | null => runs.snapshot())

  ipcMain.handle(
    IPC.tradeOpenSpot,
    (_event, season: number, proposal: TradeProposal): Promise<TradeOpenSpots> => {
      const id = activeLeagueId()
      if (!id) throw new Error('No league imported')
      // Slice 6c spec §7: an info line under the verdict, computed off the main thread after it.
      return runEngine(ctx.dbPath, id, { kind: 'openSpot', season, proposal })
    }
  )

  ipcMain.handle(IPC.waiverAdds, (_event, season: number): Promise<WaiverAdds> => {
    const id = activeLeagueId()
    if (!id) throw new Error('No league imported')
    // Slice 6c spec §6: the search runs in the engine worker, rebuilt from the DB.
    return runEngine(ctx.dbPath, id, { kind: 'waiverAdds', season })
  })

  ipcMain.handle(IPC.waiverStream, (_event, season: number, week: number): Promise<StreamRow[]> => {
    const id = activeLeagueId()
    if (!id) throw new Error('No league imported')
    // Slice 6c spec §6: changing the week re-runs only this, in the engine worker.
    return runEngine(ctx.dbPath, id, { kind: 'waiverStream', season, week })
  })

  ipcMain.handle(IPC.watchlistToggle, (_event, playerId: string): boolean => {
    const watched = toggleWatch(ctx.db, playerId, new Date().toISOString())
    invalidateWeekCache()
    return watched
  })

  registerPlayoffs(ctx, activeLeagueId)
  registerPlayoffsOnline(ctx, activeLeagueId)

  ipcMain.handle(IPC.syncRefresh, (_event, force: boolean): Promise<SyncResult> =>
    startRefresh(ctx, { force })
  )

  ipcMain.handle(IPC.syncStatus, (): SyncStatus => ({
    nflState: getNflState(ctx.db),
    lastSleeperSync: getLastSync(ctx.db, SOURCE_LEAGUE, 'ok'),
    lastNflverseSync: getLastSyncLike(ctx.db, STATS_SOURCE_PREFIX, 'ok'),
    lastError: getLastError(ctx.db),
    activeLeagueId: activeLeagueId(),
    sources: Object.fromEntries(
      SYNC_SOURCE_GROUPS.map((g) => [g.key, getLastFinishedLike(ctx.db, g.prefixes)])
    )
  }))

  ipcMain.handle(IPC.updateState, (): UpdateState => ctx.update.state())
  ipcMain.handle(IPC.updateInstall, (): void => ctx.update.install())
  ipcMain.handle(IPC.appVersion, (): string => app.getVersion())
}

/** Playoffs spec §9: one handler per method of `PlayoffsApi`. */
function registerPlayoffs(ctx: AppContext, leagueId: () => string | null): void {
  const playoffs = createPlayoffsApp({
    db: ctx.db,
    leagueId,
    lineup: (id, season) => cachedLineup(ctx, id, season)
  })
  activePlayoffs = playoffs

  ipcMain.handle(IPC.playoffsOverview, () => playoffs.overview())
  ipcMain.handle(IPC.playoffsBracket, (_event, id: string) => playoffs.bracket(id))
  ipcMain.handle(IPC.playoffsMatchDetail, (_event, id: string, matchId: string) =>
    playoffs.matchDetail(id, matchId)
  )
  ipcMain.handle(IPC.playoffsSeeds, (_event, rule: SeedRule) => playoffs.seeds(rule))
  ipcMain.handle(IPC.playoffsPreview, (_event, input: NewBracketInput) => playoffs.preview(input))
  ipcMain.handle(IPC.playoffsCreate, (_event, input: NewBracketInput) => playoffs.create(input))
  ipcMain.handle(IPC.playoffsCopy, (_event, id: string, name: string) => playoffs.copy(id, name))
  ipcMain.handle(IPC.playoffsSave, (_event, bracket: Bracket) => playoffs.save(bracket))
  ipcMain.handle(IPC.playoffsRemove, (_event, id: string) => playoffs.remove(id))
  ipcMain.handle(IPC.playoffsSetOfficial, (_event, id: string | null) => playoffs.setOfficial(id))
  ipcMain.handle(
    IPC.playoffsSetOverride,
    (_event, id: string, matchId: string, winner: number | null, note: string) =>
      playoffs.setOverride(id, matchId, winner, note)
  )
  ipcMain.handle(IPC.playoffsOdds, (_event, id: string) => playoffs.odds(id))
  ipcMain.handle(IPC.playoffsChallenge, (_event, id: string) => playoffs.challenge(id))
  ipcMain.handle(IPC.playoffsChallengeSave, (_event, settings: ChallengeSettings) =>
    playoffs.challengeSave(settings)
  )
  ipcMain.handle(IPC.playoffsChallengeRemove, (_event, id: string) => playoffs.challengeRemove(id))
  ipcMain.handle(IPC.playoffsEntrySave, (_event, id: string, entry: ChallengeEntry) =>
    playoffs.entrySave(id, entry)
  )
  ipcMain.handle(IPC.playoffsEntryRemove, (_event, id: string, entryId: string) =>
    playoffs.entryRemove(id, entryId)
  )
  ipcMain.handle(
    IPC.playoffsExportCode,
    (_event, kind: SharePayload['kind'], id: string, entryId?: string) =>
      playoffs.exportCode(kind, id, entryId)
  )
  ipcMain.handle(IPC.playoffsImportCode, (_event, code: string, acceptLate?: boolean) =>
    playoffs.importCode(code, acceptLate)
  )
  ipcMain.handle(
    IPC.playoffsSaveImage,
    (event, rect: Parameters<PlayoffsApi['saveImage']>[0]): Promise<string | null> =>
      saveWindowImage(event.sender, rect)
  )
}

/** Playoffs spec §8: one handler per method of `PlayoffsApi.online`. */
function registerPlayoffsOnline(ctx: AppContext, leagueId: () => string | null): void {
  const online = createPlayoffsOnline({
    db: ctx.db,
    leagueId,
    lineup: (id, season) => cachedLineup(ctx, id, season),
    keys: safeStorageKeys(safeStorage),
    defaultAddress: DEFAULT_PLAYOFFS_SERVICE
  })
  activeOnline = online

  ipcMain.handle(IPC.playoffsOnlineState, (_event, id: string | null) => online.state(id))
  ipcMain.handle(IPC.playoffsOnlineSignInStart, () => online.signInStart())
  ipcMain.handle(IPC.playoffsOnlineSignInCheck, () => online.signInCheck())
  ipcMain.handle(IPC.playoffsOnlineJoinClaim, (_event, code: string) => online.joinClaim(code))
  ipcMain.handle(IPC.playoffsOnlineSignOut, () => online.signOut())
  ipcMain.handle(IPC.playoffsOnlinePublish, (_event, replaceEntries?: boolean) =>
    online.publish(replaceEntries)
  )
  ipcMain.handle(
    IPC.playoffsOnlineSettings,
    (_event, change: Parameters<PlayoffsOnlineApi['settings']>[0]) => online.settings(change)
  )
  ipcMain.handle(IPC.playoffsOnlineClaimUndo, (_event, userId: string, keepEntry?: boolean) =>
    online.claimUndo(userId, keepEntry)
  )
  ipcMain.handle(IPC.playoffsOnlineLeagueDelete, () => online.leagueDelete())
  ipcMain.handle(IPC.playoffsOnlineDiscover, (_event, code?: string) => online.discover(code))
  ipcMain.handle(IPC.playoffsOnlineImportPublished, (_event, code?: string) =>
    online.importPublished(code)
  )
  ipcMain.handle(IPC.playoffsOnlineEntrySave, (_event, id: string, entry: ChallengeEntry) =>
    online.entrySave(id, entry)
  )
  ipcMain.handle(IPC.playoffsOnlineEntryLock, (_event, id: string, round: number) =>
    online.entryLock(id, round)
  )
  ipcMain.handle(IPC.playoffsOnlineSync, () => online.sync())
}
