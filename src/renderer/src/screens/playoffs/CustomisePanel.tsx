import { useState } from 'react'
import { ChevronDown, ChevronUp, GripVertical, X } from 'lucide-react'
import { MeChip, SectionHead } from '@/components/edition'
import {
  moveTeam,
  planRounds,
  resizeField,
  setAdvance,
  setField,
  setRoundKind,
  setWeeks,
  type Draft
} from '@/lib/playoffsDraft'
import {
  LINEUP_RULES,
  roundTitle,
  SEED_RULES,
  sideNumber,
  teamName,
  TIEBREAKERS,
  weeksLabel
} from '@/lib/playoffsView'
import { cn } from '@/lib/utils'
import type {
  BracketScoring,
  ResolvedMatch,
  ScoringPreset,
  SeedRule,
  StandingRow,
  Tiebreaker
} from '@shared/playoffs'
import type { BracketView, PlayoffsTeam } from '@shared/playoffsApi'
import { OnOff, Pill, Row, Segmented, Stepper, textInput } from './parts'

const LAST_WEEK = 18
const select =
  'h-[30px] cursor-pointer rounded-[3px] border border-line bg-panel px-2 text-[13px] font-medium text-fg outline-none focus:border-ink'

type ScoringKey = 'league' | 'rules' | ScoringPreset
const SCORINGS: { value: ScoringKey; label: string }[] = [
  { value: 'league', label: 'League scoring (Sleeper)' },
  { value: 'rules', label: 'The app’s Rules' },
  { value: 'ppr', label: 'PPR' },
  { value: 'half', label: 'Half-PPR' },
  { value: 'standard', label: 'Standard' }
]
const scoringKey = (s: BracketScoring): ScoringKey => (s.kind === 'preset' ? s.preset : s.kind)
const scoringOf = (k: ScoringKey): BracketScoring =>
  k === 'league' || k === 'rules' ? { kind: k } : { kind: 'preset', preset: k }

interface SectionProps {
  draft: Draft
  onDraft: (draft: Draft) => void
}

function FieldSection({
  draft,
  onDraft,
  teams,
  order,
  onSeedRule
}: SectionProps & {
  teams: PlayoffsTeam[]
  order: StandingRow[]
  onSeedRule: (rule: SeedRule) => void
}): React.JSX.Element {
  const [dragged, setDragged] = useState<number | null>(null)
  const [over, setOver] = useState<number | null>(null)
  const ids = draft.rosterIds
  const out = teams.filter((t) => !ids.includes(t.rosterId))
  const move = (from: number, to: number): void => onDraft(setField(draft, moveTeam(ids, from, to)))
  const icon =
    'flex size-6 cursor-pointer items-center justify-center rounded-full text-fg-3 hover:bg-hover hover:text-fg disabled:cursor-default disabled:opacity-25'
  return (
    <section aria-label="Field">
      <SectionHead title="Field" note="Drag to reorder" />
      <Row label="Teams">
        <Stepper
          label="Teams in the field"
          value={ids.length}
          min={2}
          max={teams.length}
          onChange={(n) => onDraft(resizeField(draft, n, order))}
        />
      </Row>
      <Row label="Seeded by">
        <select
          aria-label="Seeded by"
          value={draft.format.seedRule}
          onChange={(e) => onSeedRule(e.target.value as SeedRule)}
          className={select}
        >
          {SEED_RULES.map((r) => (
            <option key={r.value} value={r.value}>
              {r.label}
            </option>
          ))}
        </select>
      </Row>
      <ol aria-label="Seeds">
        {ids.map((id, i) => {
          const name = teamName(teams, id) ?? ''
          const isMe = teams.some((t) => t.rosterId === id && t.isMe)
          return (
            <li
              key={id}
              draggable
              onDragStart={(e) => {
                setDragged(i)
                e.dataTransfer.effectAllowed = 'move'
              }}
              onDragOver={(e) => {
                e.preventDefault()
                setOver(i)
              }}
              onDragEnd={() => {
                setDragged(null)
                setOver(null)
              }}
              onDrop={(e) => {
                e.preventDefault()
                if (dragged !== null) move(dragged, i)
                setDragged(null)
                setOver(null)
              }}
              className={cn(
                'flex h-8 items-center gap-1.5 border-b border-line',
                isMe && 'bg-me',
                dragged === i && 'opacity-40',
                dragged !== null && over === i && dragged !== i && 'shadow-[0_0_0_2px_var(--brand)]'
              )}
            >
              <GripVertical className="size-3.5 shrink-0 cursor-grab text-fg-3" />
              <span className="w-6 shrink-0 text-right font-cond text-[17px] leading-none font-extrabold">
                {i + 1}
              </span>
              <span className="min-w-0 flex-1 truncate pl-1 text-[13px] font-semibold">{name}</span>
              {isMe && <MeChip className="px-1 py-[2px] text-[10px]">YOU</MeChip>}
              <button
                type="button"
                aria-label={`Move ${name} up`}
                disabled={i === 0}
                onClick={() => move(i, i - 1)}
                className={icon}
              >
                <ChevronUp className="size-4" />
              </button>
              <button
                type="button"
                aria-label={`Move ${name} down`}
                disabled={i === ids.length - 1}
                onClick={() => move(i, i + 1)}
                className={icon}
              >
                <ChevronDown className="size-4" />
              </button>
              <button
                type="button"
                aria-label={`Remove ${name}`}
                disabled={ids.length <= 2}
                onClick={() =>
                  onDraft(
                    setField(
                      draft,
                      ids.filter((x) => x !== id)
                    )
                  )
                }
                className={icon}
              >
                <X className="size-3.5" />
              </button>
            </li>
          )
        })}
      </ol>
      {out.length > 0 && (
        <select
          aria-label="Add a team"
          value=""
          onChange={(e) => onDraft(setField(draft, [...ids, Number(e.target.value)]))}
          className="mt-2.5 h-8 w-full cursor-pointer rounded-full border-[1.5px] border-dashed border-line bg-transparent px-3 font-cond text-[14px] leading-none font-bold tracking-[0.06em] text-fg-2 uppercase outline-none hover:border-ink"
        >
          <option value="" disabled>
            + Add a team
          </option>
          {out.map((t) => (
            <option key={t.rosterId} value={t.rosterId}>
              {t.name}
            </option>
          ))}
        </select>
      )}
    </section>
  )
}

