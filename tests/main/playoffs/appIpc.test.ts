import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { invalidateCaches, registerIpcHandlers, type AppContext } from '@main/ipc/handlers'
import { IPC } from '@shared/ipc'
import type { PlayoffsApi, PlayoffsOnlineApi } from '@shared/playoffsApi'
import { four, seedPlayoffs, setWeek } from './appFixture'

type Handler = (event: unknown, ...args: unknown[]) => unknown

const electron = vi.hoisted(() => ({
  handlers: new Map<string, unknown>(),
  save: vi.fn()
}))

vi.mock('electron', () => ({
  app: { getPath: () => '/downloads', getVersion: () => '0' },
  safeStorage: { isEncryptionAvailable: () => false },
  BrowserWindow: { fromWebContents: () => null },
  dialog: { showSaveDialog: electron.save },
  ipcMain: {
    // Like Electron, one handler per channel.
    handle: (channel: string, handler: unknown) => {
      if (electron.handlers.has(channel)) throw new Error(`Second handler for '${channel}'`)
      electron.handlers.set(channel, handler)
    }
  }
}))

vi.mock('@main/playoffs/odds', () => ({
  simulateOdds: () => [{ rosterId: 1, advance: [1, 1], title: 1 }]
}))

// No built-in service here: the handlers must never reach the deployed one from a test.
vi.mock('@main/playoffs/onlineStore', async (importActual) => ({
  ...(await importActual<typeof import('@main/playoffs/onlineStore')>()),
  DEFAULT_PLAYOFFS_SERVICE: null
}))

/** Every method of the contract, so that a new one without a handler fails to compile or here. */
type Screen = Omit<PlayoffsApi, 'online'>
const METHODS: Record<keyof Screen, string> = {
  overview: IPC.playoffsOverview,
  bracket: IPC.playoffsBracket,
  matchDetail: IPC.playoffsMatchDetail,
  seeds: IPC.playoffsSeeds,
  preview: IPC.playoffsPreview,
  create: IPC.playoffsCreate,
  copy: IPC.playoffsCopy,
  save: IPC.playoffsSave,
  remove: IPC.playoffsRemove,
  setOfficial: IPC.playoffsSetOfficial,
  setOverride: IPC.playoffsSetOverride,
  odds: IPC.playoffsOdds,
  challenge: IPC.playoffsChallenge,
  challengeSave: IPC.playoffsChallengeSave,
  challengeRemove: IPC.playoffsChallengeRemove,
  entrySave: IPC.playoffsEntrySave,
  entryRemove: IPC.playoffsEntryRemove,
  exportCode: IPC.playoffsExportCode,
  importCode: IPC.playoffsImportCode,
  saveImage: IPC.playoffsSaveImage
}

const ONLINE: Record<keyof PlayoffsOnlineApi, string> = {
  state: IPC.playoffsOnlineState,
  signInStart: IPC.playoffsOnlineSignInStart,
  signInCheck: IPC.playoffsOnlineSignInCheck,
  joinClaim: IPC.playoffsOnlineJoinClaim,
  signOut: IPC.playoffsOnlineSignOut,
  publish: IPC.playoffsOnlinePublish,
  settings: IPC.playoffsOnlineSettings,
  claimUndo: IPC.playoffsOnlineClaimUndo,
  leagueDelete: IPC.playoffsOnlineLeagueDelete,
  discover: IPC.playoffsOnlineDiscover,
  importPublished: IPC.playoffsOnlineImportPublished,
  entrySave: IPC.playoffsOnlineEntrySave,
  entryLock: IPC.playoffsOnlineEntryLock,
  sync: IPC.playoffsOnlineSync
}

let db: AppContext['db']

/** Calls a method as the screen does: by channel, with a promise for an answer. */
async function call<K extends keyof Screen>(
  method: K,
  ...args: Parameters<Screen[K]>
): Promise<Awaited<ReturnType<Screen[K]>>> {
  const handler = electron.handlers.get(METHODS[method]) as Handler
  return (await handler({ sender }, ...args)) as Awaited<ReturnType<Screen[K]>>
}

const image = { isEmpty: () => false, toPNG: () => Buffer.from('png') }
const sender = { capturePage: vi.fn(async () => image) }

beforeEach(() => {
  electron.handlers.clear()
  electron.save.mockReset()
  sender.capturePage.mockClear()
  db = seedPlayoffs()
  registerIpcHandlers({ db, getWindow: () => null } as unknown as AppContext)
})

