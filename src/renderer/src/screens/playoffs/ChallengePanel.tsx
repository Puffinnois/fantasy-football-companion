import { useState } from 'react'
import { SectionHead, ToneChip } from '@/components/edition'
import { boardRows, pickProgress, settingsDraft, type Mode } from '@/lib/playoffsPicks'
import { one, roundTitle, sectionRounds } from '@/lib/playoffsView'
import { cn } from '@/lib/utils'
import type { Bracket, ChallengeEntry, ChallengeSettings } from '@shared/playoffs'
import type { BracketView, ChallengeView, EntryProblemView } from '@shared/playoffsApi'
import { OnOff, Pill, Problems, Row, Segmented, Stepper, textInput } from './parts'

const MODES: { value: Mode; label: string; help: string }[] = [
  { value: 'full', label: 'Full bracket', help: 'Every pick is made before round 1.' },
  { value: 'byRound', label: 'Round by round', help: 'Picks are made before each round, for it.' }
]
const GRID = 'grid-cols-[26px_minmax(0,1fr)_40px_40px_44px_52px]'

function SetupForm({
  bracket,
  challenge,
  busy,
  onSave,
  onCancel
}: {
  bracket: Bracket
  challenge: ChallengeView
  busy: boolean
  onSave: (settings: ChallengeSettings) => void
  onCancel: (() => void) | null
}): React.JSX.Element {
  const [draft, setDraft] = useState(() => settingsDraft(bracket, challenge))
  const rounds = sectionRounds(bracket, 'main')
  const modes = MODES.filter((m) => challenge.allowedModes.includes(m.value))
  return (
    <section aria-label="Challenge settings">
      <SectionHead title={challenge.settings ? 'Settings' : 'Start a challenge'} />
      <p className="pt-2.5 text-[12.5px] leading-[1.4] text-fg-2">
        Everyone picks who goes through, and the leaderboard ranks them.
      </p>
      <Row label="Picks" help={modes.find((m) => m.value === draft.mode)?.help}>
        <Segmented
          label="Picks"
          options={modes}
          value={draft.mode}
          onChange={(mode) => setDraft({ ...draft, mode })}
        />
      </Row>
      {modes.length === 1 && draft.mode === 'byRound' && (
        <p className="border-b border-line py-2 text-[11.5px] leading-[1.3] text-fg-3">
          Later pairings are not known ahead here (points round or re-seeding), so picks go round by
          round.
        </p>
      )}
      {rounds.map((r, i) => (
        <Row
          key={r.index}
          label={`${r.index}. ${roundTitle(r, rounds.length)}`}
          help={r.kind === 'points' ? 'One point for each right team.' : 'Points for a right pick.'}
        >
          {r.kind === 'points' ? (
            <span className="pr-8 font-cond text-[22px] leading-none font-extrabold text-fg-3">
              1
            </span>
          ) : (
            <Stepper
              label={`Round ${r.index} points`}
              value={draft.roundPoints[i]}
              min={0}
              max={99}
              onChange={(v) =>
                setDraft({
                  ...draft,
                  roundPoints: draft.roundPoints.map((p, k) => (k === i ? v : p))
                })
              }
            />
          )}
        </Row>
      ))}
      <Row
        label="Upset bonus"
        help="Adds the seed difference when a lower seed was picked and won."
      >
        <OnOff
          label="Upset bonus"
          value={draft.upsetBonus}
          onChange={(upsetBonus) => setDraft({ ...draft, upsetBonus })}
        />
      </Row>
      <Row label="Tiebreak" help="Guess the combined score of the final; the closest wins.">
        <OnOff
          label="Tiebreak"
          value={draft.tiebreak}
          onChange={(tiebreak) => setDraft({ ...draft, tiebreak })}
        />
      </Row>
      <div className="flex gap-2 pt-3">
        <Pill tone="brand" disabled={busy} onClick={() => onSave(draft)}>
          {challenge.settings ? 'Save settings' : 'Start the challenge'}
        </Pill>
        {onCancel && (
          <Pill tone="quiet" onClick={onCancel}>
            Cancel
          </Pill>
        )}
      </div>
    </section>
  )
}

