import { useEffect, useState } from 'react'
import { PosChip, ToneChip } from '@/components/edition'
import { api } from '@/lib/api'
import { errorMessage } from '@/lib/format'
import {
  decisionNote,
  lineupRows,
  lineupRuleLine,
  lineupWeek,
  one,
  placeLabel,
  sideNumber,
  stateLabel,
  teamName,
  weeksLabel,
  type LineupRow
} from '@/lib/playoffsView'
import { cn } from '@/lib/utils'
import type { ResolvedSide } from '@shared/playoffs'
import type {
  BracketView,
  MatchDetail,
  MatchPlayer,
  MatchTeamWeek,
  PlayoffsTeam
} from '@shared/playoffsApi'
import { Pill } from './parts'

const GRID = 'grid-cols-[minmax(0,1fr)_40px_36px_40px_minmax(0,1fr)]'

function Points({ p, right }: { p: MatchPlayer | null; right?: boolean }): React.JSX.Element {
  const value = p?.points ?? p?.projected ?? null
  const projection = p !== null && p.points === null && p.projected !== null
  return (
    <span
      title={projection ? 'Projected' : undefined}
      className={cn(
        'font-cond text-[16px] leading-none',
        right && 'text-right',
        projection ? 'font-bold text-fg-3 italic' : 'font-extrabold'
      )}
    >
      {p === null ? '' : value === null ? '—' : one(value)}
    </span>
  )
}

function Name({ p, right }: { p: MatchPlayer | null; right?: boolean }): React.JSX.Element {
  return (
    <span
      title={p ? [p.name, p.position, p.nflTeam].filter(Boolean).join(' · ') : undefined}
      className={cn('truncate text-[12.5px] leading-[1.1] font-medium', right && 'text-right')}
    >
      {p?.name ?? ''}
    </span>
  )
}

function Rows({ rows, muted }: { rows: LineupRow[]; muted?: boolean }): React.JSX.Element {
  return (
    <>
      {rows.map((r, i) => (
        <div
          key={i}
          className={cn(
            'grid h-[32px] items-center gap-x-1.5 border-b border-line',
            GRID,
            muted && 'opacity-60'
          )}
        >
          <Name p={r.a} />
          <Points p={r.a} right />
          <PosChip position={r.slot} size="sm" className="justify-self-center" />
          <Points p={r.b} />
          <Name p={r.b} right />
        </div>
      ))}
    </>
  )
}

function WeekTotal({ t, right }: { t: MatchTeamWeek | null; right?: boolean }): React.JSX.Element {
  const score = t?.score ?? null
  return (
    <span className={cn('flex flex-col gap-1', right && 'items-end')}>
      <span className="font-cond text-[22px] leading-none font-extrabold">
        {score ? one(score.points) : '—'}
      </span>
      {score && score.projected !== null && (
        <span className="text-[11px] leading-none text-fg-3">proj {one(score.projected)}</span>
      )}
      {score?.lineupUsed === 'optimal' && (
        <ToneChip tone="neutral" className="text-[10.5px] tracking-[0.06em]">
          Best lineup
        </ToneChip>
      )}
    </span>
  )
}

