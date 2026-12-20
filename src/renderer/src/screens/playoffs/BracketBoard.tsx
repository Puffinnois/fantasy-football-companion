import { Check, X } from 'lucide-react'
import { MeChip, ToneChip } from '@/components/edition'
import {
  BYE_H,
  bracketLayout,
  CARD_H,
  COL_GAP,
  COL_W,
  CUT_H,
  POINTS_ROW_H,
  type ByeBox
} from '@/lib/playoffsLayout'
import {
  matchMark,
  pickableMatches,
  pickTeams,
  problemsFor,
  roundMark,
  type Mode,
  type PickMark
} from '@/lib/playoffsPicks'
import {
  decisionNote,
  myPath,
  placeLabel,
  sideNumber,
  slotPlaceholder,
  stateLabel,
  teamName
} from '@/lib/playoffsView'
import { cn } from '@/lib/utils'
import type {
  BracketSection,
  ChallengeEntry,
  ResolvedBracket,
  ResolvedMatch,
  ResolvedPointsRound,
  ResolvedSide,
  Slot
} from '@shared/playoffs'
import type { BracketView, EntryProblemView, PlayoffsTeam } from '@shared/playoffsApi'

/** An entry's picks drawn on the bracket; `open` rounds take clicks. */
export interface PicksOverlay {
  entry: ChallengeEntry
  mode: Mode
  open: number[]
  problems: EntryProblemView[]
  onPick: (matchId: string, rosterId: number) => void
  onToggle: (round: number, rosterId: number, advance: number) => void
}

interface BracketBoardProps {
  view: BracketView
  teams: PlayoffsTeam[]
  section: BracketSection
  selectedMatch: string | null
  onSelectMatch: (matchId: string) => void
  picks?: PicksOverlay | null
}

function Mark({ mark }: { mark: PickMark }): React.JSX.Element {
  if (mark === 'pending')
    return <span title="Picked" aria-label="Picked" className="size-2.5 shrink-0 bg-brand" />
  const right = mark === 'right'
  return (
    <span
      title={right ? 'Right pick' : 'Wrong pick'}
      aria-label={right ? 'Right pick' : 'Wrong pick'}
      className={cn(
        'flex size-4 shrink-0 items-center justify-center rounded-full text-on-pos',
        right ? 'bg-good' : 'bg-bad'
      )}
    >
      {right ? <Check className="size-3" /> : <X className="size-3" />}
    </span>
  )
}

function Seed({ seed }: { seed: number | null }): React.JSX.Element | null {
  if (seed === null) return null
  return (
    <span
      title={`Seed ${seed}`}
      className="w-5 shrink-0 text-right font-mono text-[11px] text-fg-3"
    >
      {seed}
    </span>
  )
}

/** One team of a match: seed, name, then its score or projection. */
function SideRow({
  side,
  slot,
  match,
  teams,
  reseed,
  mark,
  picking,
  known,
  onPick
}: {
  side: ResolvedSide
  slot: Slot
  match: ResolvedMatch
  teams: PlayoffsTeam[]
  reseed: boolean
  mark: PickMark | null
  picking: boolean
  /** False when a pick put the team here: the match's own numbers are not its. */
  known: boolean
  onPick: () => void
}): React.JSX.Element {
  const team = teams.find((t) => t.rosterId === side.rosterId)
  const name = teamName(teams, side.rosterId)
  const number =
    known && side.rosterId !== null
      ? sideNumber(side, match.state)
      : { text: '', projection: false }
  const won = known && side.rosterId !== null && match.winner === side.rosterId
  const lost = known && match.winner !== null && !won
  const body = (
    <>
      <Seed seed={side.seed} />
      <span
        title={name ?? undefined}
        className={cn(
          'min-w-0 flex-1 line-clamp-2 break-words text-[13.5px] leading-[1.1]',
          name === null
            ? 'text-fg-3 italic'
            : won
              ? 'font-bold'
              : lost
                ? 'text-fg-3'
                : 'font-semibold'
        )}
      >
        {name ?? slotPlaceholder(slot, reseed)}
      </span>
      {team?.isMe && <MeChip className="px-1 py-[2px] text-[10px]">YOU</MeChip>}
      {mark && <Mark mark={mark} />}
      {won && (
        <span title="Winner" aria-label="Winner" className="shrink-0 text-[9px] text-good">
          ◀
        </span>
      )}
      <span
        title={number.projection ? 'Projected score' : undefined}
        className={cn(
          'min-w-[42px] shrink-0 text-right font-cond text-[19px] leading-none',
          number.projection ? 'font-bold text-fg-3 italic' : 'font-extrabold',
          lost && 'text-fg-3'
        )}
      >
        {number.text}
      </span>
    </>
  )
  const row = 'flex h-[32px] w-full items-center gap-2 px-2 text-left'
  if (!picking || side.rosterId === null) return <div className={row}>{body}</div>
  return (
    <button
      type="button"
      aria-pressed={mark !== null}
      aria-label={`Pick ${name}`}
      onClick={onPick}
      className={cn(row, 'cursor-pointer hover:bg-hover', mark !== null && 'bg-me')}
    >
      {body}
    </button>
  )
}