function FormatSection({ draft, onDraft }: SectionProps): React.JSX.Element {
  const rounds = planRounds(draft.rosterIds.length, draft.pointsRounds ?? {})
  const starts = rounds.map(
    (_, i) => draft.startWeek + draft.weeksPerRound.slice(0, i).reduce((sum, w) => sum + w, 0)
  )
  return (
    <section aria-label="Format">
      <SectionHead title="Format" />
      <Row label="Starts in week">
        <Stepper
          label="Start week"
          value={draft.startWeek}
          min={1}
          max={LAST_WEEK}
          onChange={(startWeek) => onDraft({ ...draft, startWeek })}
        />
      </Row>
      {rounds.map((r, i) => {
        const points = r.advance !== undefined
        const title = roundTitle({ index: r.index, kind: points ? 'points' : 'h2h' }, rounds.length)
        const count = draft.weeksPerRound[i] ?? 1
        return (
          <div
            key={r.index}
            role="group"
            aria-label={`Round ${r.index}`}
            className="flex flex-col gap-2 border-b border-line py-2.5"
          >
            <div className="flex items-baseline justify-between gap-2">
              <span className="font-cond text-[14.5px] leading-none font-extrabold tracking-[0.08em] uppercase">
                {r.index}. {title}
              </span>
              <span className="text-[11.5px] leading-none text-fg-3">
                {r.teams} teams → {r.left} ·{' '}
                {weeksLabel(Array.from({ length: count }, (_, k) => starts[i] + k))}
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Segmented
                label={`Round ${r.index} kind`}
                value={points ? 'points' : 'h2h'}
                disabled={r.teams <= 2}
                options={[
                  { value: 'h2h', label: 'Matchups' },
                  { value: 'points', label: 'Points', title: 'The top scorers go through' }
                ]}
                onChange={(kind) => onDraft(setRoundKind(draft, r.index, kind))}
              />
              <Segmented
                label={`Round ${r.index} weeks`}
                value={count}
                options={[
                  { value: 1, label: '1 week' },
                  { value: 2, label: '2 weeks' }
                ]}
                onChange={(w) => onDraft(setWeeks(draft, r.index, w))}
              />
            </div>
            {points && (
              <div className="flex items-center justify-between gap-2 text-[12.5px] text-fg-2">
                <span>Top scorers who go through</span>
                <Stepper
                  label={`Round ${r.index} advance`}
                  value={r.advance ?? 2}
                  min={2}
                  max={Math.max(2, r.teams - 1)}
                  onChange={(n) => onDraft(setAdvance(draft, r.index, n))}
                />
              </div>
            )}
          </div>
        )
      })}
      <Row label="Third place" help="The semi-final losers play once more.">
        <OnOff
          label="Third place"
          value={draft.thirdPlace}
          onChange={(thirdPlace) => onDraft({ ...draft, thirdPlace })}
        />
      </Row>
      <Row label="Consolation">
        <select
          aria-label="Consolation"
          value={draft.consolation}
          onChange={(e) =>
            onDraft({ ...draft, consolation: e.target.value as Draft['consolation'] })
          }
          className={select}
        >
          <option value="none">None</option>
          <option value="firstRoundLosers">First-round losers</option>
          <option value="leftOut">Teams left out</option>
        </select>
      </Row>
      <Row label="Re-seed" help="After each round, best seed left against the worst.">
        <OnOff
          label="Re-seed"
          value={draft.format.reseed}
          onChange={(reseed) => onDraft({ ...draft, format: { ...draft.format, reseed } })}
        />
      </Row>
    </section>
  )
}

