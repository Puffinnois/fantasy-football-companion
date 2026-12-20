/** Where everything on the bracket goes (playoffs spec §9.1): columns, tops and connector lines. */
import type {
  Bracket,
  BracketMatch,
  BracketSection,
  ResolvedBracket,
  ResolvedPointsRound,
  Slot
} from '@shared/playoffs'
import { roundTitle, sectionRounds, weeksLabel } from './playoffsView'

export const CARD_H = 86
export const BYE_H = 34
export const ROW_GAP = 14
export const COL_W = 236
export const COL_GAP = 40
export const POINTS_ROW_H = 30
export const CUT_H = 24

export interface ByeBox {
  key: string
  top: number
  /** Null while a points round still decides who it is. */
  rosterId: number | null
  slot: Slot
  /** The match the team goes straight to; null when that is a points round, or not known yet. */
  to: string | null
}

export interface LayoutColumn {
  index: number
  title: string
  weeks: string
  kind: 'h2h' | 'points'
  left: number
  matches: { id: string; top: number }[]
  byes: ByeBox[]
  points: { round: ResolvedPointsRound; top: number } | null
}

export interface LayoutLine {
  /** Match id or bye key on the left, match id on the right. */
  from: string
  to: string
  path: string
}

export interface BracketLayout {
  width: number
  height: number
  columns: LayoutColumn[]
  lines: LayoutLine[]
}

interface Box {
  key: string
  round: number
  top: number
  height: number
  match?: BracketMatch
  bye?: ByeBox
}

/**
 * Each final (and each placement match nothing follows) is the root of a tree; a match sits halfway
 * between the two it is fed by. Trees go below one another, as high as their columns allow.
 */
