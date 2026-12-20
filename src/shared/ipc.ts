import type {
  League,
  LeagueSummary,
  LineupWeek,
  PlayersOptions,
  PlayerDetail,
  PlayerNews,
  PlayersValue,
  PlayersWeek,
  WeekQuery,
  PointsContext,
  RosterPlayer,
  StreamRow,
  SuggestEvent,
  SuggestSnapshot,
  SyncLogEntry,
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
  WaiverAdds
} from './types'
import type { PlayoffsApi } from './playoffsApi'
import type { Rules } from './rules'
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
} from './stats/types'
import type { DevNote, NewNote, NoteError, NoteStatus } from './devNotes'
import type {
  AskEvent,
  AskMessage,
  AskOptions,
  AskThread,
  LocalServer,
  McpCopy,
  McpStatus,
  ModelInfo,
  ProviderInput,
  ProviderSettings
} from './ask'

export interface FindLeaguesResult {
  userId: string
  leagues: LeagueSummary[]
}

export interface Api {
  setup: {
    findLeagues(username: string): Promise<FindLeaguesResult>
    importLeague(leagueId: string, userId: string | null): Promise<SyncResult>
  }
  league: {
    get(): Promise<League | null>
    teams(): Promise<Team[]>
    roster(rosterId: number): Promise<RosterPlayer[]>
    /** Season shown and the latest scored week; the League/Players screens label their columns with it. */
    pointsContext(): Promise<PointsContext>
  }
  players: {
    options(): Promise<PlayersOptions>
    /** Every candidate player for the week with both lines; cached in main until data changes. */
    week(query: WeekQuery): Promise<PlayersWeek>
    /** Every candidate's season value (spec §2); cached in main until a sync or a rules change. */
    value(season: number): Promise<PlayersValue>
    /** One player's value row plus its week series; served from the same cache. */
    detail(season: number, playerId: string): Promise<PlayerDetail>
    /** Sleeper's aggregated news for one player, newest first; cached in main for 15 min, `force` refetches. */
    news(playerId: string, force?: boolean): Promise<PlayerNews>
  }
  lineup: {
    /** My optimal vs. current lineup for a week with my opponent (slice 6a spec §4.2); cached in main with the value build. */
    week(query: WeekQuery): Promise<LineupWeek>
    /** Every team's rest-of-season strength on its current roster, ranked. */
    strength(season: number): Promise<TeamStrength[]>
  }
  trade: {
    /** My roster and every other team's for the builder's pickers (slice 6b spec §4.2). */
    pool(season: number): Promise<TradePool>
    /** Both teams' window strength before / after the proposal, drops, market balance. */
    evaluate(season: number, proposal: TradeProposal): Promise<TradeEvaluation>
    /** Multi-team spec §4.2: starts a suggestion run in the engine worker (stopping the active one); resolves to its id. */
    suggestStart(query: TradeSuggestQuery): Promise<number>
    /** Stops the active run; its cards stay. */
    suggestStop(): Promise<void>
    /** The active or last run, for a screen that (re)attaches; null before the first run. */
    suggestSnapshot(): Promise<SuggestSnapshot | null>
    /** Every run's updates; returns the unsubscribe function. */
    onSuggestEvent(listener: (event: SuggestEvent) => void): () => void
    /** Slice 6c spec §7: the best add for a spot the trade leaves open, per side; runs in the engine worker. */
    openSpot(season: number, proposal: TradeProposal): Promise<TradeOpenSpots>
  }
  waiver: {
    /** Rest-of-season adds and stashes with their releases (slice 6c spec §2–3); runs in the engine worker. */
    adds(season: number): Promise<WaiverAdds>
    /** One-week streamers for `week` with their releases (slice 6c spec §4); runs in the engine worker. */
    stream(season: number, week: number): Promise<StreamRow[]>
  }
  /** Playoffs spec §9: brackets, custom formats and the bracket challenge. */
  playoffs: PlayoffsApi
  watchlist: {
    /** Returns the new state. */
    toggle(playerId: string): Promise<boolean>
  }
  rules: {
    get(): Promise<Rules | null>
    /** Saves as custom rules (source = 'custom'); rejects with a readable message on invalid input. */
    update(rules: Rules): Promise<Rules>
    /** Overwrites the stored rules (custom or not) with the league's current Sleeper settings. */
    reimportFromSleeper(): Promise<Rules>
  }
  sync: {
    refresh(force?: boolean): Promise<SyncResult>
    status(): Promise<SyncStatus>
    onProgress(listener: (entry: SyncLogEntry) => void): () => void
  }
  update: {
    state(): Promise<UpdateState>
    /** Silent install + relaunch; no-op unless the state is `ready`. */
    install(): Promise<void>
    /** Fires on every state change; returns the unsubscribe function. */
    onChange(listener: (state: UpdateState) => void): () => void
  }
  app: {
    version(): Promise<string>
  }
  /** Dev-mode spec §1–§6: the developer tools; only the mode itself works when it is off. */
  dev: {
    mode(): Promise<boolean>
    /** Stores the choice; every window hears it through `onModeChanged`. */
    setMode(on: boolean): Promise<void>
    onModeChanged(listener: (on: boolean) => void): () => void
    /** The window as it looks now, as a PNG data URL (the renderer hides its dev overlays first). */
    capture(): Promise<string>
    /** A renderer error for the recent-errors buffer (spec §4); fire and forget. */
    reportError(error: { message: string; stack: string | null }): void
    /** The errors a note would attach now, newest first. */
    recentErrors(): Promise<NoteError[]>
    notes: {
      /** Newest first. */
      list(): Promise<DevNote[]>
      save(note: NewNote): Promise<DevNote>
      setStatus(id: string, status: NoteStatus): Promise<void>
      remove(id: string): Promise<void>
      /** A note's image (its path relative to the folder) as a data URL; null when it is gone. */
      image(path: string): Promise<string | null>
      /** The notes folder in use. */
      folder(): Promise<string>
      openFolder(): Promise<void>
      /** Asks for a folder; resolves to it, null if cancelled. */
      chooseFolder(): Promise<string | null>
      /** Copies the notes' sections, image paths made absolute, to the clipboard (spec §6). */
      copy(ids: string[]): Promise<void>
    }
  }
  /** Stats-analysis spec §7: the stats section's data, with or without a league. */
  stats: {
    /** Runs one query in the stats worker; rejects with a readable message on an invalid query. */
    query(query: StatsQuery): Promise<StatsResult>
    /** Every metric the engine computes, with where it can be computed and its stability (spec §6, §8.6). */
    catalogue(): Promise<MetricInfo[]>
    /** A season's games with Elo and the betting market (spec §8.1). */
    games(query: GamesQuery): Promise<GameForecast[]>
    /** A player's ceiling, floor, trend, regression flags and schedule (spec §8.5). */
    outlook(query: OutlookQuery): Promise<PlayerOutlook>
    /** A player's identity and status now (spec §9.4). */
    player(query: PlayerBioQuery): Promise<PlayerBio>
    /**
     * The same player in the other product (spec §9.4), from the league's id map: his gsis id
     * (or a defense's team) from a Sleeper id, or his Sleeper id from a gsis id; null if unknown.
     */
    link(id: { sleeper: string } | { gsis: string }): Promise<PlayerLink | null>
    /** "Data through week N, updated <time>" (spec §5.3). */
    status(): Promise<StatsStatus>
    /** Fires when a rebuild finished: screens query again. Returns the unsubscribe function. */
    onChanged(listener: () => void): () => void
    /** The league's rosters keyed like the stats rows (spec §9.2); null without a league. */
    ownership(): Promise<StatsOwnership | null>
    /** Custom views (spec §9.2), by name. */
    views(): Promise<StatsView[]>
    /** Saves a view; one of the same name is replaced. Rejects with a readable message. */
    saveView(name: string, board: LeaderboardBoard): Promise<StatsView>
    deleteView(id: number): Promise<void>
    /** Asks where to save a table as CSV and writes it; resolves to the path, null if cancelled. */
    exportCsv(fileName: string, csv: string): Promise<string | null>
  }
  /** Ask spec §6.1: Claude over MCP (Stats › Ask). */
  ask: {
    mcp: {
      status(): Promise<McpStatus>
      setEnabled(on: boolean): Promise<McpStatus>
      /** A new token; a Claude Code command copied before stops working. */
      resetToken(): Promise<McpStatus>
      /** Asks first, then edits Claude desktop's config (with a backup); resolves to the new status. */
      addToClaudeDesktop(): Promise<McpStatus>
      /** Puts a command or config on the clipboard (the token stays in main). */
      copy(kind: McpCopy): Promise<void>
    }
    /** Ask spec §6.2 (Plan AG1): the model providers; a key goes in, never comes back. */
    providers: {
      list(): Promise<ProviderSettings[]>
      save(input: ProviderInput & { id?: number }): Promise<ProviderSettings>
      remove(id: number): Promise<void>
      activate(id: number): Promise<void>
      models(input: ProviderInput & { id?: number }): Promise<ModelInfo[]>
      /** The local servers running now (Ollama, LM Studio) and their models. */
      detect(): Promise<LocalServer[]>
      test(id: number): Promise<{ ok: boolean; message: string; ms: number }>
      /** Where each provider's keys and usage are (opened in the browser). */
      openDashboard(id: number): Promise<void>
    }
    /** Asks in a thread (null: a new one); the answer streams to `onEvent`, then resolves. */
    send(threadId: number | null, question: string): Promise<AskMessage>
    stop(): Promise<void>
    onEvent(listener: (event: AskEvent) => void): () => void
    threads(): Promise<AskThread[]>
    messages(threadId: number): Promise<AskMessage[]>
    deleteThread(id: number): Promise<void>
    options(): Promise<AskOptions>
    setOptions(options: AskOptions): Promise<AskOptions>
  }
}