function MatchCard({
  match,
  slots,
  teams,
  reseed,
  mine,
  selected,
  sides,
  knownSides,
  pick,
  mark,
  picking,
  problems,
  onSelect,
  onPick
}: {
  match: ResolvedMatch
  slots: { a: Slot; b: Slot }
  teams: PlayoffsTeam[]
  reseed: boolean
  mine: boolean
  selected: boolean
  sides: { a: ResolvedSide; b: ResolvedSide }
  knownSides: { a: boolean; b: boolean }
  pick: number | null
  mark: PickMark | null
  picking: boolean
  problems: string[]
  onSelect: () => void
  onPick: (rosterId: number) => void
}): React.JSX.Element {
  const note = decisionNote(match)
  const place = placeLabel(match)
  const names = [sides.a, sides.b].map((s) => teamName(teams, s.rosterId) ?? 'to be decided')
  const inner = (
    <>
      <div className="flex h-[20px] items-center gap-2 border-b border-line px-2 font-cond text-[11px] leading-none font-bold tracking-[0.1em] text-fg-3 uppercase">
        <span className={cn('flex items-center gap-1', match.state === 'live' && 'text-brand-fg')}>
          {match.state === 'live' && <span className="size-1.5 rounded-full bg-brand" />}
          {stateLabel(match)}
        </span>
        {note && (
          <ToneChip
            tone="warn"
            title={note.title}
            className="px-1 py-[2px] text-[10px] tracking-[0.06em]"
          >
            {note.label}
          </ToneChip>
        )}
        {place && <span className="ml-auto truncate">{place}</span>}
      </div>
      {(['a', 'b'] as const).map((k) => (
        <SideRow
          key={k}
          side={sides[k]}
          slot={slots[k]}
          match={match}
          teams={teams}
          reseed={reseed}
          known={knownSides[k]}
          mark={pick !== null && sides[k].rosterId === pick ? mark : null}
          picking={picking}
          onPick={() => {
            const id = sides[k].rosterId
            if (id !== null) onPick(id)
          }}
        />
      ))}
    </>
  )
  const card = cn(
    'block h-full w-full overflow-hidden rounded-[3px] border bg-panel text-left',
    mine ? 'border-brand' : 'border-line',
    mine && 'bg-[linear-gradient(var(--me),var(--me))]',
    selected && 'border-ink shadow-[inset_0_0_0_1px_var(--ink)]',
    problems.length > 0 && 'border-bad'
  )
  return (
    <>
      {picking ? (
        <div role="group" aria-label={names.join(' v ')} className={card}>
          {inner}
        </div>
      ) : (
        <button
          type="button"
          aria-label={names.join(' v ')}
          aria-pressed={selected}
          title="Show both lineups"
          onClick={onSelect}
          className={cn(card, 'cursor-pointer hover:border-ink')}
        >
          {inner}
        </button>
      )}
      {problems.length > 0 && (
        <span
          role="alert"
          title={problems.join('\n')}
          className="absolute inset-x-0 top-full z-[1] truncate bg-paper text-[11px] leading-[14px] text-bad"
        >
          {problems.join(' ')}
        </span>
      )}
    </>
  )
}

function ByeCard({
  bye,
  seed,
  teams,
  reseed
}: {
  bye: ByeBox
  seed: number | null
  teams: PlayoffsTeam[]
  reseed: boolean
}): React.JSX.Element {
  const isMe = teams.some((t) => t.rosterId === bye.rosterId && t.isMe)
  return (
    <div
      className={cn(
        'flex h-full items-center gap-2 rounded-[3px] border border-dashed px-2',
        isMe ? 'border-brand bg-me' : 'border-line'
      )}
    >
      <Seed seed={seed} />
      <span className="min-w-0 flex-1 line-clamp-2 break-words text-[13px] leading-[1.1] font-medium text-fg-2">
        {teamName(teams, bye.rosterId) ?? slotPlaceholder(bye.slot, reseed)}
      </span>
      <ToneChip tone="dashed" className="text-[11px] tracking-[0.1em]">
        BYE
      </ToneChip>
    </div>
  )
}