/** Right panel (spec §9.1): a match's two lineups, week by week, and what decided it. */
export function MatchPanel({
  view,
  matchId,
  teams,
  saved,
  dataVersion,
  nflWeek,
  onOpenLineup
}: {
  view: BracketView
  matchId: string | null
  teams: PlayoffsTeam[]
  /** False while an unsaved draft is drawn: main knows no lineups for its matches. */
  saved: boolean
  dataVersion: number
  nflWeek: number
  onOpenLineup?: (week: number) => void
}): React.JSX.Element {
  const match = view.resolved.matches.find((m) => m.id === matchId) ?? null
  const ready = match !== null && (match.a.rosterId !== null || match.b.rosterId !== null)
  const key =
    ready && saved ? `${view.bracket.id}|${view.bracket.revision}|${match.id}|${dataVersion}` : null
  const [loaded, setLoaded] = useState<{ key: string; detail: MatchDetail } | null>(null)
  const [failed, setFailed] = useState<{ key: string; message: string } | null>(null)
  const bracketId = view.bracket.id

  useEffect(() => {
    if (key === null || matchId === null) return
    let cancelled = false
    void api.playoffs
      .matchDetail(bracketId, matchId)
      .then((detail) => {
        if (!cancelled) setLoaded({ key, detail })
      })
      .catch((err) => {
        if (!cancelled) setFailed({ key, message: errorMessage(err) })
      })
    return () => {
      cancelled = true
    }
  }, [key, bracketId, matchId])

  if (!match)
    return <p className="pt-5 text-fg-3">Select a matchup on the bracket to see both lineups.</p>

  const detail = loaded?.key === key ? loaded.detail : null
  const error = failed?.key === key ? failed.message : null
  const week = lineupWeek(match.weeks, nflWeek)
  const note = decisionNote(match)
  const projected = [match.a, match.b].some((s) => sideNumber(s, match.state).projection)
  const head = (side: ResolvedSide, right?: boolean): React.JSX.Element => (
    <div className={cn('flex min-w-0 flex-col gap-1.5', right && 'items-end text-right')}>
      <span className="line-clamp-2 font-cond text-[22px] leading-[0.95] font-extrabold uppercase">
        {teamName(teams, side.rosterId) ?? 'To be decided'}
      </span>
      {side.seed !== null && (
        <span className="text-[11.5px] leading-none text-fg-3">Seed {side.seed}</span>
      )}
      <span
        className={cn(
          'font-cond text-[38px] leading-[0.85] font-extrabold',
          (projected || (match.winner !== null && match.winner !== side.rosterId)) && 'text-fg-3'
        )}
      >
        {sideNumber(side, match.state).text}
      </span>
    </div>
  )

  return (
    <div className="flex flex-col gap-4 pt-5">
      <div className="flex flex-col gap-3">
        <span className="font-mono text-[11.5px] leading-none font-semibold tracking-[0.05em] text-brand-fg uppercase">
          {[placeLabel(match), weeksLabel(match.weeks), stateLabel(match)]
            .filter(Boolean)
            .join(' · ')}
        </span>
        <div className="grid grid-cols-2 gap-4">
          {head(match.a)}
          {head(match.b, true)}
        </div>
        {note && (
          <div className="flex items-center gap-2 text-[12.5px] text-fg-2">
            <ToneChip tone="warn" className="text-[12px] tracking-[0.06em]">
              {note.label}
            </ToneChip>
            <span>{note.title}</span>
          </div>
        )}
        <p className="text-[12px] leading-[1.35] text-fg-3">
          {lineupRuleLine(view.bracket.format.lineup)}
          {view.bracket.format.seedBonus > 0 &&
            ` The higher seed starts with ${view.bracket.format.seedBonus} points.`}
        </p>
        {onOpenLineup && (
          <Pill onClick={() => onOpenLineup(week)} className="self-start">
            Open Lineup on week {week}
          </Pill>
        )}
      </div>
      {!ready && <p className="text-fg-3">Neither team is known yet.</p>}
      {ready && !saved && <p className="text-fg-3">Save the bracket to see the lineups.</p>}
      {error && <p className="text-bad">{error}</p>}
      {key !== null && !detail && !error && <p className="ed-loading">Reading lineups…</p>}
      {detail?.weeks.map((w) => {
        const { counted, bench } = lineupRows(w.a, w.b)
        return (
          <section key={w.week} aria-label={`Week ${w.week}`}>
            <div className="flex items-end justify-between gap-2 border-b-2 border-ink pb-2">
              <WeekTotal t={w.a} />
              <span className="ed-label font-extrabold">Week {w.week}</span>
              <WeekTotal t={w.b} right />
            </div>
            {counted.length === 0 && bench.length === 0 && (
              <p className="py-3 text-fg-3">No lineups stored for this week yet.</p>
            )}
            <Rows rows={counted} />
            {bench.length > 0 && (
              <>
                <div className="pt-3 pb-1.5 font-cond text-[12px] leading-none font-extrabold tracking-[0.14em] text-fg-3 uppercase">
                  Did not count
                </div>
                <Rows rows={bench} muted />
              </>
            )}
          </section>
        )
      })}
    </div>
  )
}
