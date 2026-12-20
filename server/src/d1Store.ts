import type { BracketPayload } from '../../src/shared/playoffs'
import type { IdentityMethod, Member } from './api'
import { withoutCode } from './secrets'
import type { EntryRow, LeagueRow, SettledLock, Store, TokenGrant, Verification } from './store'

/**
 * The store on Cloudflare D1. `batch` runs as one transaction, so a guarded write repeats its
 * condition in every statement and puts the one that changes the condition last.
 */

/** Device tokens kept per member; the oldest goes when another device signs in. */
const MAX_TOKENS = 10

interface LeagueRecord {
  league_id: string
  season: number
  published_id: string | null
  join_code: string | null
  join_code_only: number
  payload_json: string | null
  revision: number
  publish_revision: number
  settled_json: string
}

interface MemberRecord {
  user_id: string
  display_name: string
  team_name: string | null
  is_commissioner: number
  method: IdentityMethod
}

interface EntryRecord {
  id: string
  league_id: string
  user_id: string | null
  name: string
  picks_json: string
  round_picks_json: string
  tiebreak_guess: number | null
  bracket_revision: number
  version: number
  locks_json: string
}

interface VerificationRecord {
  id_hash: string
  league_id: string
  season: number
  user_id: string
  code: string
  attempts: number
  created_at: number
  expires_at: number
  consumed_at: number | null
}

const toMember = (r: MemberRecord): Member => ({
  sleeperUserId: r.user_id,
  displayName: r.display_name,
  teamName: r.team_name,
  commissioner: r.is_commissioner === 1,
  method: r.method
})

const toLeague = (r: LeagueRecord): LeagueRow => ({
  leagueId: r.league_id,
  season: r.season,
  revision: r.revision,
  publishRevision: r.publish_revision,
  joinCodeOnly: r.join_code_only === 1,
  published:
    r.published_id && r.join_code && r.payload_json
      ? {
          publishedId: r.published_id,
          joinCode: r.join_code,
          payload: JSON.parse(r.payload_json) as BracketPayload
        }
      : null,
  settled: JSON.parse(r.settled_json) as SettledLock[]
})

const toEntry = (r: EntryRecord): EntryRow => ({
  id: r.id,
  leagueId: r.league_id,
  userId: r.user_id,
  name: r.name,
  picks: JSON.parse(r.picks_json) as Record<string, number>,
  roundPicks: JSON.parse(r.round_picks_json) as Record<string, number[]>,
  tiebreakGuess: r.tiebreak_guess,
  bracketRevision: r.bracket_revision,
  version: r.version,
  earlyLocks: JSON.parse(r.locks_json) as Record<string, string>
})

// The settled locks come in the same statement, so a league is always read at one moment.
const SELECT_LEAGUE = `SELECT l.*, (
    SELECT json_group_array(json_object('round', k.round, 'at', k.locked_at))
    FROM round_locks k WHERE k.league_id = l.league_id
  ) AS settled_json FROM leagues l`

const SELECT_ENTRIES = `SELECT e.*, (
    SELECT json_group_object(CAST(k.round AS TEXT), k.locked_at)
    FROM entry_locks k WHERE k.entry_id = e.id
  ) AS locks_json FROM entries e`

const BUMP = 'UPDATE leagues SET revision = revision + 1 WHERE league_id = ?1'

const PUBLISH_GUARD =
  'EXISTS (SELECT 1 FROM leagues WHERE league_id = ?1 AND publish_revision = ?2)'

