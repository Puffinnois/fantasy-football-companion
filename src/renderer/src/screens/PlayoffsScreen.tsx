import { useCallback, useEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import {
  EditionFooter,
  Masthead,
  ModeTabs,
  ScoreLabel,
  Swatch,
  ToneChip
} from '@/components/edition'
import { api } from '@/lib/api'
import { captureWindow } from '@/lib/dev/capture'
import { useNoteContext } from '@/lib/dev/noteContext'
import { errorMessage } from '@/lib/format'
import {
  applySeedRule,
  draftNote,
  draftOf,
  draftToBracket,
  mySeed,
  newDraft,
  previewFits,
  previewKey,
  sameDraft,
  shapeChanged,
  structuralChange,
  type Draft
} from '@/lib/playoffsDraft'
import {
  follows,
  isMyEntry,
  lockedFor,
  lockQuestion,
  mayEdit,
  onPublished,
  publishedOffer,
  syncLine
} from '@/lib/playoffsOnline'
import {
  applyPick,
  newEntry,
  openRounds,
  pickProgress,
  renewEntry,
  tiebreakOpen,
  toggleRoundPick
} from '@/lib/playoffsPicks'
import {
  bracketTabs,
  champion,
  currentRoundLabel,
  hasFinalRound,
  imageScale,
  NEW_BRACKET,
  READABLE_SCALE,
  screenState,
  roundTitle,
  sectionRounds,
  teamName
} from '@/lib/playoffsView'
import { cn } from '@/lib/utils'
import type {
  BracketSection,
  ChallengeEntry,
  SeedRule,
  SharePayload,
  StandingRow,
  TeamOdds
} from '@shared/playoffs'
import type {
  BracketView,
  ChallengeView,
  EntryProblemView,
  OnlineError,
  OnlineResult,
  PlayoffsOverview
} from '@shared/playoffsApi'
import { BracketBoard, type PicksOverlay } from './playoffs/BracketBoard'
import { ChallengePanel } from './playoffs/ChallengePanel'
import { CustomisePanel } from './playoffs/CustomisePanel'
import { ImportPanel } from './playoffs/ImportPanel'
import { MatchPanel } from './playoffs/MatchPanel'
import { OddsList } from './playoffs/OddsList'
import { OnlinePanel, type OnlineActions } from './playoffs/OnlinePanel'
import { ConfirmStrip, Pill, type Confirmation } from './playoffs/parts'
import { useOnline } from './playoffs/useOnline'

type Panel = 'match' | 'customise' | 'challenge'
const PANELS: { key: Panel; label: string }[] = [
  { key: 'match', label: 'Matchup' },
  { key: 'customise', label: 'Customise' },
  { key: 'challenge', label: 'Challenge' }
]
/** A pause in editing before the draft is built again. */
const PREVIEW_DELAY = 200
/** Paper around a saved picture: the p-4 of the area while it is captured. */
const IMAGE_MARGIN = 16

/** Something main answered for `key`; another key means it is out of date. */
interface Keyed<T> {
  key: string
  data: T | null
  error: string | null
}

interface PlayoffsScreenProps {
  dataVersion: number
  onOpenLineup?: (week: number) => void
}

/** Playoffs spec §9: the bracket, its customiser and the bracket challenge. */
export function PlayoffsScreen({
  dataVersion,
  onOpenLineup
}: PlayoffsScreenProps): React.JSX.Element {
  const [league, setLeague] = useState<string | null>(null)
  const [overview, setOverview] = useState<PlayoffsOverview | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [confirm, setConfirm] = useState<Confirmation | null>(null)
  /** Bumped after a change, so the overview and the open bracket are read again. */
  const [changes, setChanges] = useState(0)

  const [picked, setPicked] = useState<string | null>(null)
  const [loaded, setLoaded] = useState<Keyed<BracketView> | null>(null)
  const [section, setSection] = useState<BracketSection>('main')
  const [panel, setPanel] = useState<Panel>('match')
  const [matchId, setMatchId] = useState<string | null>(null)
  const [importing, setImporting] = useState(false)

  const [draft, setDraft] = useState<Draft | null>(null)
  const [preview, setPreview] = useState<(Keyed<BracketView> & { owner: string }) | null>(null)
  const [seedRows, setSeedRows] = useState<Partial<Record<SeedRule, StandingRow[]>>>({})

  const [challenge, setChallenge] = useState<Keyed<ChallengeView> | null>(null)
  const [entryId, setEntryId] = useState<string | null>(null)
  const [entryEdit, setEntryDraft] = useState<ChallengeEntry | null>(null)
  const [problems, setProblems] = useState<EntryProblemView[]>([])

  const [onlineError, setOnlineError] = useState<OnlineError | null>(null)
  /** The published bracket the user said "Not now" to. */
  const [declined, setDeclined] = useState<string | null>(null)

  const [oddsOn, setOddsOn] = useState(false)
  const [odds, setOdds] = useState<Keyed<TeamOdds[]> | null>(null)

  const readAgain = useCallback(() => setChanges((c) => c + 1), [])

  const [capturing, setCapturing] = useState(false)
  const contentRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    void api.league
      .get()
      .then((l) => setLeague(l?.name ?? null))
      .catch(() => undefined)
  }, [dataVersion])

  useEffect(() => {
    let cancelled = false
    void api.playoffs
      .overview()
      .then((o) => {
        if (!cancelled) setOverview(o)
      })
      .catch((err) => {
        if (!cancelled) setError(errorMessage(err))
      })
    return () => {
      cancelled = true
    }
  }, [dataVersion, changes])

  // --- which bracket ---

  const isNew = picked === NEW_BRACKET
  const known = overview?.brackets ?? []
  const openId = isNew
    ? null
    : picked !== null && (known.some((b) => b.id === picked) || loaded?.key === picked)
      ? picked
      : (overview?.defaultBracketId ?? known[0]?.id ?? null)
  const summary = known.find((b) => b.id === openId) ?? null
  const sleeper = known.find((b) => b.source === 'sleeper') ?? null
  const readOnly = overview?.seasonComplete ?? false

  useEffect(() => {
    if (openId === null) return
    let cancelled = false
    void api.playoffs
      .bracket(openId)
      .then((data) => {
        if (!cancelled) setLoaded({ key: openId, data, error: null })
      })
      .catch((err) => {
        if (!cancelled) setLoaded({ key: openId, data: null, error: errorMessage(err) })
      })
    return () => {
      cancelled = true
    }
  }, [openId, dataVersion, changes])

  // A re-read keeps the bracket on screen until the new one is in.
  const view = openId !== null && loaded?.key === openId ? loaded.data : null
  const viewError = openId !== null && loaded?.key === openId ? loaded.error : null
  const revision = view?.bracket.revision ?? null

  // --- the customise draft ---

  const base = view?.bracket.source === 'custom' ? draftOf(view.bracket) : null
  const editing = draft ?? base
  const dirty = draft !== null && (isNew || (base !== null && !sameDraft(draft, base)))
  const toPreview =
    dirty && draft && (!base || previewKey(draft) !== previewKey(base)) ? previewKey(draft) : null
  const owner = isNew ? NEW_BRACKET : openId
  useEffect(() => {
    if (toPreview === null || owner === null) return
    let cancelled = false
    const timer = setTimeout(() => {
      void api.playoffs
        .preview({ ...(JSON.parse(toPreview) as Draft), name: 'Preview' })
        .then((data) => {
          if (!cancelled) setPreview({ owner, key: toPreview, data, error: null })
        })
        .catch((err) => {
          if (cancelled) return
          // The last bracket that worked stays up behind the message.
          setPreview((p) => ({
            owner,
            key: toPreview,
            data: p?.owner === owner ? p.data : null,
            error: errorMessage(err)
          }))
        })
    }, PREVIEW_DELAY)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [toPreview, owner])

  // A larger field takes its teams in the order of the rule the bracket is seeded by.
  const rule = editing?.format.seedRule ?? null
  const needRows =
    panel === 'customise' && rule !== null && rule !== 'manual' && rule !== 'record' && !readOnly
      ? rule
      : null
  useEffect(() => {
    if (needRows === null) return
    let cancelled = false
    void api.playoffs
      .seeds(needRows)
      .then((rows) => {
        if (!cancelled) setSeedRows((s) => ({ ...s, [needRows]: rows }))
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [needRows, dataVersion])

  const built = toPreview !== null && preview?.owner === owner ? preview : null
  const reshaped = draft !== null && (!base || shapeChanged(base, draft))
  const previewView =
    built?.data && draft && previewFits(view, draft, built.data) ? built.data : null
  const shown = previewView ?? view
  const builtNow = built?.key === toPreview && built.error === null ? built.data : null
  const canSave = dirty && draft.name.trim() !== '' && (!reshaped || builtNow !== null)

  // --- online ---

  const { online, syncNow } = useOnline(
    openId,
    overview?.leagueId ?? null,
    `${dataVersion}|${changes}`,
    readAgain
  )
  const live = onPublished(online, openId)
  const follower = follows(online, openId)
  const offer = publishedOffer(
    online,
    view && { bracketId: view.bracket.id, revision: view.bracket.revision }
  )

  // --- challenge ---

  const challengeKey =
    openId !== null && revision !== null ? `${openId}|${revision}|${dataVersion}|${changes}` : null
  const wantChallenge = panel === 'challenge'
  useEffect(() => {
    if (!wantChallenge || challengeKey === null || openId === null) return
    let cancelled = false
    void api.playoffs
      .challenge(openId)
      .then((data) => {
        if (!cancelled) setChallenge({ key: challengeKey, data, error: null })
      })
      .catch((err) => {
        if (!cancelled) setChallenge({ key: challengeKey, data: null, error: errorMessage(err) })
      })
    return () => {
      cancelled = true
    }
  }, [wantChallenge, challengeKey, openId])
  // Stays up while it is read again, as long as it is this bracket's.
  const contest = challenge?.data?.bracketId === openId ? challenge.data : null
  const contestError = challenge?.key === challengeKey ? challenge.error : null
  const settings = contest?.settings ?? null
  // Picks name matches of one revision: a bracket changed meanwhile (by a sync) takes them away.
  const entryDraft =
    entryEdit && (revision === null || entryEdit.bracketRevision === revision) ? entryEdit : null
  const entry = entryDraft ?? contest?.entries.find((e) => e.id === entryId) ?? null
  const lostPicks =
    entryEdit && !entryDraft ? 'The bracket changed, so the picks you were making are gone.' : null
  const mine = live && isMyEntry(online, entry)
  const locked = lockedFor(contest?.lockedRounds ?? [], live ? online : null, mine ? entry : null)
  const open =
    view && settings && entry && mayEdit(online, openId, entry) && !readOnly
      ? openRounds(view.bracket, view.resolved, settings.mode, locked)
      : []

  // --- odds ---

  const oddsKey = oddsOn ? challengeKey : null
  useEffect(() => {
    if (oddsKey === null || openId === null) return
    let cancelled = false
    void api.playoffs
      .odds(openId)
      .then((data) => {
        if (!cancelled) setOdds({ key: oddsKey, data, error: null })
      })
      .catch((err) => {
        if (!cancelled) setOdds({ key: oddsKey, data: null, error: errorMessage(err) })
      })
    return () => {
      cancelled = true
    }
  }, [oddsKey, openId])

  useNoteContext(
    'bracket',
    view ? { label: view.bracket.name, data: { bracketId: view.bracket.id, matchId } } : null
  )

  // --- actions ---

  /** Runs a change, then reads everything again. False when it failed; the message is shown. */
  async function act(change: () => Promise<void>): Promise<boolean> {
    setBusy(true)
    setError(null)
    setNotice(null)
    setOnlineError(null)
    try {
      await change()
      return true
    } catch (err) {
      setError(errorMessage(err))
      return false
    } finally {
      // Also after a failure: a change of several steps may have done some of them.
      setChanges((c) => c + 1)
      setBusy(false)
    }
  }

  function show(id: string, next: BracketView | null = null): void {
    setPicked(id)
    if (next) setLoaded({ key: id, data: next, error: null })
    setDraft(null)
    setPreview(null)
    setEntryId(null)
    setEntryDraft(null)
    setProblems([])
    setMatchId(null)
    setSection('main')
    setConfirm(null)
  }

  /** Takes a deleted bracket off the switcher without waiting for the next overview. */
  function forget(id: string): void {
    setOverview(
      (o) =>
        o && {
          ...o,
          brackets: o.brackets.filter((b) => b.id !== id),
          defaultBracketId: o.defaultBracketId === id ? (sleeper?.id ?? null) : o.defaultBracketId
        }
    )
  }

  /** Asks first when leaving would lose unsaved work. */
  function unlessDirty(run: () => void): void {
    const untouched = isNew && draft && overview && sameDraft(draft, newDraft(overview))
    if ((dirty && !untouched) || entryDraft)
      setConfirm({
        text: entryDraft
          ? 'These picks are not saved.'
          : 'Your changes to this bracket are not saved.',
        action: 'Discard them',
        run
      })
    else run()
  }

  function openBracket(id: string): void {
    if (id === (isNew ? NEW_BRACKET : openId)) return
    unlessDirty(() => {
      show(id)
      if (id === NEW_BRACKET && overview) {
        setDraft(newDraft(overview))
        setPanel('customise')
      }
    })
  }

  function copyAndChange(): void {
    if (!summary || !view) return
    const name = summary.source === 'sleeper' ? 'Our playoffs' : `${view.bracket.name} (copy)`
    void act(async () => {
      const copy = await api.playoffs.copy(summary.id, name)
      show(copy.bracket.id, copy)
      setPanel('customise')
    })
  }

  function resetToSleeper(): void {
    if (!view || !sleeper) return
    const old = view.bracket
    setConfirm({
      text: `Replace “${old.name}” with a new copy of the Sleeper bracket?${
        summary?.hasChallenge ? ' Its challenge and picks go too.' : ''
      }`,
      action: 'Replace it',
      run: async () => {
        await act(async () => {
          const copy = await api.playoffs.copy(sleeper.id, old.name)
          if (old.official) await api.playoffs.setOfficial(copy.bracket.id)
          await api.playoffs.remove(old.id)
          forget(old.id)
          show(copy.bracket.id, copy)
        })
      }
    })
  }

  function saveDraft(): void {
    if (!draft) return
    if (isNew) {
      void act(async () => {
        const made = await api.playoffs.create({ ...draft, name: draft.name.trim() })
        show(made.bracket.id, made)
      })
      return
    }
    if (!view || !base) return
    const bracket = draftToBracket(view.bracket, draft, builtNow?.bracket ?? null)
    const run = async (): Promise<void> => {
      await act(async () => {
        const saved = await api.playoffs.save(bracket)
        setLoaded({ key: saved.bracket.id, data: saved, error: null })
        setDraft(null)
        setPreview(null)
      })
    }
    if (structuralChange(base, draft) && hasFinalRound(view.resolved))
      setConfirm({
        text: 'A round is already final. This changes results, and picks made so far no longer count.',
        action: 'Change it anyway',
        run
      })
    else void run()
  }

  function seedBy(rule: SeedRule): void {
    if (!editing) return
    setDraft({ ...editing, format: { ...editing.format, seedRule: rule } })
    if (rule === 'manual') return
    setError(null)
    void api.playoffs
      .seeds(rule)
      .then((rows) => {
        setSeedRows((s) => ({ ...s, [rule]: rows }))
        // Another rule, or another bracket, may have been chosen meanwhile.
        setDraft((d) => (d?.format.seedRule === rule ? applySeedRule(d, rule, rows) : d))
      })
      .catch((err) => {
        setError(errorMessage(err))
        setDraft((d) => d && { ...d, format: { ...d.format, seedRule: 'manual' } })
      })
  }

  function removeBracket(): void {
    if (!view) return
    const { id, name } = view.bracket
    setConfirm({
      text: `Delete “${name}”?${summary?.hasChallenge ? ' Its challenge and picks go too.' : ''}`,
      action: 'Delete it',
      run: async () => {
        await act(async () => {
          await api.playoffs.remove(id)
          forget(id)
          show('')
        })
      }
    })
  }

  const keepChallenge = (data: ChallengeView): void => {
    if (challengeKey !== null) setChallenge({ key: challengeKey, data, error: null })
  }

  const dropEntryDraft = (): void => {
    setEntryDraft(null)
    setProblems([])
  }

  function selectEntry(id: string | null): void {
    unlessDirty(() => {
      setConfirm(null)
      dropEntryDraft()
      setEntryId(id)
      setSection('main')
    })
  }

  function startEntry(next: ChallengeEntry): void {
    unlessDirty(() => {
      setConfirm(null)
      setProblems([])
      setEntryId(next.id)
      setEntryDraft(next)
      setSection('main')
    })
  }

  function saveEntry(): void {
    if (!entryDraft || openId === null) return
    if (mine) {
      void act(async () => {
        const result = await api.playoffs.online.entrySave(openId, entryDraft)
        if (!result.ok) return refuseEntry(result.error)
        setProblems([])
        setEntryDraft(null)
        // The service gave it its own id, if it is the first save.
        setEntryId((await api.playoffs.online.state(openId)).myEntryId)
        setNotice('Picks saved online. You can change them until they lock.')
      })
      return
    }
    void act(async () => {
      const result = await api.playoffs.entrySave(openId, entryDraft)
      keepChallenge(result.view)
      setProblems(result.problems)
      if (result.problems.length === 0) setEntryDraft(null)
    })
  }

  function refuseEntry({ code, message, problems: wrong }: OnlineError): void {
    setProblems(wrong && wrong.length > 0 ? wrong : [{ code, message }])
  }

  function lockEntry(): void {
    if (!view || !settings || !entry || openId === null || open.length === 0) return
    const rounds = sectionRounds(view.bracket, 'main')
    const full = settings.mode === 'full'
    const progress = pickProgress(view.bracket, view.resolved, open, entry)
    const guessDue = settings.tiebreak && (full || open.includes(rounds.length))
    setConfirm({
      text: lockQuestion(
        progress,
        guessDue && entry.tiebreakGuess === null,
        full ? 'your whole bracket' : `your picks for the ${titleOf(open[0]).toLowerCase()}`
      ),
      action: 'Lock them',
      run: async () => {
        await act(async () => {
          const result = await api.playoffs.online.entryLock(openId, open[0])
          if (result.ok) setNotice('Your picks are locked.')
          else refuseEntry(result.error)
        })
      }
    })
  }

  // --- online actions ---

  /** An online method: its refusal goes to the Online section, anything else is read again. */
  function call<T>(
    method: () => Promise<OnlineResult<T>>,
    then?: (result: { ok: true } & T) => void
  ): Promise<boolean> {
    return act(async () => {
      const result = await method()
      if (result.ok) then?.(result)
      else setOnlineError(result.error)
    })
  }

  function importPublished(joinCode?: string): void {
    unlessDirty(() => {
      setConfirm(null)
      void act(async () => {
        const result = await api.playoffs.online.importPublished(joinCode)
        if (result.ok) {
          show(result.bracketId)
          setNotice('The league’s bracket is here. It follows what the commissioner publishes.')
        } else if (state === 'ready') setOnlineError(result.error)
        // Without any bracket there is no panel to say it in.
        else setError(result.error.message)
      })
      setPanel('challenge')
    })
  }

  function publish(replaceEntries?: boolean): void {
    void act(async () => {
      const result = await api.playoffs.online.publish(replaceEntries)
      if (result.ok) setNotice('Published. Share the join code with the league.')
      else if (result.error.code === 'entries_exist' && !replaceEntries)
        setConfirm({
          text: `Another bracket is published and has picks. Publishing “${official?.name}” deletes them.`,
          action: 'Publish and delete them',
          run: () => publish(true)
        })
      else setOnlineError(result.error)
    })
  }

  const onlineActions: OnlineActions = {
    signInStart: () => void call(() => api.playoffs.online.signInStart()),
    signInCheck: () => {
      const name = online?.verification?.teamName
      void call(
        () => api.playoffs.online.signInCheck(),
        () => setNotice(`Signed in. Change your team name back${name ? ` to “${name}”` : ''}.`)
      )
    },
    joinClaim: (code) =>
      void call(
        () => api.playoffs.online.joinClaim(code),
        () => setNotice('Signed in.')
      ),
    findByCode: importPublished,
    signOut: () =>
      unlessDirty(() => {
        setConfirm(null)
        dropEntryDraft()
        void call(() => api.playoffs.online.signOut())
      }),
    publish: () => publish(),
    copy: (text, what) => void copyText(text, what),
    rotate: () =>
      setConfirm({
        text: 'Make a new join code? The old one stops working.',
        action: 'New code',
        run: async () => {
          await call(() => api.playoffs.online.settings({ rotateJoinCode: true }))
        }
      }),
    joinCodeOnly: (on) => void call(() => api.playoffs.online.settings({ joinCodeOnly: on })),
    undoClaim: ({ sleeperUserId, displayName }) =>
      setConfirm({
        text: `Sign ${displayName} out and delete their picks?`,
        action: 'Undo the claim',
        run: async () => {
          await call(() => api.playoffs.online.claimUndo(sleeperUserId))
        }
      }),
    deleteLeague: () =>
      setConfirm({
        text: 'Delete everything the online service holds about this league, every member’s picks included?',
        action: 'Delete it',
        run: async () => {
          await call(
            () => api.playoffs.online.leagueDelete(),
            () => setNotice('The league’s online data is deleted.')
          )
        }
      }),
    syncNow: () => void syncNow().catch((err) => setError(errorMessage(err)))
  }

  function removeEntry(target: ChallengeEntry): void {
    if (openId === null) return
    setConfirm({
      text: `Remove ${target.name} and their picks?`,
      action: 'Remove',
      run: async () => {
        await act(async () => {
          keepChallenge(await api.playoffs.entryRemove(openId, target.id))
          dropEntryDraft()
          setEntryId(null)
        })
      }
    })
  }

  function endChallenge(): void {
    if (openId === null) return
    setConfirm({
      text: 'End this challenge? Every entry and its picks are deleted.',
      action: 'End it',
      run: async () => {
        await act(async () => {
          await api.playoffs.challengeRemove(openId)
          setChallenge(null)
          dropEntryDraft()
          setEntryId(null)
        })
      }
    })
  }

  async function copyText(text: string, what: string): Promise<void> {
    setError(null)
    setNotice(null)
    try {
      await navigator.clipboard.writeText(text)
      setNotice(`${what} copied.`)
    } catch (err) {
      setError(errorMessage(err))
    }
  }

  async function copyCode(
    kind: SharePayload['kind'],
    what: string,
    entryToCopy?: string
  ): Promise<void> {
    if (openId === null) return
    setError(null)
    setNotice(null)
    try {
      const code = await (entryToCopy === undefined
        ? api.playoffs.exportCode(kind, openId)
        : api.playoffs.exportCode(kind, openId, entryToCopy))
      await navigator.clipboard.writeText(code)
      setNotice(`${what} copied. Paste it in the league chat.`)
    } catch (err) {
      setError(errorMessage(err))
    }
  }

  /**
   * The bracket takes the whole window while it is captured, at full size when that fits. Only
   * what the window shows can be captured, so a bracket larger than it still has to shrink.
   */
  async function saveImage(): Promise<void> {
    setError(null)
    setNotice(null)
    flushSync(() => setCapturing(true))
    const content = contentRef.current
    try {
      if (!content) return
      const room = { width: window.innerWidth, height: window.innerHeight }
      const full = content.getBoundingClientRect()
      const scale = imageScale(full, {
        width: room.width - 2 * IMAGE_MARGIN,
        height: room.height - 2 * IMAGE_MARGIN
      })
      if (scale < 1) content.style.zoom = String(scale)
      const size = (whole: number, used: number): number =>
        Math.min(whole, Math.ceil(used * scale) + 2 * IMAGE_MARGIN)
      const rect = {
        x: 0,
        y: 0,
        width: size(room.width, full.width),
        height: size(room.height, full.height)
      }
      const path = await captureWindow(async () => (await api.playoffs.saveImage(rect)) ?? '')
      if (path !== '')
        setNotice(
          scale < READABLE_SCALE
            ? `Saved to ${path}. For larger text, enlarge the window and save again.`
            : `Saved to ${path}`
        )
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      if (content) content.style.zoom = ''
      setCapturing(false)
    }
  }

  // --- drawing ---

  const teams = overview?.teams ?? []
  const me = teams.find((t) => t.isMe)?.rosterId ?? null
  const state = overview ? screenState(overview) : null
  const seed = view && !isNew ? mySeed(view.bracket, me) : null
  const winner = view && !isNew ? champion(view.resolved) : null
  const hasConsolation = shown ? sectionRounds(shown.bracket, 'consolation').length > 0 : false
  const section_ = hasConsolation ? section : 'main'
  const stored = view !== null && !isNew && !dirty
  const custom = view?.bracket.source === 'custom' && !isNew
  const kicker = [
    league,
    overview?.season,
    view && !isNew && overview
      ? currentRoundLabel(view.bracket, overview.nflWeek, overview.seasonComplete)
      : null
  ]
    .filter(Boolean)
    .join(' · ')
  const overlay: PicksOverlay | null =
    panel === 'challenge' && settings && entry && view && !dirty
      ? {
          entry,
          mode: settings.mode,
          open,
          problems,
          onPick: (id, team) => {
            setProblems([])
            setEntryDraft({
              ...entry,
              picks: applyPick(view.bracket, view.resolved, settings.mode, entry.picks, id, team)
            })
          },
          onToggle: (round, team, advance) => {
            setProblems([])
            setEntryDraft({
              ...entry,
              roundPicks: {
                ...entry.roundPicks,
                [round]: toggleRoundPick(entry.roundPicks[round] ?? [], team, advance)
              }
            })
          }
        }
      : null

  const official = known.find((b) => b.official) ?? null
  const titleOf = (round: number): string => {
    const rounds = view ? sectionRounds(view.bracket, 'main') : []
    const r = rounds.find((x) => x.index === round)
    return r ? roundTitle(r, rounds.length) : `Round ${round}`
  }
  const onlineNow = live && online ? syncLine(online) : null
  const onlinePanel = online?.configured ? (
    <div className="pt-6">
      <OnlinePanel
        online={online}
        error={onlineError}
        busy={busy}
        readOnly={readOnly}
        official={official?.name ?? null}
        mode={live ? (settings?.mode ?? null) : null}
        titleOf={titleOf}
        actions={onlineActions}
      />
    </div>
  ) : null
  // Where the next step is signing in, that comes before the leaderboard.
  const onlineFirst = online?.verification != null || (live && !online?.signedIn)

  const chips = shown && (custom || isNew) ? shown.changes : []
  const empty: Record<string, { title: string; text: string }> = {
    noLeague: {
      title: 'No league yet',
      text: 'Import your Sleeper league from Setup to see its playoffs.'
    },
    noPlayoffs: {
      title: 'No playoff settings',
      text: 'This league has no playoffs set up on Sleeper. You can still build your own bracket; it is scored from the points Sleeper reports.'
    },
    notPublished: {
      title: 'No bracket yet',
      text: 'Sleeper has not published this league’s bracket. You can build your own in the meantime.'
    }
  }

  const me_ = live && online?.signedIn ? online.me : null
  const hasMine = [...(contest?.entries ?? []), ...(contest?.staleEntries ?? [])].some((e) =>
    isMyEntry(online, e)
  )
  const startMine =
    me_ &&
    view &&
    settings &&
    !hasMine &&
    !mine &&
    openRounds(view.bracket, view.resolved, settings.mode, locked).length > 0
      ? () =>
          startEntry({
            ...newEntry(view.bracket, me_.displayName, globalThis.crypto.randomUUID()),
            sleeperUserId: me_.sleeperUserId
          })
      : null

  return (
    <>
      <Masthead
        kicker={kicker || 'Playoffs'}
        title="The Playoffs"
        below={
          overview &&
          state !== 'noLeague' &&
          (known.length > 0 || isNew) && (
            <div className="max-w-full overflow-x-auto">
              <ModeTabs
                tabs={bracketTabs(known, !readOnly)}
                value={isNew ? NEW_BRACKET : (openId ?? '')}
                onChange={openBracket}
              />
            </div>
          )
        }
        right={
          winner !== null ? (
            <div className="flex flex-col items-end gap-2">
              <span className="font-cond text-[13px] leading-none font-bold tracking-[0.14em] text-fg-3 uppercase">
                Champion
              </span>
              <span className="max-w-[320px] truncate font-cond text-[40px] leading-[0.9] font-extrabold uppercase">
                {teamName(teams, winner)}
              </span>
            </div>
          ) : (
            seed !== null && (
              <div className="flex shrink-0 items-center gap-2.5">
                <ScoreLabel top="Your seed" bottom={`of ${seed.of}`} />
                <div className="ed-numeral">{seed.seed}</div>
              </div>
            )
          )
        }
      />

      {confirm && (
        <ConfirmStrip
          confirm={confirm}
          busy={busy}
          onCancel={() => setConfirm(null)}
          onConfirm={() => {
            const { run } = confirm
            setConfirm(null)
            void run()
          }}
        />
      )}

      {offer && online?.published && !readOnly && declined !== online.published.publishedId && (
        <div
          role="region"
          aria-label="Published bracket"
          className="flex min-h-[52px] shrink-0 items-center justify-between gap-4 border-b border-line bg-me px-8 py-2"
        >
          <span className="font-cond text-[18px] leading-[1.05] font-extrabold uppercase">
            {offer === 'import'
              ? `Your league’s bracket is online: ${online.published.name}`
              : 'The commissioner has published a newer version of this bracket'}
          </span>
          <div className="flex gap-2">
            <Pill tone="quiet" onClick={() => setDeclined(online.published?.publishedId ?? null)}>
              Not now
            </Pill>
            <Pill tone="brand" disabled={busy} onClick={() => importPublished()}>
              {offer === 'import' ? 'Import it' : 'Update it'}
            </Pill>
          </div>
        </div>
      )}

      {state === 'ready' || isNew ? (
        <div className="flex shrink-0 flex-col border-b border-line px-8">
          <div className="flex min-h-[46px] items-center gap-2.5">
            {hasConsolation && (
              <div role="tablist" aria-label="Section" className="mr-2 flex gap-4">
                {(['main', 'consolation'] as const).map((s) => (
                  <button
                    key={s}
                    type="button"
                    role="tab"
                    aria-selected={section_ === s}
                    onClick={() => setSection(s)}
                    className={cn(
                      'ed-label cursor-pointer border-b-2 py-1.5',
                      section_ === s
                        ? 'border-brand text-fg'
                        : 'border-transparent text-fg-3 hover:text-fg'
                    )}
                  >
                    {s === 'main' ? 'Championship' : 'Consolation'}
                  </button>
                ))}
              </div>
            )}
            {shown?.projected && !isNew && (
              <ToneChip
                tone="warn"
                title="Sleeper has not published its bracket yet; this one follows the current standings"
                className="text-[12px] tracking-[0.1em]"
              >
                PROJECTED
              </ToneChip>
            )}
            {(dirty || isNew) && (
              <span className="flex items-center gap-1.5 font-cond text-[13px] leading-none font-bold tracking-[0.12em] text-brand-fg uppercase">
                <span className="size-[7px] rounded-full bg-brand" />
                {isNew ? 'Not saved yet' : 'Unsaved changes'}
              </span>
            )}
            {onlineNow && (
              <button
                type="button"
                title={onlineNow.text}
                onClick={() => setPanel('challenge')}
                className="flex shrink-0 cursor-pointer items-center gap-1.5 text-[12px] text-fg-2 hover:text-fg"
              >
                <span
                  className={cn(
                    'size-1.5 rounded-full',
                    !online?.signedIn
                      ? 'bg-fg-3'
                      : { good: 'bg-good', warn: 'bg-warn', bad: 'bg-bad' }[onlineNow.tone]
                  )}
                />
                {online?.signedIn ? onlineNow.short : 'Signed out'}
              </button>
            )}
            {error ? (
              <span role="alert" title={error} className="min-w-0 truncate text-bad">
                {error}
              </span>
            ) : (
              (notice ?? lostPicks) && (
                <span
                  role="status"
                  title={notice ?? lostPicks ?? undefined}
                  className="min-w-0 truncate text-fg-2"
                >
                  {notice ?? lostPicks}
                </span>
              )
            )}
            <div className="ml-auto flex shrink-0 items-center gap-2">
              <Pill
                pressed={oddsOn}
                disabled={!stored}
                title="Each team's chance to advance and win"
                onClick={() => setOddsOn((v) => !v)}
              >
                Odds
              </Pill>
              <Pill
                disabled={!stored}
                title="A code of this bracket and its challenge, for the league chat"
                onClick={() => void copyCode('bracket', 'Bracket code')}
              >
                Copy code
              </Pill>
              <Pill
                disabled={readOnly}
                onClick={() =>
                  unlessDirty(() => {
                    setConfirm(null)
                    setImporting(true)
                  })
                }
              >
                Import code
              </Pill>
              <Pill disabled={!shown || capturing} onClick={() => void saveImage()}>
                Save image
              </Pill>
            </div>
          </div>
          {((custom && sleeper && !readOnly && !follower) ||
            chips.length > 0 ||
            shown?.week18Warning) && (
            <div className="flex flex-wrap items-center gap-1.5 pb-2.5">
              {chips.length > 0 && (
                <span className="text-[12px] text-fg-3">Changed from Sleeper:</span>
              )}
              {chips.map((c) => (
                <ToneChip key={c} tone="neutral" className="text-[12.5px] tracking-[0.04em]">
                  {c}
                </ToneChip>
              ))}
              {shown?.week18Warning && (
                <span className="text-[12px] font-medium text-warn">{shown.week18Warning}</span>
              )}
              {custom && sleeper && !readOnly && !follower && (
                <Pill tone="quiet" disabled={busy} onClick={resetToSleeper}>
                  Reset to Sleeper
                </Pill>
              )}
            </div>
          )}
        </div>
      ) : (
        error && <div className="shrink-0 px-8 py-2.5 text-bad">{error}</div>
      )}

      {!overview && !error && <div className="ed-loading flex-1">Drawing the bracket…</div>}
      {!overview && error && <div className="flex-1" />}
      {state && state !== 'ready' && !isNew && (
        <div className="flex flex-1 flex-col items-center justify-center gap-3 px-8 text-center">
          <span className="font-cond text-[30px] leading-none font-extrabold uppercase">
            {empty[state].title}
          </span>
          <p className="max-w-[440px] text-[14px] leading-[1.4] text-fg-2">{empty[state].text}</p>
          {state !== 'noLeague' && !readOnly && (
            <div className="flex gap-2 pt-1">
              <Pill tone="brand" onClick={() => openBracket(NEW_BRACKET)}>
                New bracket
              </Pill>
              <Pill onClick={() => setImporting(true)}>Import code</Pill>
            </div>
          )}
        </div>
      )}

      {overview && (state === 'ready' || isNew) && (
        <div className="flex min-h-0 flex-1 pl-8">
          {oddsOn && stored && (
            <OddsList
              odds={odds?.key === oddsKey ? odds.data : null}
              error={odds?.key === oddsKey && odds.error !== null}
              bracket={view.bracket}
              teams={teams}
            />
          )}
          <div
            data-testid="bracket-area"
            className={cn(
              capturing
                ? 'fixed inset-0 z-[60] overflow-hidden bg-paper p-4'
                : 'min-w-0 flex-1 overflow-auto pr-7 pb-6',
              oddsOn && stored && !capturing && 'pl-5'
            )}
          >
            <div ref={contentRef} className={cn('w-max', !capturing && 'min-w-full')}>
              {capturing && (
                <div className="ed-kicker">
                  {[league, overview.season, view?.bracket.name].filter(Boolean).join(' · ')}
                </div>
              )}
              {viewError && <div className="py-16 text-center text-bad">{viewError}</div>}
              {!shown && !viewError && !(isNew && built?.error) && (
                <div className="ed-loading">Drawing the bracket…</div>
              )}
              {!shown && isNew && built?.error && (
                <div className="py-16 text-center text-fg-3">
                  These settings do not make a bracket yet.
                </div>
              )}
              {shown && (
                <BracketBoard
                  view={shown}
                  teams={teams}
                  section={section_}
                  selectedMatch={panel === 'match' && !capturing ? matchId : null}
                  onSelectMatch={(id) => {
                    setMatchId(id)
                    setPanel('match')
                  }}
                  picks={overlay}
                />
              )}
            </div>
          </div>
          <aside
            className={cn(
              'w-[380px] shrink-0 xl:w-[420px] overflow-auto border-l border-line pr-8 pb-6 pl-7',
              capturing && 'hidden'
            )}
          >
            <div
              role="tablist"
              aria-label="Panel"
              className="sticky top-0 z-[3] flex h-[38px] items-end gap-5 border-b-2 border-ink bg-paper"
            >
              {PANELS.map((p) => (
                <button
                  key={p.key}
                  type="button"
                  role="tab"
                  aria-selected={panel === p.key}
                  onClick={() => setPanel(p.key)}
                  className={cn(
                    'ed-label cursor-pointer border-b-[3px] pb-[7px] font-extrabold',
                    panel === p.key
                      ? 'border-brand text-fg'
                      : 'border-transparent text-fg-3 hover:text-fg'
                  )}
                >
                  {p.label}
                </button>
              ))}
            </div>
            {panel === 'match' &&
              (shown ? (
                <MatchPanel
                  view={shown}
                  matchId={matchId}
                  teams={teams}
                  saved={stored}
                  dataVersion={dataVersion + changes}
                  nflWeek={overview.nflWeek}
                  onOpenLineup={onOpenLineup}
                />
              ) : null)}
            {panel === 'customise' &&
              (readOnly ? (
                <p className="pt-5 text-fg-3">The season is over: its brackets are read only.</p>
              ) : follower && view ? (
                <div className="flex flex-col items-start gap-3 pt-5">
                  <p className="text-[13.5px] leading-[1.45] text-fg-2">
                    This is the league’s published bracket. It follows the commissioner’s, so it
                    cannot be changed here. To try something else, work on a copy.
                  </p>
                  {!online?.signedIn && (
                    <p className="text-[12.5px] leading-[1.4] text-fg-3">
                      Are you the commissioner? Sign in from the Challenge panel to change it.
                    </p>
                  )}
                  <div className="flex gap-2">
                    <Pill tone="brand" disabled={busy} onClick={copyAndChange}>
                      Copy
                    </Pill>
                    <Pill tone="quiet" disabled={busy} onClick={removeBracket}>
                      Remove from this computer
                    </Pill>
                  </div>
                </div>
              ) : editing ? (
                <CustomisePanel
                  draft={editing}
                  onDraft={setDraft}
                  teams={teams}
                  order={seedRows[editing.format.seedRule] ?? overview.standings}
                  onSeedRule={seedBy}
                  base={isNew ? null : view}
                  dirty={dirty}
                  error={reshaped && built?.key === toPreview ? (built?.error ?? null) : null}
                  note={
                    view && draft && !isNew
                      ? draftNote(view, draft, builtNow, summary?.hasChallenge ?? false)
                      : null
                  }
                  busy={busy}
                  canSave={canSave}
                  onSave={saveDraft}
                  onDiscard={() => {
                    setDraft(null)
                    setPreview(null)
                    if (isNew) show('')
                  }}
                  onOverride={(id, team, note) => {
                    if (openId === null) return
                    void act(async () => {
                      const next = await api.playoffs.setOverride(openId, id, team, note)
                      setLoaded({ key: openId, data: next, error: null })
                    })
                  }}
                  onOfficial={(on) => void act(() => api.playoffs.setOfficial(on ? openId : null))}
                  onRemove={removeBracket}
                />
              ) : (
                view && (
                  <div className="flex flex-col items-start gap-3 pt-5">
                    <p className="text-[13.5px] leading-[1.45] text-fg-2">
                      This is the bracket as Sleeper has it, read again on every sync. To change the
                      field, the format or the scoring, work on a copy.
                    </p>
                    <Pill tone="brand" disabled={busy} onClick={copyAndChange}>
                      Copy and change
                    </Pill>
                  </div>
                )
              ))}
            {panel === 'challenge' && onlineFirst && onlinePanel}
            {panel === 'challenge' &&
              (!stored ? (
                <p className="pt-5 text-fg-3">Save the bracket first to run a challenge on it.</p>
              ) : contest ? (
                <ChallengePanel
                  key={openId}
                  bracketView={view}
                  challenge={contest}
                  entry={entry}
                  dirty={entryDraft !== null}
                  problems={problems}
                  open={open}
                  guessOpen={settings !== null && tiebreakOpen(view.bracket, settings.mode, locked)}
                  busy={busy}
                  readOnly={readOnly}
                  follower={follower}
                  mayEdit={(e) => mayEdit(online, openId, e)}
                  shared={
                    !live || !entry || entry.house
                      ? null
                      : mine
                        ? 'mine'
                        : mayEdit(online, openId, entry)
                          ? null
                          : 'other'
                  }
                  onLock={mine && open.length > 0 ? lockEntry : null}
                  onMine={startMine}
                  addHint={live ? 'Guest (stays on this computer)' : 'Name'}
                  onSettings={(s) =>
                    act(async () => keepChallenge(await api.playoffs.challengeSave(s)))
                  }
                  onRemoveChallenge={endChallenge}
                  onSelect={selectEntry}
                  onAdd={(name) =>
                    startEntry(newEntry(view.bracket, name, globalThis.crypto.randomUUID()))
                  }
                  onRenew={(e) => startEntry(renewEntry(view.bracket, e))}
                  onGuess={(tiebreakGuess) => {
                    if (entry) setEntryDraft({ ...entry, tiebreakGuess })
                  }}
                  onSaveEntry={saveEntry}
                  onDiscardEntry={dropEntryDraft}
                  onRemoveEntry={removeEntry}
                  onCopyEntry={(e) => void copyCode('picks', `${e.name}’s pick code`, e.id)}
                  onCopyStandings={() => void copyCode('standings', 'Standings code')}
                />
              ) : contestError ? (
                <p className="pt-5 text-bad">{contestError}</p>
              ) : (
                <p className="ed-loading">Opening the challenge…</p>
              ))}
            {panel === 'challenge' && !onlineFirst && onlinePanel}
          </aside>
        </div>
      )}

      <EditionFooter
        legend={[
          { swatch: <Swatch className="bg-brand" />, label: 'Your path' },
          { swatch: <span className="text-[9px] text-good">◀</span>, label: 'Winner' },
          { swatch: <span className="font-cond italic">123</span>, label: 'Projected' }
        ]}
      >
        <span className="truncate">
          {readOnly
            ? 'The season is over: its brackets are read only.'
            : 'Scores come from Sleeper’s weekly points. Custom brackets are this app’s own: Sleeper shows its own matchups.'}
        </span>
      </EditionFooter>

      <ImportPanel
        open={importing}
        onClose={() => setImporting(false)}
        onImported={(kind, id) => {
          setImporting(false)
          show(id)
          setPanel(kind === 'bracket' ? 'match' : 'challenge')
          setNotice(
            kind === 'bracket'
              ? 'Bracket imported.'
              : kind === 'picks'
                ? 'Picks imported.'
                : 'Standings imported.'
          )
          setChanges((c) => c + 1)
        }}
      />
    </>
  )
}