function GuessInput({
  value,
  disabled,
  onChange
}: {
  value: number | null
  disabled: boolean
  onChange: (v: number | null) => void
}): React.JSX.Element {
  const [text, setText] = useState(value === null ? '' : String(value))
  return (
    <input
      type="text"
      inputMode="decimal"
      aria-label="Tiebreak guess"
      placeholder="e.g. 245.5"
      value={text}
      disabled={disabled}
      onChange={(e) => {
        const raw = e.target.value
        setText(raw)
        const v = Number(raw)
        if (raw.trim() === '') onChange(null)
        else if (Number.isFinite(v) && v >= 0) onChange(v)
      }}
      className={cn(textInput, 'w-24 text-right font-mono disabled:opacity-60')}
    />
  )
}

function EntryCard({
  entry,
  bracketView,
  settings,
  open,
  guessOpen,
  dirty,
  problems,
  busy,
  editable,
  shared,
  onLock,
  onGuess,
  onSave,
  onDiscard,
  onCopy,
  onRemove,
  onClose
}: {
  entry: ChallengeEntry
  bracketView: BracketView
  settings: ChallengeSettings
  open: number[]
  guessOpen: boolean
  dirty: boolean
  problems: EntryProblemView[]
  busy: boolean
  editable: boolean
  /** On the online service: whose it is, for what can be done with it and what can be seen. */
  shared: 'mine' | 'other' | null
  /** Locks the open rounds online; null when there is nothing to lock. */
  onLock: (() => void) | null
  onGuess: (v: number | null) => void
  onSave: () => void
  onDiscard: () => void
  onCopy: () => void
  onRemove: () => void
  onClose: () => void
}): React.JSX.Element {
  const { bracket, resolved } = bracketView
  const progress = pickProgress(bracket, resolved, open, entry)
  const rounds = sectionRounds(bracket, 'main')
  const openNames = rounds
    .filter((r) => open.includes(r.index))
    .map((r) => roundTitle(r, rounds.length))
  return (
    <section
      aria-label={`Picks of ${entry.name}`}
      className="flex flex-col gap-3 border border-ink bg-panel p-3.5"
    >
      <div className="flex items-center justify-between gap-2">
        <span className="min-w-0 truncate font-cond text-[22px] leading-none font-extrabold uppercase">
          {entry.name}
        </span>
        <Pill tone="quiet" onClick={onClose}>
          Close
        </Pill>
      </div>
      <p className="text-[12.5px] leading-[1.35] text-fg-2">
        {!editable
          ? shared === 'other'
            ? 'Picks of locked rounds are shown on the bracket. The rest stay hidden until their round locks.'
            : 'These picks are shown on the bracket.'
          : open.length === 0
            ? 'No round is open for picks now. Earlier picks are shown on the bracket.'
            : `Click teams on the bracket to pick who goes through. ${progress.made} of ${progress.of} made${
                settings.mode === 'byRound' ? ` for the ${openNames.join(', ').toLowerCase()}` : ''
              }.`}
      </p>
      {entry.lateAccepted && (
        <span>
          <ToneChip tone="warn" className="text-[11px] tracking-[0.06em]">
            Accepted late
          </ToneChip>
        </span>
      )}
      {settings.tiebreak && (
        <label className="flex items-center justify-between gap-3 text-[12.5px] text-fg-2">
          Combined score of the final
          <GuessInput
            // Discarding starts the text over from the stored guess.
            key={`${entry.id}|${dirty}`}
            value={entry.tiebreakGuess}
            disabled={!editable || !guessOpen}
            onChange={onGuess}
          />
        </label>
      )}
      <Problems messages={[...new Set(problems.map((p) => p.message))]} />
      <div className="flex flex-wrap gap-2">
        {dirty ? (
          <>
            <Pill tone="brand" disabled={busy} onClick={onSave}>
              {shared === 'mine' ? 'Save online' : 'Save picks'}
            </Pill>
            <Pill tone="quiet" disabled={busy} onClick={onDiscard}>
              Discard
            </Pill>
          </>
        ) : (
          <>
            {onLock && (
              <Pill
                tone="brand"
                disabled={busy}
                onClick={onLock}
                title="Nobody can change them after that, you included"
              >
                Lock picks
              </Pill>
            )}
            {!entry.house && shared !== 'other' && (
              <Pill onClick={onCopy} title="A pick code for the commissioner">
                Copy pick code
              </Pill>
            )}
            {editable && shared === null && (
              <Pill tone="quiet" disabled={busy} onClick={onRemove} className="text-bad">
                Remove
              </Pill>
            )}
          </>
        )}
      </div>
    </section>
  )
}

