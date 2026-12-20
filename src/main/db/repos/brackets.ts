import type { Bracket } from '@shared/playoffs'
import type { Db } from '../connection'

interface Row {
  id: string
  league_id: string
  season: number
  name: string
  source: Bracket['source']
  official: number
  bracket_json: string
}

const SELECT = 'SELECT id, league_id, season, name, source, official, bracket_json FROM brackets'

/** The columns win over the JSON: `official` moves between rows without rewriting them. */
function toBracket(r: Row): Bracket {
  return {
    ...(JSON.parse(r.bracket_json) as Bracket),
    id: r.id,
    leagueId: r.league_id,
    season: r.season,
    name: r.name,
    source: r.source,
    official: r.official === 1
  }
}

/** The official bracket first, then Sleeper's, then the others, oldest first. */
export function listBrackets(db: Db, leagueId: string, season: number): Bracket[] {
  const rows = db
    .prepare(
      `${SELECT} WHERE league_id = ? AND season = ?
       ORDER BY official DESC, source = 'sleeper' DESC, created_at, id`
    )
    .all(leagueId, season) as unknown as Row[]
  return rows.map(toBracket)
}

export function getBracket(db: Db, id: string): Bracket | null {
  const row = db.prepare(`${SELECT} WHERE id = ?`).get(id) as Row | undefined
  return row ? toBracket(row) : null
}

/**
 * Inserts or updates by id; the league, season and source of a stored bracket never change.
 * `bracket.official` is ignored: a new bracket is not official, a stored one keeps its mark
 * (`setOfficialBracket` moves it).
 */
export function saveBracket(db: Db, bracket: Bracket, now: string): void {
  db.prepare(
    `INSERT INTO brackets (id, league_id, season, name, source, bracket_json, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET name = excluded.name, bracket_json = excluded.bracket_json,
       updated_at = excluded.updated_at`
  ).run(
    bracket.id,
    bracket.leagueId,
    bracket.season,
    bracket.name,
    bracket.source,
    JSON.stringify(bracket),
    now,
    now
  )
}

/** Deletes the bracket with its challenge and entries. Returns false when there is none. */
export function deleteBracket(db: Db, id: string): boolean {
  return db.prepare('DELETE FROM brackets WHERE id = ?').run(id).changes > 0
}

/**
 * Marks one custom bracket of the league and season official, or none (`id` null). An id that is
 * not a custom bracket of that league and season throws. Wrap in `withTransaction`.
 */
export function setOfficialBracket(
  db: Db,
  leagueId: string,
  season: number,
  id: string | null
): void {
  db.prepare('UPDATE brackets SET official = 0 WHERE league_id = ? AND season = ?').run(
    leagueId,
    season
  )
  if (id === null) return
  const changed = db
    .prepare(
      `UPDATE brackets SET official = 1
       WHERE id = ? AND league_id = ? AND season = ? AND source = 'custom'`
    )
    .run(id, leagueId, season).changes
  if (changed === 0) throw new Error(`No custom bracket ${id} in this league and season`)
}

export function getSleeperBracket(db: Db, leagueId: string, season: number): Bracket | null {
  const row = db
    .prepare(`${SELECT} WHERE league_id = ? AND season = ? AND source = 'sleeper'`)
    .get(leagueId, season) as Row | undefined
  return row ? toBracket(row) : null
}

/** What picks depend on: seeds, results and names can change without touching them. */
const structureOf = (b: Bracket): string =>
  JSON.stringify([b.entrants.map((e) => e.rosterId).sort((x, y) => x - y), b.rounds, b.matches])

/**
 * Replaces the league's single Sleeper bracket. The stored row keeps its id, so a challenge on it
 * survives; `revision` goes up only when the teams, rounds or matches changed. Returns what is stored.
 */
export function replaceSleeperBracket(db: Db, bracket: Bracket, now: string): Bracket {
  const stored = getSleeperBracket(db, bracket.leagueId, bracket.season)
  const next: Bracket = stored
    ? {
        ...bracket,
        id: stored.id,
        revision: stored.revision + (structureOf(stored) === structureOf(bracket) ? 0 : 1)
      }
    : bracket
  saveBracket(db, next, now)
  return next
}