function ScoringSection({ draft, onDraft }: SectionProps): React.JSX.Element {
  const { format } = draft
  const set = (patch: Partial<Draft['format']>): void =>
    onDraft({ ...draft, format: { ...format, ...patch } })
  const toggle = (t: Tiebreaker): void =>
    set({
      tiebreakers: format.tiebreakers.includes(t)
        ? format.tiebreakers.filter((x) => x !== t)
        : [...format.tiebreakers, t]
    })
  return (
    <section aria-label="Scoring">
      <SectionHead title="Scoring" />
      <Row label="Scoring">
        <select
          aria-label="Scoring rules"
          value={scoringKey(format.scoring)}
          onChange={(e) => set({ scoring: scoringOf(e.target.value as ScoringKey) })}
          className={select}
        >
          {SCORINGS.map((s) => (
            <option key={s.value} value={s.value}>
              {s.label}
            </option>
          ))}
        </select>
      </Row>
      <Row label="Lineup" help={LINEUP_RULES.find((r) => r.value === format.lineup)?.help}>
        <select
          aria-label="Lineup rule"
          value={format.lineup}
          onChange={(e) => set({ lineup: e.target.value as Draft['format']['lineup'] })}
          className={select}
        >
          {LINEUP_RULES.map((r) => (
            <option key={r.value} value={r.value}>
              {r.label}
            </option>
          ))}
        </select>
      </Row>
      <Row label="Seed bonus" help="Points a round to the higher seed.">
        <Stepper
          label="Seed bonus"
          value={format.seedBonus}
          min={0}
          max={50}
          onChange={(seedBonus) => set({ seedBonus })}
        />
      </Row>
      <div className="flex flex-col gap-2 border-b border-line py-2.5">
        <span className="font-cond text-[14.5px] leading-none font-extrabold tracking-[0.08em] uppercase">
          Tiebreakers
        </span>
        <div className="flex flex-wrap gap-1.5">
          {TIEBREAKERS.map((t) => {
            const at = format.tiebreakers.indexOf(t.value)
            return (
              <Pill
                key={t.value}
                pressed={at !== -1}
                label={t.label}
                onClick={() => toggle(t.value)}
              >
                {at !== -1 && <span className="opacity-60">{at + 1}</span>}
                {t.label}
              </Pill>
            )
          })}
        </div>
        <span className="text-[11.5px] leading-[1.25] text-fg-3">
          Tried in the order you turn them on. The higher seed settles what is left.
        </span>
      </div>
    </section>
  )
}

function ResultRow({
  match,
  teams,
  disabled,
  onOverride
}: {
  match: ResolvedMatch
  teams: PlayoffsTeam[]
  disabled: boolean
  onOverride: (winner: number | null, note: string) => void
}): React.JSX.Element {
  const overridden = match.decidedBy === 'override'
  const [note, setNote] = useState(match.overrideNote ?? '')
  const names = [match.a, match.b].map((s) => teamName(teams, s.rosterId) ?? '')
  return (
    <div
      role="group"
      aria-label={`Result: ${names.join(' v ')}`}
      className="flex flex-col gap-2 border-b border-line py-2.5"
    >
      {[match.a, match.b].map((s, i) => {
        const won = match.winner !== null && match.winner === s.rosterId
        return (
          <div key={s.rosterId} className="flex items-center gap-2">
            <span
              className={cn(
                'min-w-0 flex-1 truncate text-[13px]',
                won ? 'font-bold' : 'font-medium text-fg-2'
              )}
            >
              {names[i]}
            </span>
            <span className="font-cond text-[16px] leading-none font-extrabold text-fg-2">
              {sideNumber(s, match.state).text}
            </span>
            <Pill
              disabled={
                disabled || (overridden && won && note.trim() === (match.overrideNote ?? ''))
              }
              pressed={overridden && won}
              label={`${names[i]} wins`}
              onClick={() => onOverride(s.rosterId, note.trim())}
              className="h-6 px-2.5 text-[12px]"
            >
              Wins
            </Pill>
          </div>
        )
      })}
      <div className="flex items-center gap-2">
        <input
          type="text"
          aria-label={`Note: ${names.join(' v ')}`}
          value={note}
          disabled={disabled}
          placeholder="Why (shown on the match)"
          onChange={(e) => setNote(e.target.value)}
          className={cn(textInput, 'h-7 flex-1 text-[12px]')}
        />
        {overridden && (
          <Pill
            tone="quiet"
            disabled={disabled}
            onClick={() => {
              setNote('')
              onOverride(null, '')
            }}
          >
            Remove
          </Pill>
        )}
      </div>
    </div>
  )
}