/** Spec §6 and §9.1: set the challenge up, rank the entries, make and read picks. */
export function ChallengePanel({
  bracketView,
  challenge,
  entry,
  dirty,
  problems,
  open,
  guessOpen,
  busy,
  readOnly,
  follower = false,
  mayEdit = () => true,
  shared = null,
  onLock = null,
  onMine = null,
  addHint = 'Name',
  onSettings,
  onRemoveChallenge,
  onSelect,
  onAdd,
  onRenew,
  onGuess,
  onSaveEntry,
  onDiscardEntry,
  onRemoveEntry,
  onCopyEntry,
  onCopyStandings
}: {
  bracketView: BracketView
  challenge: ChallengeView
  /** The entry on the bracket, with its unsaved picks. */
  entry: ChallengeEntry | null
  dirty: boolean
  problems: EntryProblemView[]
  open: number[]
  guessOpen: boolean
  busy: boolean
  readOnly: boolean
  /** An imported published bracket: the commissioner's challenge, not to be changed here. */
  follower?: boolean
  mayEdit?: (entry: ChallengeEntry) => boolean
  shared?: 'mine' | 'other' | null
  onLock?: (() => void) | null
  /** Starts my own entry on the published bracket; null when signed out or it exists. */
  onMine?: (() => void) | null
  addHint?: string
  onSettings: (settings: ChallengeSettings) => Promise<boolean>
  onRemoveChallenge: () => void
  onSelect: (entryId: string | null) => void
  onAdd: (name: string) => void
  onRenew: (entry: ChallengeEntry) => void
  onGuess: (v: number | null) => void
  onSaveEntry: () => void
  onDiscardEntry: () => void
  onRemoveEntry: (entry: ChallengeEntry) => void
  onCopyEntry: (entry: ChallengeEntry) => void
  onCopyStandings: () => void
}): React.JSX.Element {
  const [editing, setEditing] = useState(false)
  const [name, setName] = useState('')
  const { settings } = challenge
  const { bracket } = bracketView

  if (!settings || editing) {
    if (readOnly) return <p className="pt-5 text-fg-3">This bracket had no challenge.</p>
    if (follower)
      return (
        <p className="pt-5 text-fg-3">
          The commissioner has not started a challenge on this bracket.
        </p>
      )
    return (
      <div className="pt-5">
        <SetupForm
          bracket={bracket}
          challenge={challenge}
          busy={busy}
          onCancel={settings ? () => setEditing(false) : null}
          onSave={(s) => {
            void onSettings(s).then((ok) => {
              if (ok) setEditing(false)
            })
          }}
        />
      </div>
    )
  }

  const rows = boardRows(challenge)
  const rounds = sectionRounds(bracket, 'main')
  const locked = rounds.filter((r) => challenge.lockedRounds.includes(r.index))
  const add = (): void => {
    if (name.trim() === '') return
    onAdd(name)
    setName('')
  }
  return (
    <div className="flex flex-col gap-6 pt-5">
      {entry && (
        <EntryCard
          entry={entry}
          bracketView={bracketView}
          settings={settings}
          open={open}
          guessOpen={guessOpen}
          dirty={dirty}
          problems={problems}
          busy={busy}
          editable={!entry.house && !readOnly && mayEdit(entry)}
          shared={shared}
          onLock={onLock}
          onGuess={onGuess}
          onSave={onSaveEntry}
          onDiscard={onDiscardEntry}
          onCopy={() => onCopyEntry(entry)}
          onRemove={() => onRemoveEntry(entry)}
          onClose={() => onSelect(null)}
        />
      )}
      <section aria-label="Leaderboard">
        <SectionHead title="Leaderboard" note="Select a name to see the picks" />
        <div
          className={cn(
            'grid h-[28px] items-end gap-x-1.5 border-b border-line pb-1.5 font-cond text-[11.5px] leading-none font-bold tracking-[0.08em] text-fg-3 uppercase',
            GRID
          )}
        >
          <span>#</span>
          <span>Name</span>
          <span className="text-right">Pts</span>
          <span className="text-right" title="Correct picks">
            Right
          </span>
          <span className="text-right" title="The most points still possible">
            Max
          </span>
          <span className="text-right" title="Guess for the final's combined score">
            Tie
          </span>
        </div>
        {rows.length === 0 && <p className="py-3 text-fg-3">No entries yet.</p>}
        {rows.map(({ row }) => (
          <button
            key={row.entryId}
            type="button"
            aria-pressed={entry?.id === row.entryId}
            onClick={() => onSelect(entry?.id === row.entryId ? null : row.entryId)}
            className={cn(
              'grid h-[36px] w-full cursor-pointer items-center gap-x-1.5 border-b border-line text-left hover:bg-hover',
              GRID,
              entry?.id === row.entryId && 'bg-panel-2'
            )}
          >
            <span className="font-cond text-[19px] leading-none font-extrabold">
              {row.rank ?? '–'}
            </span>
            <span className="flex min-w-0 items-center gap-1.5">
              <span
                className={cn(
                  'truncate text-[13.5px] leading-[1.1]',
                  row.house ? 'text-fg-2 italic' : 'font-semibold'
                )}
              >
                {row.name}
              </span>
              {row.house && (
                <ToneChip
                  tone="neutral"
                  title="The app's favourites, for comparison. Not ranked."
                  className="text-[10px] tracking-[0.1em]"
                >
                  HOUSE
                </ToneChip>
              )}
            </span>
            <span className="text-right font-cond text-[19px] leading-none font-extrabold">
              {row.points}
            </span>
            <span className="text-right text-[12.5px] text-fg-2">{row.correct}</span>
            <span className="text-right text-[12.5px] text-fg-2">{row.possible}</span>
            <span
              className="text-right text-[12px] text-fg-3"
              title={row.tiebreakDiff === null ? undefined : `Off by ${one(row.tiebreakDiff)}`}
            >
              {row.tiebreakGuess === null ? '—' : one(row.tiebreakGuess)}
            </span>
          </button>
        ))}
        {challenge.staleEntries.map((e) => (
          <div
            key={e.id}
            className="flex h-[36px] items-center justify-between gap-2 border-b border-line"
          >
            <span className="min-w-0 truncate pl-8 text-[13.5px] text-fg-3">{e.name}</span>
            <span className="flex shrink-0 items-center gap-1">
              <ToneChip
                tone="warn"
                title="The bracket changed after these picks were made"
                className="text-[11px] tracking-[0.06em]"
              >
                Needs new picks
              </ToneChip>
              {!readOnly && mayEdit(e) && (
                <>
                  <Pill tone="quiet" label={`Pick again: ${e.name}`} onClick={() => onRenew(e)}>
                    Pick
                  </Pill>
                  <Pill
                    tone="quiet"
                    label={`Remove ${e.name}`}
                    disabled={busy}
                    onClick={() => onRemoveEntry(e)}
                  >
                    ×
                  </Pill>
                </>
              )}
            </span>
          </div>
        ))}
        {onMine && !readOnly && (
          <Pill tone="brand" onClick={onMine} className="mt-3">
            Make my picks
          </Pill>
        )}
        {!readOnly && !follower && (
          <div className="flex gap-2 pt-3">
            <input
              type="text"
              aria-label="New entry name"
              placeholder={addHint}
              maxLength={60}
              value={name}
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && add()}
              className={cn(textInput, 'flex-1')}
            />
            <Pill disabled={name.trim() === ''} onClick={add}>
              Add entry
            </Pill>
          </div>
        )}
      </section>
      <section aria-label="Rules">
        <SectionHead title="How it scores" />
        <p className="pt-2.5 text-[12.5px] leading-[1.5] text-fg-2">
          {MODES.find((m) => m.value === settings.mode)?.label}.{' '}
          {rounds
            .map(
              (r, i) =>
                `${roundTitle(r, rounds.length)}: ${
                  r.kind === 'points' ? '1 a team' : settings.roundPoints[i]
                }`
            )
            .join(' · ')}
          .{settings.upsetBonus && ' Upsets add the seed difference.'}
          {settings.tiebreak && ' Ties go to the closest guess of the final’s combined score.'}
        </p>
        {locked.length > 0 && (
          <p className="pt-1.5 text-[12.5px] text-fg-3">
            Locked: {locked.map((r) => roundTitle(r, rounds.length)).join(', ')}.
          </p>
        )}
        <div className="flex flex-wrap gap-2 pt-3">
          <Pill onClick={onCopyStandings} title="So members can see the leaderboard">
            Copy standings
          </Pill>
          {!readOnly && !follower && (
            <>
              <Pill onClick={() => setEditing(true)}>Edit settings</Pill>
              <Pill tone="quiet" disabled={busy} onClick={onRemoveChallenge} className="text-bad">
                End challenge
              </Pill>
            </>
          )}
        </div>
      </section>
    </div>
  )
}
