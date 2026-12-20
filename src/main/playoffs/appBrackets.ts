import { randomUUID } from 'node:crypto'
import { withTransaction } from '@main/db/connection'
import {
  deleteBracket,
  listBrackets,
  saveBracket,
  setOfficialBracket
} from '@main/db/repos/brackets'
import { getChallenge } from '@main/db/repos/challenges'
import { teamName, teamStrengths } from '@main/lineup/build'
import type { Bracket, SeedRule, Slot, StandingRow, TeamOdds } from '@shared/playoffs'
import type {
  BracketSummary,
  BracketView,
  MatchDetail,
  MatchTeamWeek,
  NewBracketInput,
  PlayoffsOverview
} from '@shared/playoffsApi'
import type { PlayoffsContext } from './appContext'
import { teamWeekDetail, weeklySpread } from './appScores'
import { changesFrom, checkCustom, cleanCustom, structureOf } from './appViews'
import { generateBracket, week18Warning } from './generate'
import { simulateOdds } from './odds'
import { seedBy } from './standings'

const NO_LEAGUE: PlayoffsOverview = {
  leagueId: null,
  season: 0,
  nflWeek: 0,
  seasonComplete: false,
  teams: [],
  standings: [],
  brackets: [],
  defaultBracketId: null,
  sleeper: { startWeek: null, teams: null, published: false }
}

export interface BracketMethods {
  overview(): PlayoffsOverview
  bracket(bracketId: string): BracketView
  matchDetail(bracketId: string, matchId: string): MatchDetail
  seeds(rule: SeedRule): StandingRow[]
  preview(input: NewBracketInput): BracketView
  create(input: NewBracketInput): BracketView
  copy(bracketId: string, name: string): BracketView
  save(bracket: Bracket): BracketView
  remove(bracketId: string): void
  setOfficial(bracketId: string | null): void
  setOverride(bracketId: string, matchId: string, winner: number | null, note: string): BracketView
  odds(bracketId: string): TeamOdds[]
}

