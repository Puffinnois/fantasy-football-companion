import { oddsRows, roundTitle, sectionRounds } from '@/lib/playoffsView'
import { cn } from '@/lib/utils'
import type { Bracket, TeamOdds } from '@shared/playoffs'
import type { PlayoffsTeam } from '@shared/playoffsApi'

const SHORT: Record<string, string> = {
  'Semi-finals': 'SF',
  'Quarter-finals': 'QF',
  'Points round': 'Cut'
}

/** Spec §10: each team's chance to get through every main round and to win, beside the bracket. */
export function OddsList({
  odds,
  error,
  bracket,
  teams
}: {
  odds: TeamOdds[] | null
  error: boolean
  bracket: Bracket
  teams: PlayoffsTeam[]
}): React.JSX.Element {
  // Getting through the final is winning the title, which has its own column.
  const rounds = sectionRounds(bracket, 'main').slice(0, -1)
  const count = rounds.length + 1
  return (
    <section
      aria-label="Title odds"
      className="w-max max-w-[360px] min-w-[220px] shrink-0 overflow-auto border-r border-line pt-3 pr-5 pb-6"
    >
      {error ? (
        <p className="w-[200px] text-[12px] leading-[1.35] text-fg-3">
          Title odds are not available right now.
        </p>
      ) : odds === null ? (
        <p className="text-[12px] text-fg-3">Simulating the rest of the playoffs…</p>
      ) : odds.length === 0 ? (
        <p className="text-[12px] text-fg-3">No odds for this bracket.</p>
      ) : (
        <table className="w-full border-collapse">
          <thead>
            <tr className="border-b-2 border-ink">
              <th className="ed-label pb-[7px] text-left font-extrabold">Odds</th>
              {rounds.map((r) => {
                const title = roundTitle(r, count)
                return (
                  <th
                    key={r.index}
                    title={`Chance to get through: ${title}`}
                    className="ed-label pb-[7px] pl-2 text-right text-fg-2"
                  >
                    {SHORT[title] ?? `R${r.index}`}
                  </th>
                )
              })}
              <th title="Chance to win it all" className="ed-label pb-[7px] pl-2 text-right">
                Win
              </th>
            </tr>
          </thead>
          <tbody>
            {oddsRows(odds, teams).map((o) => (
              <tr
                key={o.rosterId}
                className={cn('h-[30px] border-b border-line', o.isMe && 'bg-me')}
              >
                <td className="max-w-[130px] truncate pl-1 text-[13px] font-semibold">{o.name}</td>
                {rounds.map((r, i) => (
                  <td key={r.index} className="pl-2 text-right text-[12.5px] text-fg-2">
                    {o.advance[i] ?? '—'}
                  </td>
                ))}
                <td className="pl-2 text-right font-cond text-[18px] leading-none font-extrabold">
                  {o.title}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  )
}
