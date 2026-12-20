import type { ChallengeEntry, ChallengeSettings } from '@shared/playoffs'
import type { Db } from '../connection'

interface ChallengeRow {
  bracket_id: string
  mode: ChallengeSettings['mode']
  round_points_json: string
  upset_bonus: number
  tiebreak: number
  locks_json: string
}

interface EntryRow {
  id: string
  name: string
  sleeper_user_id: string | null
  picks_json: string
  round_picks_json: string
  tiebreak_guess: number | null
  locked_at_json: string
  bracket_revision: number
  origin: ChallengeEntry['origin']
  house: number
  late_accepted: number
}

export function getChallenge(db: Db, bracketId: string): ChallengeSettings | null {
  const row = db.prepare('SELECT * FROM challenges WHERE bracket_id = ?').get(bracketId) as
    ChallengeRow | undefined
  if (!row) return null
  return {
    bracketId: row.bracket_id,
    mode: row.mode,
    roundPoints: JSON.parse(row.round_points_json) as number[],
    upsetBonus: row.upset_bonus === 1,
    tiebreak: row.tiebreak === 1,
    locks: JSON.parse(row.locks_json) as ChallengeSettings['locks']
  }
}

/** One challenge per bracket: a second save replaces the settings and keeps the entries. */
export function saveChallenge(db: Db, challenge: ChallengeSettings, now: string): void {
  db.prepare(
    `INSERT INTO challenges (bracket_id, mode, round_points_json, upset_bonus, tiebreak, locks_json, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(bracket_id) DO UPDATE SET mode = excluded.mode, round_points_json = excluded.round_points_json,
       upset_bonus = excluded.upset_bonus, tiebreak = excluded.tiebreak, locks_json = excluded.locks_json,
       updated_at = excluded.updated_at`
  ).run(
    challenge.bracketId,
    challenge.mode,
    JSON.stringify(challenge.roundPoints),
    challenge.upsetBonus ? 1 : 0,
    challenge.tiebreak ? 1 : 0,
    JSON.stringify(challenge.locks),
    now
  )
}

/** In the order they joined. */
export function listChallengeEntries(db: Db, bracketId: string): ChallengeEntry[] {
  const rows = db
    .prepare('SELECT * FROM challenge_entries WHERE bracket_id = ? ORDER BY created_at, id')
    .all(bracketId) as unknown as EntryRow[]
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    sleeperUserId: r.sleeper_user_id,
    picks: JSON.parse(r.picks_json) as ChallengeEntry['picks'],
    roundPicks: JSON.parse(r.round_picks_json) as ChallengeEntry['roundPicks'],
    tiebreakGuess: r.tiebreak_guess,
    lockedRounds: JSON.parse(r.locked_at_json) as ChallengeEntry['lockedRounds'],
    bracketRevision: r.bracket_revision,
    origin: r.origin,
    house: r.house === 1,
    lateAccepted: r.late_accepted === 1
  }))
}

/** Inserts or replaces by (bracket, entry id). The bracket must have a challenge. */
export function saveChallengeEntry(
  db: Db,
  bracketId: string,
  entry: ChallengeEntry,
  now: string
): void {
  db.prepare(
    `INSERT INTO challenge_entries (bracket_id, id, name, sleeper_user_id, picks_json, round_picks_json,
       tiebreak_guess, locked_at_json, bracket_revision, origin, house, late_accepted, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(bracket_id, id) DO UPDATE SET name = excluded.name, sleeper_user_id = excluded.sleeper_user_id,
       picks_json = excluded.picks_json, round_picks_json = excluded.round_picks_json,
       tiebreak_guess = excluded.tiebreak_guess, locked_at_json = excluded.locked_at_json,
       bracket_revision = excluded.bracket_revision, origin = excluded.origin, house = excluded.house,
       late_accepted = excluded.late_accepted, updated_at = excluded.updated_at`
  ).run(
    bracketId,
    entry.id,
    entry.name,
    entry.sleeperUserId,
    JSON.stringify(entry.picks),
    JSON.stringify(entry.roundPicks),
    entry.tiebreakGuess,
    JSON.stringify(entry.lockedRounds),
    entry.bracketRevision,
    entry.origin,
    entry.house ? 1 : 0,
    entry.lateAccepted ? 1 : 0,
    now,
    now
  )
}

/** Returns false when there is no such entry. */
export function deleteChallengeEntry(db: Db, bracketId: string, entryId: string): boolean {
  return (
    db
      .prepare('DELETE FROM challenge_entries WHERE bracket_id = ? AND id = ?')
      .run(bracketId, entryId).changes > 0
  )
}