/** Playoffs spec §4.2, §9, §10: the overview, the bracket views and the custom brackets. */
export function bracketMethods(app: PlayoffsContext): BracketMethods {
  const { db } = app.deps

  const viewOf = (bracket: Bracket, projected = false): BracketView => {
    const base = bracket.source === 'custom' ? app.sleeper()?.bracket : undefined
    return {
      bracket,
      resolved: app.compute(bracket).resolved,
      projected,
      changes: base ? changesFrom(base, bracket) : [],
      week18Warning: week18Warning(bracket)
    }
  }
  const view = (bracketId: string): BracketView => {
    const { bracket, projected } = app.find(bracketId)
    return viewOf(bracket, projected)
  }
  const store = (bracket: Bracket): BracketView => {
    saveBracket(db, bracket, app.now())
    return view(bracket.id)
  }

  const build = (input: NewBracketInput, id: string): Bracket => {
    const { leagueId, season, seeds } = app.data()
    const field = new Set(input.rosterIds)
    const leftOut = seeds.map((s) => s.rosterId).filter((r) => !field.has(r))
    const name = input.name.trim() || 'New bracket'
    const bracket = generateBracket({ ...input, id, leagueId, season, name, leftOut })
    const clean = cleanCustom(bracket)
    checkCustom(app.data(), clean)
    return clean
  }

  return {
    overview() {
      const data = app.dataOrNull()
      if (!data) return NO_LEAGUE
      const { leagueId, season, settings } = data
      const stored = listBrackets(db, leagueId, season)
      const sleeper = app.sleeper()
      const all = [...stored]
      if (sleeper?.projected) all.splice(all.filter((b) => b.official).length, 0, sleeper.bracket)
      return {
        leagueId,
        season,
        nflWeek: data.nflWeek,
        seasonComplete: data.seasonComplete,
        teams: data.teams.map((t) => ({
          rosterId: t.rosterId,
          name: teamName(t),
          avatar: t.avatar,
          isMe: t.isMe
        })),
        standings: data.seeds,
        brackets: all.map((b): BracketSummary => ({
          id: b.id,
          name: b.name,
          source: b.source,
          official: b.official,
          revision: b.revision,
          hasChallenge: getChallenge(db, b.id) !== null
        })),
        defaultBracketId: stored.find((b) => b.official)?.id ?? sleeper?.bracket.id ?? null,
        sleeper: {
          startWeek: settings?.playoffStartWeek || null,
          teams: settings?.playoffTeams || null,
          published: sleeper?.projected === false
        }
      }
    },

    bracket: view,

    matchDetail(bracketId, matchId) {
      const { bracket } = app.find(bracketId)
      const { scores, resolved } = app.compute(bracket)
      const match = resolved.matches.find((m) => m.id === matchId)
      if (!match) throw new Error('This match is not in the bracket.')
      const side = (rosterId: number | null, week: number): MatchTeamWeek | null => {
        if (rosterId === null) return null
        const score = scores.find((s) => s.rosterId === rosterId && s.week === week) ?? null
        return teamWeekDetail(db, app.data(), bracket, rosterId, week, score)
      }
      return {
        bracketId,
        matchId,
        weeks: match.weeks.map((week) => ({
          week,
          a: side(match.a.rosterId, week),
          b: side(match.b.rosterId, week)
        }))
      }
    },

    seeds(rule) {
      const data = app.data()
      // "Manual" starts from the order the league already has.
      if (rule === 'manual') return data.seeds
      if (rule !== 'strength') return seedBy(rule, data.standings)
      const strength = Object.fromEntries(
        teamStrengths(data.lineup()).flatMap((t) =>
          t.rosTotal === null ? [] : [[t.rosterId, t.rosTotal]]
        )
      )
      if (Object.keys(strength).length === 0)
        throw new Error(
          'Team strengths are not known: no projections are stored for the weeks left.'
        )
      return seedBy(rule, data.standings, strength)
    },

    preview: (input) => viewOf(build(input, 'preview')),
    create: (input) => store(build(input, randomUUID())),

    copy(bracketId, name) {
      const { bracket } = app.find(bracketId)
      const seedOf = new Map(bracket.entrants.map((e) => [e.rosterId, e.seed]))
      // Sleeper names teams; by seed, the copy follows when seeds are swapped.
      const slot = (s: Slot): Slot => {
        const seed = 'rosterId' in s ? seedOf.get(s.rosterId) : undefined
        return seed === undefined ? s : { seed }
      }
      const copied = cleanCustom({
        ...bracket,
        id: randomUUID(),
        name: name.trim() || `${bracket.name} (copy)`,
        matches: bracket.matches.map((m) => ({ ...m, a: slot(m.a), b: slot(m.b) })),
        revision: 1
      })
      checkCustom(app.data(), copied)
      return store(copied)
    },

    save(input) {
      const stored = app.findCustom(input.id, 'edited')
      const next = cleanCustom({
        ...input,
        leagueId: stored.leagueId,
        season: stored.season,
        name: input.name.trim()
      })
      checkCustom(app.data(), next)
      const matches = new Set(next.matches.map((m) => m.id))
      const teams = new Set(next.entrants.map((e) => e.rosterId))
      const changed = structureOf(next) !== structureOf(cleanCustom(stored))
      return store({
        ...next,
        official: stored.official,
        overrides: next.overrides.filter((o) => matches.has(o.matchId) && teams.has(o.winner)),
        revision: stored.revision + (changed ? 1 : 0)
      })
    },

    remove(bracketId) {
      deleteBracket(db, app.findCustom(bracketId, 'deleted').id)
    },

    setOfficial(bracketId) {
      const { leagueId, season } = app.data()
      if (bracketId !== null) app.findCustom(bracketId, 'made official')
      withTransaction(db, () => setOfficialBracket(db, leagueId, season, bracketId))
    },

    setOverride(bracketId, matchId, winner, note) {
      const bracket = app.findCustom(bracketId, 'given other results')
      const overrides = bracket.overrides.filter((o) => o.matchId !== matchId)
      if (winner !== null) {
        const match = app.compute(bracket).resolved.matches.find((m) => m.id === matchId)
        if (!match) throw new Error('This match is not in the bracket.')
        if (match.a.rosterId === null || match.b.rosterId === null)
          throw new Error('The two teams of this match are not known yet.')
        if (winner !== match.a.rosterId && winner !== match.b.rosterId)
          throw new Error('That team does not play in this match.')
        overrides.push({ matchId, winner, note: note.trim() })
      }
      return store({ ...cleanCustom({ ...bracket, overrides }), official: bracket.official })
    },

    odds(bracketId) {
      const { bracket } = app.find(bracketId)
      const { scores, ctx } = app.compute(bracket)
      return simulateOdds({ bracket, scores, ctx, spread: weeklySpread(app.data()) })
    }
  }
}