describe('playoffs handlers', () => {
  it('has one for every method', () => {
    expect(Object.values(METHODS).filter((c) => !electron.handlers.has(c))).toEqual([])
    expect(new Set(Object.values(METHODS)).size).toBe(Object.keys(METHODS).length)
  })

  it('passes every argument on', async () => {
    const { bracket } = await call('create', four())
    const id = bracket.id
    const [first] = bracket.matches
    expect((await call('overview')).brackets.map((b) => b.id)).toContain(id)
    expect((await call('bracket', id)).bracket).toEqual(bracket)
    expect((await call('matchDetail', id, first.id)).matchId).toBe(first.id)
    expect(await call('seeds', 'allPlay')).toHaveLength(16)
    expect((await call('preview', four())).bracket.id).toBe('preview')
    expect((await call('copy', id, 'Copy')).bracket.name).toBe('Copy')
    expect((await call('save', { ...bracket, name: 'New' })).bracket.name).toBe('New')
    expect(await call('odds', id)).toEqual([{ rosterId: 1, advance: [1, 1], title: 1 }])
    await call('setOfficial', id)
    expect((await call('overview')).defaultBracketId).toBe(id)
    const overridden = await call('setOverride', id, first.id, 4, 'note')
    expect(overridden.resolved.matches[0]).toMatchObject({ winner: 4, overrideNote: 'note' })

    const settings = {
      bracketId: id,
      mode: 'byRound' as const,
      roundPoints: [1, 2],
      upsetBonus: false,
      tiebreak: false,
      locks: []
    }
    expect((await call('challengeSave', settings)).settings?.mode).toBe('byRound')
    const entry = {
      id: 'e1',
      name: 'Ann',
      sleeperUserId: null,
      picks: {},
      roundPicks: {},
      tiebreakGuess: null,
      lockedRounds: {},
      bracketRevision: 1,
      origin: 'local' as const,
      house: false,
      lateAccepted: false
    }
    expect((await call('entrySave', id, entry)).problems).toEqual([])
    const code = await call('exportCode', 'picks', id, 'e1')
    expect((await call('entryRemove', id, 'e1')).entries).toHaveLength(1)
    expect(await call('importCode', code, false)).toMatchObject({ ok: true })
    expect((await call('challenge', id)).entries).toHaveLength(2)
    await call('challengeRemove', id)
    await call('remove', id)
    await expect(call('bracket', id)).rejects.toThrow('does not exist')
  })

  it('reads the league again after a sync', async () => {
    expect((await call('overview')).nflWeek).toBe(15)
    setWeek(db, 16)
    expect((await call('overview')).nflWeek).toBe(15)
    invalidateCaches()
    expect((await call('overview')).nflWeek).toBe(16)
  })
})

describe('online handlers', () => {
  it('answer "not configured" without a service address', async () => {
    const { state, ...methods } = ONLINE
    const ask = (channel: string, ...args: unknown[]): unknown =>
      (electron.handlers.get(channel) as Handler)({ sender }, ...args)
    expect(await ask(state, null)).toMatchObject({ configured: false, signedIn: false })
    for (const channel of Object.values(methods))
      expect(await ask(channel, '', {}), channel).toMatchObject({
        ok: false,
        error: { code: 'not_configured' }
      })
  })
})

describe('saveImage', () => {
  const rect = { x: 10.4, y: 0, width: 300.6, height: 200 }

  it('writes the captured rectangle where the user chooses', async () => {
    const folder = await mkdtemp(join(tmpdir(), 'playoffs-'))
    try {
      const filePath = join(folder, 'bracket.png')
      electron.save.mockResolvedValue({ canceled: false, filePath })
      expect(await call('saveImage', rect)).toBe(filePath)
      expect(await readFile(filePath, 'utf8')).toBe('png')
      expect(sender.capturePage).toHaveBeenCalledWith({ x: 10, y: 0, width: 301, height: 200 })
    } finally {
      await rm(folder, { recursive: true })
    }
  })

  it('is null when cancelled and refuses an empty area', async () => {
    electron.save.mockResolvedValue({ canceled: true, filePath: '' })
    expect(await call('saveImage', rect)).toBeNull()
    await expect(call('saveImage', { ...rect, width: 0 })).rejects.toThrow('nothing to save')
  })
})
