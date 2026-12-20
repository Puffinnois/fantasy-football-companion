import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'
import { IPC, type Api } from '@shared/ipc'
import type { AskEvent } from '@shared/ask'
import type { SuggestEvent, SyncLogEntry, UpdateState } from '@shared/types'

const api: Api = {
  setup: {
    findLeagues: (username) => ipcRenderer.invoke(IPC.setupFindLeagues, username),
    importLeague: (leagueId, userId) => ipcRenderer.invoke(IPC.setupImportLeague, leagueId, userId)
  },
  league: {
    get: () => ipcRenderer.invoke(IPC.leagueGet),
    teams: () => ipcRenderer.invoke(IPC.leagueTeams),
    roster: (rosterId) => ipcRenderer.invoke(IPC.leagueRoster, rosterId),
    pointsContext: () => ipcRenderer.invoke(IPC.leaguePointsContext)
  },
  players: {
    options: () => ipcRenderer.invoke(IPC.playersOptions),
    week: (query) => ipcRenderer.invoke(IPC.playersWeek, query),
    value: (season) => ipcRenderer.invoke(IPC.playersValue, season),
    detail: (season, playerId) => ipcRenderer.invoke(IPC.playersDetail, season, playerId),
    news: (playerId, force) => ipcRenderer.invoke(IPC.playersNews, playerId, force ?? false)
  },
  lineup: {
    week: (query) => ipcRenderer.invoke(IPC.lineupWeek, query),
    strength: (season) => ipcRenderer.invoke(IPC.lineupStrength, season)
  },
  trade: {
    pool: (season) => ipcRenderer.invoke(IPC.tradePool, season),
    evaluate: (season, proposal) => ipcRenderer.invoke(IPC.tradeEvaluate, season, proposal),
    suggestStart: (query) => ipcRenderer.invoke(IPC.tradeSuggestStart, query),
    suggestStop: () => ipcRenderer.invoke(IPC.tradeSuggestStop),
    suggestSnapshot: () => ipcRenderer.invoke(IPC.tradeSuggestSnapshot),
    onSuggestEvent: (listener) => {
      const handler = (_event: IpcRendererEvent, event: SuggestEvent): void => listener(event)
      ipcRenderer.on(IPC.tradeSuggestEvent, handler)
      return () => {
        ipcRenderer.removeListener(IPC.tradeSuggestEvent, handler)
      }
    },
    openSpot: (season, proposal) => ipcRenderer.invoke(IPC.tradeOpenSpot, season, proposal)
  },
  waiver: {
    adds: (season) => ipcRenderer.invoke(IPC.waiverAdds, season),
    stream: (season, week) => ipcRenderer.invoke(IPC.waiverStream, season, week)
  },
  playoffs: {
    overview: () => ipcRenderer.invoke(IPC.playoffsOverview),
    bracket: (bracketId) => ipcRenderer.invoke(IPC.playoffsBracket, bracketId),
    matchDetail: (bracketId, matchId) =>
      ipcRenderer.invoke(IPC.playoffsMatchDetail, bracketId, matchId),
    seeds: (rule) => ipcRenderer.invoke(IPC.playoffsSeeds, rule),
    preview: (input) => ipcRenderer.invoke(IPC.playoffsPreview, input),
    create: (input) => ipcRenderer.invoke(IPC.playoffsCreate, input),
    copy: (bracketId, name) => ipcRenderer.invoke(IPC.playoffsCopy, bracketId, name),
    save: (bracket) => ipcRenderer.invoke(IPC.playoffsSave, bracket),
    remove: (bracketId) => ipcRenderer.invoke(IPC.playoffsRemove, bracketId),
    setOfficial: (bracketId) => ipcRenderer.invoke(IPC.playoffsSetOfficial, bracketId),
    setOverride: (bracketId, matchId, winner, note) =>
      ipcRenderer.invoke(IPC.playoffsSetOverride, bracketId, matchId, winner, note),
    odds: (bracketId) => ipcRenderer.invoke(IPC.playoffsOdds, bracketId),
    challenge: (bracketId) => ipcRenderer.invoke(IPC.playoffsChallenge, bracketId),
    challengeSave: (settings) => ipcRenderer.invoke(IPC.playoffsChallengeSave, settings),
    challengeRemove: (bracketId) => ipcRenderer.invoke(IPC.playoffsChallengeRemove, bracketId),
    entrySave: (bracketId, entry) => ipcRenderer.invoke(IPC.playoffsEntrySave, bracketId, entry),
    entryRemove: (bracketId, entryId) =>
      ipcRenderer.invoke(IPC.playoffsEntryRemove, bracketId, entryId),
    exportCode: (kind, bracketId, entryId) =>
      ipcRenderer.invoke(IPC.playoffsExportCode, kind, bracketId, entryId),
    importCode: (code, acceptLate) => ipcRenderer.invoke(IPC.playoffsImportCode, code, acceptLate),
    saveImage: (rect) => ipcRenderer.invoke(IPC.playoffsSaveImage, rect),
    online: {
      state: (bracketId) => ipcRenderer.invoke(IPC.playoffsOnlineState, bracketId),
      signInStart: () => ipcRenderer.invoke(IPC.playoffsOnlineSignInStart),
      signInCheck: () => ipcRenderer.invoke(IPC.playoffsOnlineSignInCheck),
      joinClaim: (joinCode) => ipcRenderer.invoke(IPC.playoffsOnlineJoinClaim, joinCode),
      signOut: () => ipcRenderer.invoke(IPC.playoffsOnlineSignOut),
      publish: (replaceEntries) => ipcRenderer.invoke(IPC.playoffsOnlinePublish, replaceEntries),
      settings: (change) => ipcRenderer.invoke(IPC.playoffsOnlineSettings, change),
      claimUndo: (sleeperUserId, keepEntry) =>
        ipcRenderer.invoke(IPC.playoffsOnlineClaimUndo, sleeperUserId, keepEntry),
      leagueDelete: () => ipcRenderer.invoke(IPC.playoffsOnlineLeagueDelete),
      discover: (joinCode) => ipcRenderer.invoke(IPC.playoffsOnlineDiscover, joinCode),
      importPublished: (joinCode) =>
        ipcRenderer.invoke(IPC.playoffsOnlineImportPublished, joinCode),
      entrySave: (bracketId, entry) =>
        ipcRenderer.invoke(IPC.playoffsOnlineEntrySave, bracketId, entry),
      entryLock: (bracketId, round) =>
        ipcRenderer.invoke(IPC.playoffsOnlineEntryLock, bracketId, round),
      sync: () => ipcRenderer.invoke(IPC.playoffsOnlineSync)
    }
  },
  watchlist: {
    toggle: (playerId) => ipcRenderer.invoke(IPC.watchlistToggle, playerId)
  },
  rules: {
    get: () => ipcRenderer.invoke(IPC.rulesGet),
    update: (rules) => ipcRenderer.invoke(IPC.rulesUpdate, rules),
    reimportFromSleeper: () => ipcRenderer.invoke(IPC.rulesReimport)
  },
  sync: {
    refresh: (force) => ipcRenderer.invoke(IPC.syncRefresh, force ?? false),
    status: () => ipcRenderer.invoke(IPC.syncStatus),
    onProgress: (listener) => {
      const handler = (_event: IpcRendererEvent, entry: SyncLogEntry): void => listener(entry)
      ipcRenderer.on(IPC.syncProgress, handler)
      return () => {
        ipcRenderer.removeListener(IPC.syncProgress, handler)
      }
    }
  },
  update: {
    state: () => ipcRenderer.invoke(IPC.updateState),
    install: () => ipcRenderer.invoke(IPC.updateInstall),
    onChange: (listener) => {
      const handler = (_event: IpcRendererEvent, state: UpdateState): void => listener(state)
      ipcRenderer.on(IPC.updateChanged, handler)
      return () => {
        ipcRenderer.removeListener(IPC.updateChanged, handler)
      }
    }
  },
  app: {
    version: () => ipcRenderer.invoke(IPC.appVersion)
  },
  dev: {
    mode: () => ipcRenderer.invoke(IPC.devMode),
    setMode: (on) => ipcRenderer.invoke(IPC.devSetMode, on),
    onModeChanged: (listener) => {
      const handler = (_event: IpcRendererEvent, on: boolean): void => listener(on)
      ipcRenderer.on(IPC.devChanged, handler)
      return () => {
        ipcRenderer.removeListener(IPC.devChanged, handler)
      }
    },
    capture: () => ipcRenderer.invoke(IPC.devCapture),
    reportError: (error) => ipcRenderer.send(IPC.devReportError, error),
    recentErrors: () => ipcRenderer.invoke(IPC.devRecentErrors),
    notes: {
      list: () => ipcRenderer.invoke(IPC.devNotesList),
      save: (note) => ipcRenderer.invoke(IPC.devNotesSave, note),
      setStatus: (id, status) => ipcRenderer.invoke(IPC.devNotesSetStatus, id, status),
      remove: (id) => ipcRenderer.invoke(IPC.devNotesRemove, id),
      image: (path) => ipcRenderer.invoke(IPC.devNotesImage, path),
      folder: () => ipcRenderer.invoke(IPC.devNotesFolder),
      openFolder: () => ipcRenderer.invoke(IPC.devNotesOpenFolder),
      chooseFolder: () => ipcRenderer.invoke(IPC.devNotesChooseFolder),
      copy: (ids) => ipcRenderer.invoke(IPC.devNotesCopy, ids)
    }
  },
  stats: {
    query: (query) => ipcRenderer.invoke(IPC.statsQuery, query),
    catalogue: () => ipcRenderer.invoke(IPC.statsCatalogue),
    games: (query) => ipcRenderer.invoke(IPC.statsGames, query),
    outlook: (query) => ipcRenderer.invoke(IPC.statsOutlook, query),
    player: (query) => ipcRenderer.invoke(IPC.statsPlayer, query),
    link: (id) => ipcRenderer.invoke(IPC.statsLink, id),
    status: () => ipcRenderer.invoke(IPC.statsStatus),
    onChanged: (listener) => {
      const handler = (): void => listener()
      ipcRenderer.on(IPC.statsChanged, handler)
      return () => {
        ipcRenderer.removeListener(IPC.statsChanged, handler)
      }
    },
    ownership: () => ipcRenderer.invoke(IPC.statsOwnership),
    views: () => ipcRenderer.invoke(IPC.statsViews),
    saveView: (name, board) => ipcRenderer.invoke(IPC.statsSaveView, name, board),
    deleteView: (id) => ipcRenderer.invoke(IPC.statsDeleteView, id),
    exportCsv: (fileName, csv) => ipcRenderer.invoke(IPC.statsExportCsv, fileName, csv)
  },
  ask: {
    mcp: {
      status: () => ipcRenderer.invoke(IPC.askMcpStatus),
      setEnabled: (on) => ipcRenderer.invoke(IPC.askMcpSetEnabled, on),
      resetToken: () => ipcRenderer.invoke(IPC.askMcpResetToken),
      addToClaudeDesktop: () => ipcRenderer.invoke(IPC.askMcpAddToClaudeDesktop),
      copy: (kind) => ipcRenderer.invoke(IPC.askMcpCopy, kind)
    },
    providers: {
      list: () => ipcRenderer.invoke(IPC.askProviders),
      save: (input) => ipcRenderer.invoke(IPC.askSaveProvider, input),
      remove: (id) => ipcRenderer.invoke(IPC.askRemoveProvider, id),
      activate: (id) => ipcRenderer.invoke(IPC.askActivateProvider, id),
      models: (input) => ipcRenderer.invoke(IPC.askModels, input),
      detect: () => ipcRenderer.invoke(IPC.askDetect),
      test: (id) => ipcRenderer.invoke(IPC.askTest, id),
      openDashboard: (id) => ipcRenderer.invoke(IPC.askOpenDashboard, id)
    },
    send: (threadId, question) => ipcRenderer.invoke(IPC.askSend, threadId, question),
    stop: () => ipcRenderer.invoke(IPC.askStop),
    onEvent: (listener) => {
      const handler = (_e: IpcRendererEvent, event: AskEvent): void => listener(event)
      ipcRenderer.on(IPC.askEvent, handler)
      return () => {
        ipcRenderer.removeListener(IPC.askEvent, handler)
      }
    },
    threads: () => ipcRenderer.invoke(IPC.askThreads),
    messages: (threadId) => ipcRenderer.invoke(IPC.askMessages, threadId),
    deleteThread: (id) => ipcRenderer.invoke(IPC.askDeleteThread, id),
    options: () => ipcRenderer.invoke(IPC.askOptions),
    setOptions: (options) => ipcRenderer.invoke(IPC.askSetOptions, options)
  }
}

contextBridge.exposeInMainWorld('api', api)