/** A points round: everyone still in, best score first, and the line the top ones must stay above. */
function PointsList({
  round,
  resolved,
  teams,
  picks
}: {
  round: ResolvedPointsRound
  resolved: ResolvedBracket
  teams: PlayoffsTeam[]
  picks: PicksOverlay | null
}): React.JSX.Element {
  const picking = picks !== null && picks.open.includes(round.round)
  return (
    <ol
      aria-label={`Points round ${round.round}`}
      className="overflow-hidden rounded-[3px] border border-line bg-panel"
    >
      {round.rows.map((row, i) => {
        const name = teamName(teams, row.rosterId)
        const isMe = teams.some((t) => t.rosterId === row.rosterId && t.isMe)
        const id = row.rosterId
        const mark = picks && id !== null ? roundMark(resolved, picks.entry, round.round, id) : null
        const number = sideNumber(row, round.state)
        const body = (
          <>
            <span className="w-5 shrink-0 text-right font-cond text-[15px] leading-none font-extrabold text-fg-3">
              {round.state === 'scheduled' ? '' : i + 1}
            </span>
            <Seed seed={row.seed} />
            <span
              title={name ?? undefined}
              className={cn(
                'min-w-0 flex-1 line-clamp-2 break-words text-[13px] leading-[1.1]',
                name === null ? 'text-fg-3 italic' : 'font-semibold',
                row.advanced === false && 'font-normal text-fg-3'
              )}
            >
              {name ?? 'To be decided'}
            </span>
            {isMe && <MeChip className="px-1 py-[2px] text-[10px]">YOU</MeChip>}
            {mark && <Mark mark={mark} />}
            <span
              title={number.projection ? 'Projected score' : undefined}
              className={cn(
                'shrink-0 text-right font-cond text-[17px] leading-none',
                number.projection ? 'font-bold text-fg-3 italic' : 'font-extrabold',
                row.advanced === false && 'text-fg-3'
              )}
            >
              {number.text}
            </span>
          </>
        )
        const cls = cn(
          'flex w-full items-center gap-1.5 pr-2 text-left',
          i > 0 && i !== round.advance && 'shadow-[inset_0_1px_0_var(--line)]',
          isMe && 'bg-me'
        )
        return (
          <li key={id ?? `open-${i}`}>
            {i === round.advance && (
              <div
                data-testid="cut-line"
                style={{ height: CUT_H }}
                className="flex items-center gap-2 px-2 font-cond text-[11.5px] leading-none font-extrabold tracking-[0.12em] uppercase shadow-[inset_0_2px_0_var(--ink)]"
              >
                Top {round.advance} go through
              </div>
            )}
            {picking && id !== null ? (
              <button
                type="button"
                aria-pressed={mark !== null}
                aria-label={`Pick ${name}`}
                style={{ height: POINTS_ROW_H }}
                onClick={() => picks.onToggle(round.round, id, round.advance)}
                className={cn(cls, 'cursor-pointer hover:bg-hover')}
              >
                {body}
              </button>
            ) : (
              <div style={{ height: POINTS_ROW_H }} className={cls}>
                {body}
              </div>
            )}
          </li>
        )
      })}
    </ol>
  )
}

