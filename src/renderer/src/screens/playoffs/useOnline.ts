import { useCallback, useEffect, useRef, useState } from 'react'
import { api } from '@/lib/api'
import { needsUpdate } from '@/lib/playoffsOnline'
import type { OnlineState } from '@shared/playoffsApi'

/** Main runs no timer (contract of `online.sync`): the page asks this often while it is seen. */
export const SYNC_EVERY = 60_000

const lockedOf = (s: OnlineState | null): string =>
  (s?.rounds ?? [])
    .filter((r) => r.locked)
    .map((r) => r.round)
    .join()

/**
 * The online service's state for the open bracket, kept fresh: read again when `version` changes,
 * synced while the page is open and visible and a member is signed in, and looked up once when
 * nobody is. `onChanged` runs when the bracket and the challenge have to be read again.
 */
export function useOnline(
  bracketId: string | null,
  leagueId: string | null,
  version: string,
  onChanged: () => void
): { online: OnlineState | null; syncNow: () => Promise<void> } {
  const [online, setOnline] = useState<OnlineState | null>(null)
  const shown = useRef<OnlineState | null>(null)
  const asked = useRef(0)

  /** Reads the state; true when a round has locked since the last read. */
  const read = useCallback(async (): Promise<boolean> => {
    const ask = ++asked.current
    const next = await api.playoffs.online.state(bracketId)
    if (ask !== asked.current) return false
    const locked = shown.current !== null && lockedOf(shown.current) !== lockedOf(next)
    shown.current = next
    setOnline(next)
    return locked
  }, [bracketId])

  // The timer must not start over when the open bracket or the callback changes.
  const latest = useRef({ read, onChanged })
  useEffect(() => {
    latest.current = { read, onChanged }
  }, [read, onChanged])

  useEffect(() => {
    if (leagueId === null) return
    void read().catch(() => undefined)
  }, [read, leagueId, version])

  const syncNow = useCallback(async (): Promise<void> => {
    const result = await api.playoffs.online.sync()
    // Also after a failure: the state then says why, and how old it is.
    const locked = await latest.current.read()
    if ((result.ok && result.changed) || locked) latest.current.onChanged()
  }, [])

  const configured = online?.configured ?? false
  const signedIn = online?.signedIn ?? false
  const outdated = needsUpdate(online?.lastError ?? null)

  const polling = configured && signedIn && !outdated && leagueId !== null
  useEffect(() => {
    if (!polling) return
    let last = 0
    const tick = (): void => {
      if (document.visibilityState !== 'visible') return
      last = Date.now()
      void syncNow().catch(() => undefined)
    }
    tick()
    const timer = setInterval(tick, SYNC_EVERY)
    // Back after a while out of sight: do not wait for the next turn.
    const onVisible = (): void => {
      if (Date.now() - last >= SYNC_EVERY) tick()
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [polling, leagueId, syncNow])

  // Without a sign-in there is no `sync`; whether the league has a bracket can still be asked.
  const look = configured && !signedIn && leagueId !== null
  useEffect(() => {
    if (!look) return
    void api.playoffs.online
      .discover()
      .then(() => latest.current.read())
      .catch(() => undefined)
  }, [look, leagueId])

  return { online, syncNow }
}