export function bracketLayout(
  bracket: Bracket,
  resolved: ResolvedBracket,
  section: BracketSection
): BracketLayout {
  const rounds = sectionRounds(bracket, section)
  const kindOf = new Map(rounds.map((r) => [r.index, r.kind]))
  const matches = bracket.matches.filter((m) => m.section === section)
  const byId = new Map(matches.map((m) => [m.id, m]))
  const resolvedById = new Map(resolved.matches.map((m) => [m.id, m]))
  /** The engine's byes of this section, by round; each is taken out once it has its place. */
  const waiting = new Map<number, number[]>()
  for (const b of resolved.byes)
    if (b.section === section) waiting.set(b.round, [...(waiting.get(b.round) ?? []), b.rosterId])
  const decided = new Set(waiting.keys())
  const teamOfSeed = new Map(bracket.entrants.map((e) => [e.seed, e.rosterId]))
  const fed = new Set(
    matches.flatMap((m) => [m.a, m.b].flatMap((s) => ('winnerOf' in s ? [s.winnerOf] : [])))
  )

  /** The side's bye in the round before `match`, if it sat that one out. */
  const byeOf = (match: BracketMatch, slot: Slot, side: 'a' | 'b'): ByeBox | null => {
    // A loser of this section is in a placement match; one from the other section enters here.
    if ('winnerOf' in slot || ('loserOf' in slot && byId.has(slot.loserOf))) return null
    const before = match.round - 1
    if (kindOf.get(before) !== 'h2h') return null
    const rosterId =
      'seed' in slot
        ? (teamOfSeed.get(slot.seed) ?? null)
        : 'rosterId' in slot
          ? slot.rosterId
          : (resolvedById.get(match.id)?.[side].rosterId ?? null)
    const box = { key: `bye:${match.id}:${side}`, top: 0, rosterId, slot, to: match.id }
    // Until an earlier result says who plays, the engine lists no byes: keep their places. A team
    // named outright is no bye by itself: Sleeper names one it moved or re-seeded.
    if (!decided.has(before)) return 'rosterId' in slot ? null : box
    const left = waiting.get(before) ?? []
    if (rosterId === null || !left.includes(rosterId)) return null
    waiting.set(
      before,
      left.filter((id) => id !== rosterId)
    )
    return box
  }

  const tree = (root: BracketMatch): Box[] => {
    const boxes: Box[] = []
    const placed = new Set<string>()
    let cursor = 0
    const place = (match: BracketMatch): number => {
      placed.add(match.id)
      const start = cursor
      const centers: number[] = []
      for (const side of ['a', 'b'] as const) {
        const slot = match[side]
        const feed = 'winnerOf' in slot ? byId.get(slot.winnerOf) : undefined
        if (feed && !placed.has(feed.id)) {
          centers.push(place(feed))
          continue
        }
        const bye = byeOf(match, slot, side)
        if (!bye) continue
        const box = { key: bye.key, round: match.round - 1, top: cursor, height: BYE_H, bye }
        boxes.push(box)
        centers.push(cursor + BYE_H / 2)
        cursor += BYE_H + ROW_GAP
      }
      cursor = Math.max(cursor, start + CARD_H + ROW_GAP)
      const mean = centers.reduce((sum, c) => sum + c, 0) / Math.max(1, centers.length)
      const center = Math.max(start + CARD_H / 2, centers.length > 0 ? mean : 0)
      boxes.push({
        key: match.id,
        round: match.round,
        top: center - CARD_H / 2,
        height: CARD_H,
        match
      })
      return center
    }
    place(root)
    return boxes
  }

  const roots = matches
    .filter((m) => !fed.has(m.id))
    .sort((a, b) => (a.place ?? 99) - (b.place ?? 99) || b.round - a.round)
  const boxes: Box[] = []
  const bottoms = new Map<number, number>()
  const trees = roots.map(tree)
  // Byes no match accounts for: they lead into a points round. Top seeds, so on top.
  for (const [round, rosterIds] of waiting) {
    for (const rosterId of rosterIds) {
      const key = `bye:${section}:${round}:${rosterId}`
      const top = bottoms.get(round) ?? 0
      const bye = { key, top, rosterId, slot: { rosterId }, to: null }
      boxes.push({ key, round, top, height: BYE_H, bye })
      bottoms.set(round, top + BYE_H + ROW_GAP)
    }
  }
  for (const local of trees) {
    const down = Math.max(0, ...local.map((b) => (bottoms.get(b.round) ?? 0) - b.top))
    for (const b of local) {
      boxes.push({ ...b, top: b.top + down })
      bottoms.set(b.round, Math.max(bottoms.get(b.round) ?? 0, b.top + down + b.height + ROW_GAP))
    }
  }

  const lists = resolved.pointsRounds.filter((r) => r.section === section)
  const treeHeight = Math.max(0, ...boxes.map((b) => b.top + b.height))
  const listHeight = Math.max(0, ...lists.map((r) => r.rows.length * POINTS_ROW_H + CUT_H))
  // A short tree after a long points round sits beside its middle.
  const shift = Math.max(0, (listHeight - treeHeight) / 2)
  for (const b of boxes) b.top += shift

  const columns = rounds.map((r, i): LayoutColumn => {
    const round = r.kind === 'points' ? lists.find((l) => l.round === r.index) : undefined
    const here = boxes.filter((b) => b.round === r.index).sort((a, b) => a.top - b.top)
    return {
      index: r.index,
      title: roundTitle(r, rounds.length),
      weeks: weeksLabel(r.weeks),
      kind: r.kind,
      left: i * (COL_W + COL_GAP),
      matches: here.flatMap((b) => (b.match ? [{ id: b.match.id, top: b.top }] : [])),
      byes: here.flatMap((b) => (b.bye ? [{ ...b.bye, top: b.top }] : [])),
      points: round ? { round, top: 0 } : null
    }
  })

  const leftOf = new Map(columns.map((c) => [c.index, c.left]))
  const boxByKey = new Map(boxes.map((b) => [b.key, b]))
  const lines: LayoutLine[] = []
  const connect = (from: Box, to: Box): void => {
    const x1 = (leftOf.get(from.round) ?? 0) + COL_W
    const x2 = leftOf.get(to.round) ?? 0
    const y1 = from.top + from.height / 2
    const y2 = to.top + to.height / 2
    const mid = (x1 + x2) / 2
    lines.push({ from: from.key, to: to.key, path: `M${x1} ${y1}H${mid}V${y2}H${x2}` })
  }
  // Re-seeded rounds are paired afresh: a line would promise an opponent that may not come.
  if (!bracket.format.reseed) {
    for (const b of boxes) {
      const to = b.bye?.to ? boxByKey.get(b.bye.to) : undefined
      if (to) connect(b, to)
      if (!b.match) continue
      for (const s of [b.match.a, b.match.b]) {
        const from = 'winnerOf' in s ? boxByKey.get(s.winnerOf) : undefined
        if (from) connect(from, b)
      }
    }
  }

  return {
    width: Math.max(0, columns.length * (COL_W + COL_GAP) - COL_GAP),
    height: Math.max(treeHeight + shift, listHeight),
    columns,
    lines
  }
}