/** Spec §9.1: rounds as columns, matches halfway between the two that feed them. */
export function BracketBoard({
  view,
  teams,
  section,
  selectedMatch,
  onSelectMatch,
  picks = null
}: BracketBoardProps): React.JSX.Element {
  const { bracket, resolved } = view
  const layout = bracketLayout(bracket, resolved, section)
  const me = teams.find((t) => t.isMe)?.rosterId ?? null
  const path = myPath(bracket, resolved, me)
  const { reseed } = bracket.format
  const byId = new Map(resolved.matches.map((m) => [m.id, m]))
  const slotsById = new Map(bracket.matches.map((m) => [m.id, m]))
  const seedOf = (id: number | null): number | null =>
    bracket.seedsKnown === false
      ? null
      : (bracket.entrants.find((e) => e.rosterId === id)?.seed ?? null)
  // Consolation and placement matches are not part of the challenge.
  const overlay = section === 'main' ? picks : null
  const pickable = new Set(pickableMatches(bracket).map((m) => m.id))
  const chosen = overlay ? pickTeams(bracket, resolved, overlay.mode, overlay.entry.picks) : null

  const onPath = (from: string, to: string): boolean => {
    if (!path.played.has(to) && !path.ahead.has(to)) return false
    if (path.ahead.has(from)) return true
    if (path.played.has(from)) {
      const winner = byId.get(from)?.winner ?? null
      return winner === null || winner === me
    }
    return layout.columns.some((c) => c.byes.some((b) => b.key === from && b.rosterId === me))
  }

  // My path last, so the lines it shares an elbow with do not cover it.
  const lines = layout.lines
    .map((line) => ({ line, mine: onPath(line.from, line.to) }))
    .sort((a, b) => Number(a.mine) - Number(b.mine))

  return (
    <div className="w-max min-w-full">
      <div className="sticky top-0 z-[2] flex bg-paper pt-3 pb-3" style={{ gap: COL_GAP }}>
        {layout.columns.map((c) => (
          <div
            key={c.index}
            style={{ width: COL_W }}
            className="flex shrink-0 items-baseline justify-between gap-2 border-b-2 border-ink pb-[7px]"
          >
            <span className="ed-label truncate font-extrabold">{c.title}</span>
            <span className="shrink-0 text-[12px] leading-none text-fg-2">{c.weeks}</span>
          </div>
        ))}
      </div>
      <div className="relative" style={{ width: layout.width, height: layout.height + 16 }}>
        <svg
          aria-hidden="true"
          width={layout.width}
          height={layout.height}
          className="pointer-events-none absolute inset-0"
        >
          {lines.map(({ line, mine }) => (
            <path
              key={`${line.from}>${line.to}`}
              d={line.path}
              fill="none"
              className={mine ? 'stroke-brand' : 'stroke-line'}
              strokeWidth={mine ? 2 : 1.5}
            />
          ))}
        </svg>
        {layout.columns.map((c) => (
          <div key={c.index}>
            {c.points && (
              <div className="absolute" style={{ left: c.left, top: c.points.top, width: COL_W }}>
                <PointsList
                  round={c.points.round}
                  resolved={resolved}
                  teams={teams}
                  picks={overlay}
                />
              </div>
            )}
            {c.byes.map((b) => (
              <div
                key={b.key}
                className="absolute"
                style={{ left: c.left, top: b.top, width: COL_W, height: BYE_H }}
              >
                <ByeCard bye={b} seed={seedOf(b.rosterId)} teams={teams} reseed={reseed} />
              </div>
            ))}
            {c.matches.map(({ id, top }) => {
              const match = byId.get(id)
              const slots = slotsById.get(id)
              if (!match || !slots) return null
              const inPlay = overlay !== null && pickable.has(id)
              const pair = inPlay ? chosen?.get(id) : undefined
              const sideOf = (k: 'a' | 'b'): ResolvedSide => {
                const team = pair ? pair[k] : match[k].rosterId
                if (team === match[k].rosterId) return match[k]
                return { rosterId: team, seed: seedOf(team), score: null, projected: null }
              }
              const sides = { a: sideOf('a'), b: sideOf('b') }
              return (
                <div
                  key={id}
                  className="absolute"
                  style={{ left: c.left, top, width: COL_W, height: CARD_H }}
                >
                  <MatchCard
                    match={match}
                    slots={slots}
                    teams={teams}
                    reseed={reseed}
                    mine={path.played.has(id)}
                    selected={selectedMatch === id}
                    sides={sides}
                    knownSides={{
                      a: sides.a === match.a,
                      b: sides.b === match.b
                    }}
                    pick={inPlay ? (overlay.entry.picks[id] ?? null) : null}
                    mark={inPlay ? matchMark(bracket, resolved, overlay.entry, id) : null}
                    picking={inPlay && overlay.open.includes(c.index)}
                    problems={inPlay ? problemsFor(overlay.problems, { matchId: id }) : []}
                    onSelect={() => onSelectMatch(id)}
                    onPick={(team) => overlay?.onPick(id, team)}
                  />
                </div>
              )
            })}
          </div>
        ))}
      </div>
      {layout.columns.length === 0 && (
        <p className="py-10 text-fg-3">This bracket has no rounds in this section.</p>
      )}
    </div>
  )
}