export const IPC = {
  setupFindLeagues: 'setup:findLeagues',
  setupImportLeague: 'setup:importLeague',
  leagueGet: 'league:get',
  leagueTeams: 'league:teams',
  leagueRoster: 'league:roster',
  leaguePointsContext: 'league:pointsContext',
  playersOptions: 'players:options',
  playersWeek: 'players:week',
  playersValue: 'players:value',
  playersDetail: 'players:detail',
  playersNews: 'players:news',
  lineupWeek: 'lineup:week',
  lineupStrength: 'lineup:strength',
  tradePool: 'trade:pool',
  tradeEvaluate: 'trade:evaluate',
  tradeSuggestStart: 'trade:suggestStart',
  tradeSuggestStop: 'trade:suggestStop',
  tradeSuggestSnapshot: 'trade:suggestSnapshot',
  tradeSuggestEvent: 'trade:suggestEvent',
  tradeOpenSpot: 'trade:openSpot',
  waiverAdds: 'waiver:adds',
  waiverStream: 'waiver:stream',
  watchlistToggle: 'watchlist:toggle',
  playoffsOverview: 'playoffs:overview',
  playoffsBracket: 'playoffs:bracket',
  playoffsMatchDetail: 'playoffs:matchDetail',
  playoffsSeeds: 'playoffs:seeds',
  playoffsPreview: 'playoffs:preview',
  playoffsCreate: 'playoffs:create',
  playoffsCopy: 'playoffs:copy',
  playoffsSave: 'playoffs:save',
  playoffsRemove: 'playoffs:remove',
  playoffsSetOfficial: 'playoffs:setOfficial',
  playoffsSetOverride: 'playoffs:setOverride',
  playoffsOdds: 'playoffs:odds',
  playoffsChallenge: 'playoffs:challenge',
  playoffsChallengeSave: 'playoffs:challengeSave',
  playoffsChallengeRemove: 'playoffs:challengeRemove',
  playoffsEntrySave: 'playoffs:entrySave',
  playoffsEntryRemove: 'playoffs:entryRemove',
  playoffsExportCode: 'playoffs:exportCode',
  playoffsImportCode: 'playoffs:importCode',
  playoffsSaveImage: 'playoffs:saveImage',
  playoffsOnlineState: 'playoffs:online:state',
  playoffsOnlineSignInStart: 'playoffs:online:signInStart',
  playoffsOnlineSignInCheck: 'playoffs:online:signInCheck',
  playoffsOnlineJoinClaim: 'playoffs:online:joinClaim',
  playoffsOnlineSignOut: 'playoffs:online:signOut',
  playoffsOnlinePublish: 'playoffs:online:publish',
  playoffsOnlineSettings: 'playoffs:online:settings',
  playoffsOnlineClaimUndo: 'playoffs:online:claimUndo',
  playoffsOnlineLeagueDelete: 'playoffs:online:leagueDelete',
  playoffsOnlineDiscover: 'playoffs:online:discover',
  playoffsOnlineImportPublished: 'playoffs:online:importPublished',
  playoffsOnlineEntrySave: 'playoffs:online:entrySave',
  playoffsOnlineEntryLock: 'playoffs:online:entryLock',
  playoffsOnlineSync: 'playoffs:online:sync',
  rulesGet: 'rules:get',
  rulesUpdate: 'rules:update',
  rulesReimport: 'rules:reimport',
  syncRefresh: 'sync:refresh',
  syncStatus: 'sync:status',
  syncProgress: 'sync:progress',
  updateState: 'update:state',
  updateInstall: 'update:install',
  updateChanged: 'update:changed',
  appVersion: 'app:version',
  devMode: 'dev:mode',
  devSetMode: 'dev:setMode',
  devChanged: 'dev:changed',
  devCapture: 'dev:capture',
  devReportError: 'dev:reportError',
  devRecentErrors: 'dev:recentErrors',
  devNotesList: 'dev:notesList',
  devNotesSave: 'dev:notesSave',
  devNotesSetStatus: 'dev:notesSetStatus',
  devNotesRemove: 'dev:notesRemove',
  devNotesImage: 'dev:notesImage',
  devNotesFolder: 'dev:notesFolder',
  devNotesOpenFolder: 'dev:notesOpenFolder',
  devNotesChooseFolder: 'dev:notesChooseFolder',
  devNotesCopy: 'dev:notesCopy',
  statsQuery: 'stats:query',
  statsCatalogue: 'stats:catalogue',
  statsStatus: 'stats:status',
  statsGames: 'stats:games',
  statsOutlook: 'stats:outlook',
  statsPlayer: 'stats:player',
  statsLink: 'stats:link',
  statsChanged: 'stats:changed',
  statsOwnership: 'stats:ownership',
  statsViews: 'stats:views',
  statsSaveView: 'stats:saveView',
  statsDeleteView: 'stats:deleteView',
  statsExportCsv: 'stats:exportCsv',
  askMcpStatus: 'ask:mcpStatus',
  askMcpSetEnabled: 'ask:mcpSetEnabled',
  askMcpResetToken: 'ask:mcpResetToken',
  askMcpAddToClaudeDesktop: 'ask:mcpAddToClaudeDesktop',
  askMcpCopy: 'ask:mcpCopy',
  askProviders: 'ask:providers',
  askSaveProvider: 'ask:saveProvider',
  askRemoveProvider: 'ask:removeProvider',
  askActivateProvider: 'ask:activateProvider',
  askModels: 'ask:models',
  askDetect: 'ask:detect',
  askTest: 'ask:test',
  askOpenDashboard: 'ask:openDashboard',
  askSend: 'ask:send',
  askStop: 'ask:stop',
  askEvent: 'ask:event',
  askThreads: 'ask:threads',
  askMessages: 'ask:messages',
  askDeleteThread: 'ask:deleteThread',
  askOptions: 'ask:options',
  askSetOptions: 'ask:setOptions'
} as const
