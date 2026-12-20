/** Playoffs screen fixtures: brackets and results from the real engine, as main would send them. */
import type {
  Bracket,
  ChallengeEntry,
  ChallengeSettings,
  GenerateOptions,
  LeaderboardRow,
  ResolveContext,
  ResolvedBracket,
  TeamWeekScore
} from '@shared/playoffs'
import { DEFAULT_BRACKET_FORMAT } from '@shared/playoffs'
import type {
  BracketView,
  ChallengeView,
  NewBracketInput,
  OnlineMember,
  OnlinePublished,
  OnlineState,
  PlayoffsOverview,
  PlayoffsTeam
} from '@shared/playoffsApi'

// The engine lives in main, outside the renderer's tsconfig: named as strings, typed here.
const generateModule: string = '@main/playoffs/generate'
const resolveModule: string = '@main/playoffs/resolve'
const challengeModule: string = '@main/playoffs/challenge'
export const { generateBracket, mainField } = (await import(generateModule)) as {
  generateBracket: (o: GenerateOptions) => Bracket
  mainField: (b: Bracket) => number[]
}
export const { resolveBracket } = (await import(resolveModule)) as {
  resolveBracket: (b: Bracket, s: TeamWeekScore[], c: ResolveContext) => ResolvedBracket
}
export const { leaderboard, validateEntry } = (await import(challengeModule)) as {
  leaderboard: (
    b: Bracket,
    r: ResolvedBracket,
    s: ChallengeSettings,
    e: ChallengeEntry[]
  ) => LeaderboardRow[]
  validateEntry: (
    b: Bracket,
    s: ChallengeSettings,
    e: ChallengeEntry,
    c?: { resolved?: ResolvedBracket }
  ) => { code: string; matchId?: string; round?: number }[]
}

/** Sixteen teams; roster id = place in the standings; I am Team 4. */
export const teams: PlayoffsTeam[] = Array.from({ length: 16 }, (_, i) => ({
  rosterId: i + 1,
  name: `Team ${i + 1}`,
  avatar: null,
  isMe: i + 1 === 4
}))
export const ids = (n: number): number[] => Array.from({ length: n }, (_, i) => i + 1)

export const input = (n: number, over: Partial<NewBracketInput> = {}): NewBracketInput => ({
  name: 'Our playoffs',
  rosterIds: ids(n),
  startWeek: 15,
  weeksPerRound: new Array<number>(Math.ceil(Math.log2(n))).fill(1),
  pointsRounds: {},
  thirdPlace: false,
  consolation: 'none',
  format: structuredClone(DEFAULT_BRACKET_FORMAT),
  ...over
})

export const bracketOf = (i: NewBracketInput, over: Partial<Bracket> = {}): Bracket => ({
  ...generateBracket({
    ...i,
    id: 'B1',
    leagueId: 'L1',
    season: 2026,
    leftOut: ids(16).filter((id) => !i.rosterIds.includes(id))
  }),
  ...over
})

/** Week scores where the better seed always scores more: 200 minus the roster id, week by week. */
export const scores = (nflWeek: number): TeamWeekScore[] =>
  ids(16).flatMap((rosterId) =>
    [15, 16, 17, 18].map((week) => ({
      rosterId,
      week,
      points: week <= nflWeek ? 200 - rosterId : 0,
      benchPoints: 10,
      projected: week < nflWeek ? null : 150 - rosterId,
      lineupUsed: 'starters' as const
    }))
  )

export const viewOf = (
  bracket: Bracket,
  nflWeek = 15,
  over: Partial<BracketView> = {}
): BracketView => ({
  bracket,
  resolved: resolveBracket(
    bracket,
    scores(nflWeek).filter((s) => s.week <= nflWeek || s.projected !== null),
    { nflWeek, seasonComplete: false, seasonPoints: {} }
  ),
  projected: false,
  changes: [],
  week18Warning: null,
  ...over
})

export const overviewOf = (over: Partial<PlayoffsOverview> = {}): PlayoffsOverview => ({
  leagueId: 'L1',
  season: 2026,
  nflWeek: 15,
  seasonComplete: false,
  teams,
  standings: ids(16).map((rosterId) => ({
    rosterId,
    wins: 16 - rosterId,
    losses: rosterId,
    ties: 0,
    pointsFor: 2000 - rosterId,
    pointsAgainst: 1800,
    allPlayWins: 0,
    allPlayLosses: 0,
    seed: rosterId
  })),
  brackets: [
    {
      id: 'B1',
      name: 'Our playoffs',
      source: 'custom',
      official: true,
      revision: 1,
      hasChallenge: false
    },
    {
      id: 'S1',
      name: 'Sleeper',
      source: 'sleeper',
      official: false,
      revision: 1,
      hasChallenge: false
    }
  ],
  defaultBracketId: 'B1',
  sleeper: { startWeek: 15, teams: 6, published: true },
  ...over
})

export const entryOf = (over: Partial<ChallengeEntry> = {}): ChallengeEntry => ({
  id: 'e1',
  name: 'Ana',
  sleeperUserId: null,
  picks: {},
  roundPicks: {},
  tiebreakGuess: null,
  lockedRounds: {},
  bracketRevision: 1,
  origin: 'local',
  house: false,
  lateAccepted: false,
  ...over
})

export const settingsOf = (over: Partial<ChallengeSettings> = {}): ChallengeSettings => ({
  bracketId: 'B1',
  mode: 'full',
  roundPoints: [1, 2, 4, 8],
  upsetBonus: false,
  tiebreak: true,
  locks: [],
  ...over
})

export const contestOf = (
  view: BracketView,
  entries: ChallengeEntry[],
  over: Partial<ChallengeView> = {}
): ChallengeView => {
  const settings = over.settings === undefined ? settingsOf() : over.settings
  return {
    bracketId: view.bracket.id,
    settings,
    allowedModes: ['full', 'byRound'],
    entries,
    staleEntries: [],
    leaderboard: settings ? leaderboard(view.bracket, view.resolved, settings, entries) : [],
    lockedRounds: [],
    ...over
  }
}

export const memberOf = (over: Partial<OnlineMember> = {}): OnlineMember => ({
  sleeperUserId: 'u1',
  displayName: 'ana',
  teamName: 'Team 4',
  commissioner: false,
  method: 'sleeper',
  ...over
})

export const publishedOf = (over: Partial<OnlinePublished> = {}): OnlinePublished => ({
  publishedId: 'P1',
  bracketId: 'B1',
  name: 'Our playoffs',
  revision: 1,
  isThis: true,
  installed: true,
  needsPublish: false,
  ...over
})

/** The online service set up, nobody signed in, nothing published. */
export const onlineOf = (over: Partial<OnlineState> = {}): OnlineState => ({
  configured: true,
  signedIn: false,
  me: null,
  commissioner: false,
  verification: null,
  published: null,
  joinCode: null,
  joinCodeOnly: false,
  rounds: [],
  members: [],
  entries: [],
  myEntryId: null,
  lastSyncAt: null,
  lastError: null,
  ...over
})