export function createD1Store(db: D1Database): Store {
  const run = (sql: string, ...values: unknown[]): D1PreparedStatement =>
    db.prepare(sql).bind(...values)

  /** League and member rows a token needs; `condition` must also guard the token itself. */
  async function grant(
    g: TokenGrant,
    condition: string,
    conditionValue: string,
    last: D1PreparedStatement[]
  ): Promise<boolean> {
    const m = g.member
    const proven = m.method === 'sleeper'
    const results = await db.batch([
      run(
        `INSERT INTO leagues (league_id, season, purge_at)
         SELECT ?1, ?2, ?3 WHERE ${condition.replaceAll(':c', '?4')}
         ON CONFLICT (league_id) DO UPDATE SET revision = revision + 1`,
        g.leagueId,
        g.season,
        g.purgeAt,
        conditionValue
      ),
      // A proof ends whatever was claimed for this user with the join code.
      ...(proven
        ? [
            run(
              `DELETE FROM tokens WHERE league_id = ?1 AND user_id = ?2 AND method = 'joinCode'
               AND ${condition.replaceAll(':c', '?3')}`,
              g.leagueId,
              m.sleeperUserId,
              conditionValue
            )
          ]
        : []),
      run(
        `INSERT INTO members (league_id, user_id, display_name, team_name, is_commissioner, method)
         SELECT ?1, ?2, ?3, ?4, ?5, ?6 WHERE ${condition.replaceAll(':c', '?7')}
         ON CONFLICT (league_id, user_id) DO UPDATE SET display_name = excluded.display_name,
           team_name = excluded.team_name, is_commissioner = excluded.is_commissioner,
           method = excluded.method`,
        g.leagueId,
        m.sleeperUserId,
        m.displayName,
        m.teamName,
        Number(m.commissioner),
        m.method,
        conditionValue
      ),
      run(
        `INSERT INTO tokens (token_hash, league_id, user_id, method, created_at)
         SELECT ?1, ?2, ?3, ?4, ?5 WHERE ${condition.replaceAll(':c', '?6')}`,
        g.tokenHash,
        g.leagueId,
        m.sleeperUserId,
        m.method,
        g.now,
        conditionValue
      ),
      run(
        `DELETE FROM tokens WHERE league_id = ?1 AND user_id = ?2 AND token_hash NOT IN (
           SELECT token_hash FROM tokens WHERE league_id = ?1 AND user_id = ?2
           ORDER BY token_hash = ?3 DESC, created_at DESC LIMIT ${MAX_TOKENS})`,
        g.leagueId,
        m.sleeperUserId,
        g.tokenHash
      ),
      ...last
    ])
    return results[proven ? 3 : 2].meta.changes > 0
  }

  return {
    async recentVerifications(userId) {
      const { results } = await run(
        'SELECT code, created_at FROM verifications WHERE user_id = ?1',
        userId
      ).all<{ code: string; created_at: number }>()
      return results.map((r) => ({ code: r.code, createdAt: r.created_at }))
    },

    async addVerification(v) {
      const { meta } = await run(
        `INSERT INTO verifications
           (id_hash, league_id, season, user_id, code, created_at, expires_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7) ON CONFLICT DO NOTHING`,
        v.idHash,
        v.leagueId,
        v.season,
        v.userId,
        v.code,
        v.createdAt,
        v.expiresAt
      ).run()
      return meta.changes > 0
    },

    async getVerification(idHash) {
      const r = await run(
        'SELECT * FROM verifications WHERE id_hash = ?1',
        idHash
      ).first<VerificationRecord>()
      return (
        r &&
        ({
          idHash: r.id_hash,
          leagueId: r.league_id,
          season: r.season,
          userId: r.user_id,
          code: r.code,
          attempts: r.attempts,
          createdAt: r.created_at,
          expiresAt: r.expires_at,
          consumed: r.consumed_at !== null
        } satisfies Verification)
      )
    },

    async spendAttempt(idHash, max) {
      const { meta } = await run(
        'UPDATE verifications SET attempts = attempts + 1 WHERE id_hash = ?1 AND attempts < ?2',
        idHash,
        max
      ).run()
      return meta.changes > 0
    },

    grantByProof: (idHash, g) =>
      grant(
        g,
        'EXISTS (SELECT 1 FROM verifications WHERE id_hash = :c AND consumed_at IS NULL)',
        idHash,
        [run('UPDATE verifications SET consumed_at = ?2 WHERE id_hash = ?1', idHash, g.now)]
      ),

    grantByJoinCode: (g) =>
      // json_array carries the two values the condition needs in one parameter.
      grant(
        g,
        `NOT EXISTS (SELECT 1 FROM members WHERE league_id = json_extract(:c, '$[0]')
           AND user_id = json_extract(:c, '$[1]') AND method = 'sleeper')
         AND NOT EXISTS (SELECT 1 FROM tokens WHERE league_id = json_extract(:c, '$[0]')
           AND user_id = json_extract(:c, '$[1]'))`,
        JSON.stringify([g.leagueId, g.member.sleeperUserId]),
        []
      ),

    async findSession(tokenHash) {
      const r = await run(
        `SELECT m.*, t.league_id AS league, t.method AS token_method
         FROM tokens t JOIN members m ON m.league_id = t.league_id AND m.user_id = t.user_id
         WHERE t.token_hash = ?1`,
        tokenHash
      ).first<MemberRecord & { league: string; token_method: IdentityMethod }>()
      return r && { tokenHash, leagueId: r.league, method: r.token_method, member: toMember(r) }
    },

    async deleteToken(tokenHash) {
      await run('DELETE FROM tokens WHERE token_hash = ?1', tokenHash).run()
    },

    async listMembers(leagueId) {
      const { results } = await run(
        'SELECT * FROM members WHERE league_id = ?1 ORDER BY user_id',
        leagueId
      ).all<MemberRecord>()
      return results.map(toMember)
    },

    async syncMembers(leagueId, users) {
      const members = await this.listMembers(leagueId)
      const writes = members.flatMap((m) => {
        const user = users.find((u) => u.userId === m.sleeperUserId)
        if (!user) {
          return [
            run(
              'DELETE FROM tokens WHERE league_id = ?1 AND user_id = ?2',
              leagueId,
              m.sleeperUserId
            ),
            run(
              'UPDATE members SET is_commissioner = 0 WHERE league_id = ?1 AND user_id = ?2',
              leagueId,
              m.sleeperUserId
            )
          ]
        }
        const teamName = withoutCode(user.teamName)
        if (
          user.displayName === m.displayName &&
          teamName === m.teamName &&
          user.isCommissioner === m.commissioner
        ) {
          return []
        }
        return [
          run(
            `UPDATE members SET display_name = ?3, team_name = ?4, is_commissioner = ?5
             WHERE league_id = ?1 AND user_id = ?2`,
            leagueId,
            m.sleeperUserId,
            user.displayName,
            teamName,
            Number(user.isCommissioner)
          ),
          run(
            'UPDATE entries SET name = ?3 WHERE league_id = ?1 AND user_id = ?2',
            leagueId,
            m.sleeperUserId,
            user.displayName
          )
        ]
      })
      if (writes.length) await db.batch([...writes, run(BUMP, leagueId)])
    },

    async undoClaim(leagueId, userId, keepEntry) {
      const claimed = `EXISTS (SELECT 1 FROM members
        WHERE league_id = ?1 AND user_id = ?2 AND method = 'joinCode')`
      const results = await db.batch([
        run(`${BUMP} AND ${claimed}`, leagueId, userId),
        ...(keepEntry
          ? []
          : [
              run(
                `DELETE FROM entries WHERE league_id = ?1 AND user_id = ?2 AND ${claimed}`,
                leagueId,
                userId
              )
            ]),
        // Takes the member's tokens with it.
        run(
          "DELETE FROM members WHERE league_id = ?1 AND user_id = ?2 AND method = 'joinCode'",
          leagueId,
          userId
        )
      ])
      return results[0].meta.changes > 0
    },

    async getLeague(leagueId) {
      const r = await run(`${SELECT_LEAGUE} WHERE l.league_id = ?1`, leagueId).first<LeagueRecord>()
      return r && toLeague(r)
    },

    async getLeagueByJoinCode(joinCode) {
      const r = await run(`${SELECT_LEAGUE} WHERE l.join_code = ?1`, joinCode).first<LeagueRecord>()
      return r && toLeague(r)
    },

    async settleLocks(leagueId, publishRevision, locks) {
      const rows = JSON.stringify(locks)
      await db.batch([
        run(
          `${BUMP} AND publish_revision = ?2 AND EXISTS (
             SELECT 1 FROM json_each(?3) j WHERE json_extract(j.value, '$.round') NOT IN (
               SELECT round FROM round_locks WHERE league_id = ?1))`,
          leagueId,
          publishRevision,
          rows
        ),
        run(
          `INSERT OR IGNORE INTO round_locks (league_id, round, locked_at)
           SELECT ?1, json_extract(value, '$.round'), json_extract(value, '$.at')
           FROM json_each(?3) WHERE ${PUBLISH_GUARD}`,
          leagueId,
          publishRevision,
          rows
        )
      ])
    },

    async publish(w) {
      const results = await db.batch([
        ...(w.reset
          ? [
              run(
                `DELETE FROM entries WHERE league_id = ?1 AND ${PUBLISH_GUARD}`,
                w.leagueId,
                w.expected
              ),
              run(
                `DELETE FROM round_locks WHERE league_id = ?1 AND ${PUBLISH_GUARD}`,
                w.leagueId,
                w.expected
              )
            ]
          : []),
        ...(w.reopen
          ? [
              run(
                `DELETE FROM entry_locks WHERE ${PUBLISH_GUARD}
                 AND entry_id IN (SELECT id FROM entries WHERE league_id = ?1)
                 AND round NOT IN (SELECT round FROM round_locks WHERE league_id = ?1)`,
                w.leagueId,
                w.expected
              )
            ]
          : []),
        run(
          `UPDATE leagues SET published_id = ?3, join_code = ?4, payload_json = ?5,
             revision = revision + 1, publish_revision = publish_revision + 1
           WHERE league_id = ?1 AND publish_revision = ?2`,
          w.leagueId,
          w.expected,
          w.publishedId,
          w.joinCode,
          JSON.stringify(w.payload)
        )
      ])
      return results[results.length - 1].meta.changes > 0
    },

    async saveSettings(leagueId, joinCodeOnly, joinCode) {
      await run(
        `UPDATE leagues SET join_code_only = ?2, join_code = ?3, revision = revision + 1
         WHERE league_id = ?1`,
        leagueId,
        Number(joinCodeOnly),
        joinCode
      ).run()
    },

    async deleteLeague(leagueId) {
      await db.batch([
        run('DELETE FROM leagues WHERE league_id = ?1', leagueId),
        run('DELETE FROM verifications WHERE league_id = ?1', leagueId)
      ])
    },

    async listEntries(leagueId) {
      const { results } = await run(
        `${SELECT_ENTRIES} WHERE e.league_id = ?1 ORDER BY e.name, e.id`,
        leagueId
      ).all<EntryRecord>()
      return results.map(toEntry)
    },

    async saveEntry(e, guard) {
      const condition = `${PUBLISH_GUARD}
        AND NOT EXISTS (SELECT 1 FROM round_locks
          WHERE league_id = ?1 AND round IN (SELECT value FROM json_each(?3)))
        AND ${
          guard.version === null
            ? 'NOT EXISTS (SELECT 1 FROM entries WHERE league_id = ?1 AND (id = ?4 OR user_id = ?5))'
            : 'EXISTS (SELECT 1 FROM entries WHERE id = ?4 AND league_id = ?1 AND version = ?5)'
        }`
      const guarded = [
        e.leagueId,
        guard.publishRevision,
        JSON.stringify(guard.rounds),
        e.id,
        guard.version ?? e.userId
      ]
      const fields = [
        e.name,
        JSON.stringify(e.picks),
        JSON.stringify(e.roundPicks),
        e.tiebreakGuess,
        e.bracketRevision
      ]
      const results = await db.batch([
        run(`${BUMP} AND ${condition}`, ...guarded),
        guard.version === null
          ? run(
              `INSERT INTO entries (id, league_id, user_id, name, picks_json, round_picks_json,
                 tiebreak_guess, bracket_revision, version)
               SELECT ?4, ?1, ?5, ?6, ?7, ?8, ?9, ?10, 1 WHERE ${condition}`,
              ...guarded,
              ...fields
            )
          : run(
              `UPDATE entries SET name = ?6, picks_json = ?7, round_picks_json = ?8,
                 tiebreak_guess = ?9, bracket_revision = ?10, version = version + 1
               WHERE id = ?4 AND ${condition}`,
              ...guarded,
              ...fields
            )
      ])
      return results[1].meta.changes > 0
    },

    async lockEntry(e, locks, publishRevision) {
      const rows = JSON.stringify(locks)
      const condition = `${PUBLISH_GUARD}
        AND NOT EXISTS (SELECT 1 FROM round_locks WHERE league_id = ?1
          AND round IN (SELECT json_extract(value, '$.round') FROM json_each(?3)))
        AND EXISTS (SELECT 1 FROM entries WHERE id = ?4 AND league_id = ?1 AND version = ?5)`
      const guarded = [e.leagueId, publishRevision, rows, e.id, e.version]
      const results = await db.batch([
        run(`${BUMP} AND ${condition}`, ...guarded),
        run(
          `INSERT OR IGNORE INTO entry_locks (entry_id, round, locked_at)
           SELECT ?4, json_extract(value, '$.round'), json_extract(value, '$.at')
           FROM json_each(?3) WHERE ${condition}`,
          ...guarded
        ),
        run(`UPDATE entries SET version = version + 1 WHERE id = ?4 AND ${condition}`, ...guarded)
      ])
      return results[2].meta.changes > 0
    },

    async deleteGuest(leagueId, entryId) {
      const results = await db.batch([
        run(
          `${BUMP} AND EXISTS (SELECT 1 FROM entries
             WHERE id = ?2 AND league_id = ?1 AND user_id IS NULL)`,
          leagueId,
          entryId
        ),
        run(
          'DELETE FROM entries WHERE id = ?2 AND league_id = ?1 AND user_id IS NULL',
          leagueId,
          entryId
        )
      ])
      return results[0].meta.changes > 0
    },

    async purge(now, verificationsBefore) {
      const [leagues] = await db.batch<{ league_id: string }>([
        // RETURNING counts leagues only; `meta.changes` would include the cascades.
        run('DELETE FROM leagues WHERE purge_at <= ?1 RETURNING league_id', now),
        run('DELETE FROM verifications WHERE created_at < ?1', verificationsBefore)
      ])
      return { leagues: leagues.results.length }
    }
  }
}