/** Spec §9.3: Field, Format, Scoring, Results. Edits a draft; the screen previews and saves it. */
export function CustomisePanel({
  draft,
  onDraft,
  teams,
  order,
  onSeedRule,
  base,
  dirty,
  error,
  note,
  busy,
  canSave,
  onSave,
  onDiscard,
  onOverride,
  onOfficial,
  onRemove
}: SectionProps & {
  teams: PlayoffsTeam[]
  /** The league's teams under the draft's seed rule, for a larger field. */
  order: StandingRow[]
  onSeedRule: (rule: SeedRule) => void
  /** The stored bracket; null for a new one. */
  base: BracketView | null
  dirty: boolean
  /** Why the draft makes no bracket, in the generator's words. */
  error: string | null
  note: string | null
  busy: boolean
  canSave: boolean
  onSave: () => void
  onDiscard: () => void
  onOverride: (matchId: string, winner: number | null, note: string) => void
  onOfficial: (official: boolean) => void
  onRemove: () => void
}): React.JSX.Element {
  const playable = (base?.resolved.matches ?? []).filter(
    (m) => m.a.rosterId !== null && m.b.rosterId !== null
  )
  return (
    <div className="flex flex-col gap-6 pt-4">
      <div className="sticky top-[38px] z-[2] -mt-4 flex flex-col gap-2 border-b border-line bg-paper py-3">
        <div className="flex items-center gap-2">
          <input
            type="text"
            aria-label="Bracket name"
            value={draft.name}
            maxLength={60}
            onChange={(e) => onDraft({ ...draft, name: e.target.value })}
            className={cn(textInput, 'flex-1 font-semibold')}
          />
          {(dirty || !base) && (
            <Pill tone="quiet" disabled={busy} onClick={onDiscard}>
              {base ? 'Discard' : 'Cancel'}
            </Pill>
          )}
          <Pill tone="brand" disabled={busy || !canSave} onClick={onSave}>
            {busy ? 'Saving…' : base && !dirty ? 'Saved' : 'Save'}
          </Pill>
        </div>
        {error && (
          <p role="alert" className="text-[12.5px] leading-[1.35] font-medium text-bad">
            {error}
          </p>
        )}
        {note && <p className="text-[12px] leading-[1.35] text-fg-3">{note}</p>}
      </div>
      <FieldSection
        draft={draft}
        onDraft={onDraft}
        teams={teams}
        order={order}
        onSeedRule={onSeedRule}
      />
      <FormatSection draft={draft} onDraft={onDraft} />
      <ScoringSection draft={draft} onDraft={onDraft} />
      {base && (
        <section aria-label="Results">
          <SectionHead title="Results" note="Set a winner by hand" />
          {dirty && (
            <p className="pt-2 text-[12px] text-fg-3">
              Save or discard your changes before setting a result.
            </p>
          )}
          {playable.length === 0 && <p className="pt-2 text-fg-3">No matchups are known yet.</p>}
          {playable.map((m) => (
            <ResultRow
              // A changed result starts the row over with the stored note.
              key={`${m.id}|${m.overrideNote ?? ''}|${m.a.rosterId}|${m.b.rosterId}`}
              match={m}
              teams={teams}
              disabled={busy || dirty}
              onOverride={(winner, text) => onOverride(m.id, winner, text)}
            />
          ))}
        </section>
      )}
      {base && (
        <section aria-label="Bracket">
          <SectionHead title="This bracket" />
          <Row label="Official" help="The page opens on the official bracket.">
            <OnOff label="Official" value={base.bracket.official} onChange={onOfficial} />
          </Row>
          <Pill disabled={busy} onClick={onRemove} className="mt-3 text-bad">
            Delete bracket
          </Pill>
        </section>
      )}
    </div>
  )
}
