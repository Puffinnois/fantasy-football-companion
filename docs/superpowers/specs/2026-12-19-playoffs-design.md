# Playoffs — bracket, custom formats and bracket challenge — design

**Date:** 2026-12-19 · **Status:** approved 2026-12-19, built 2026-12-20 (v0.40.0; service deployed 2026-12-20) · **Plans:** PO1 (live Sleeper bracket), PO2 (custom brackets), PO3 (share codes + bracket challenge, local), PO4 (odds and what-ifs), PO5 (online service: live shared picks)

**Sources:**

- The brainstorm of 2026-12-19 (user decisions in §1).
- The code that exists today: league settings (`src/shared/rules.ts`), the matchups sync (`src/main/sync/matchupsSync.ts`), the scoring engine (`src/main/scoring/engine.ts`), the lineup model (`src/main/lineup/`).
- Sleeper's public API, read on 2026-12-19 for the user's own 16-team league (§3.1). Every Sleeper fact below was observed there unless marked "to check".

**Goal.** A **Playoffs** page that shows the league's Sleeper bracket as it is, and lets a league run a playoff Sleeper cannot model: a different field, seeds, byes, round format or scoring. The custom bracket is the league's **real** playoff, scored automatically from the points Sleeper already reports. On top of either bracket, a **bracket challenge**: each league member picks who advances, and a leaderboard ranks them.

**Motivating case.** The user's league has 16 teams. Sleeper gives it a 6-team winners bracket (two byes) and an 8-team consolation bracket: 14 teams, with two teams in no bracket at all. The league wants a format where all 16 play.

**Constraint.** The bracket, custom formats and a local challenge work with no server and no account. The online service (PO5) is an added sync layer; the page stays usable when it is unreachable.

## 1. Decisions

| Topic         | Decision                                                                                                                                                                                             |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Two kinds     | **Sleeper bracket:** read from Sleeper on every sync, never edited. **Custom brackets:** saved, editable, created blank or copied from the Sleeper one. A sync can never overwrite a custom bracket. |
| Official      | One custom bracket per league and season can be marked **official**. The page opens on it; the Sleeper bracket becomes the second tab.                                                               |
| Results       | Derived, not stored. A custom bracket's results are computed from stored weekly points each time; only commissioner overrides are stored. The Sleeper bracket shows Sleeper's own winners (§3.1).    |
| Customisation | Field, seeds, byes, round format, scoring rules, which lineup counts, tiebreakers, seed bonus, manual results (§4).                                                                                  |
| Challenge     | Works on either bracket. Full-bracket or round-by-round. Local first, with share codes; live through the online service later (§6, §8).                                                              |
| Sharing       | **Share codes** first (text pasted in the league chat), then an **online service** for live updates. The same packaged data serves both (§7).                                                        |
| Identity      | No email, no password. A member proves a Sleeper account by putting a short code in their Sleeper team name, which the service reads back from Sleeper (§8.2).                                       |
| Build order   | Everything works on one machine before the online service is added (§12).                                                                                                                            |

## 2. Architecture

```
Sleeper API ── sync ──► companion.db ──► bracket engine (main, pure) ──► IPC ──► Playoffs screen
  winners_bracket          brackets            generate · resolve                 bracket · detail panel
  losers_bracket           matchups            score · standings                  customise · challenge
  matchups (exists)        challenges          challenge scoring · odds
                               ▲                      │
                               │                share codes (§7)
                               └── online service (PO5, §8): published bracket, entries, picks
```

- **`src/main/playoffs/`** holds the engine: pure functions over a bracket, the league's weekly points and the rules. No database access inside it, so it is tested with plain data.
- **`src/shared/playoffs.ts`** holds the types and the share-code format, used by main, renderer and the service.
- **Renderer:** a `playoffs` screen in `TopNav`, after `league`, with an Edition masthead like the other fantasy screens.

## 3. Data from Sleeper

### 3.1 What Sleeper gives (observed 2026-12-19)

| Fact                                                                                                                                                                     | Consequence                                                                                                                                           |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /league/{id}/winners_bracket` and `/losers_bracket` return matches `{ r, m, t1, t2, w, l, t1_from, t2_from, p }`.                                                   | `r` round, `m` match id, `t1`/`t2` roster ids, `w`/`l` winner and loser once decided, `*_from: { w \| l: m }` feeds, `p` the place the match decides. |
| Teams are roster ids. There are no seed numbers.                                                                                                                         | Seeds are computed by the app from regular-season standings (§3.3).                                                                                   |
| A bye is a team that first appears in round 2 with no round-1 match.                                                                                                     | Byes are drawn from the shape, not from a field.                                                                                                      |
| The league has `bracket_overrides_id`: a commissioner can override the bracket in Sleeper.                                                                               | The Sleeper bracket trusts `w`/`l`; the app does not recompute its winners.                                                                           |
| `GET /league/{id}/matchups/{week}` in a playoff week returns **all 16 rosters** with `points` and `starters`, including the two teams in no bracket (`matchup_id` null). | A custom bracket can score any pairing of any teams from data the app already syncs.                                                                  |
| Matchup rows also carry `players_points`, `starters_points` and `custom_points`.                                                                                         | `players_points` is stored (new column) so "best possible lineup" can be scored in league scoring without re-scoring.                                 |
| League settings carry `playoff_seed_type`, `playoff_type` and `league_average_match`, next to the three playoff settings already mapped.                                 | Mapped into `LeagueSettings`. Their exact meanings (re-seeding, consolation type, median game) are **to check** in PO1.                               |
| League users carry `is_owner` and `metadata.team_name`. The league has 17 users for 16 rosters (a co-owner).                                                             | `is_owner` identifies the commissioner. `team_name` is what the Sleeper proof reads (§8.2).                                                           |

### 3.2 Sync

- **New step `sleeper:bracket:{season}`:** fetches both brackets on every refresh once the league is within one week of its playoff start, and stores them as the league's Sleeper bracket.
- **Sleeper client:** `getWinnersBracket(leagueId)` and `getLosersBracket(leagueId)`; an empty or missing answer means "not published yet".
- **Matchups:** store `players_points`.
- **Fix found while reading the data.** A week fetched while it was in progress is kept for 30 days as if it were final. In the user's database, weeks 11 and 13 hold about 100 points in total where Sleeper has about 1,700. The rule becomes: a past week is skipped only if it was stored **after** that week ended. Standings and every playoff score depend on this, so it ships in PO1.

### 3.3 Standings and seeds

- Standings are computed from stored matchups for weeks before the playoff start: wins, losses, ties, points for, points against, plus the median game when `league_average_match` is on.
- Default order: wins, then points for. This is the seed shown on the Sleeper bracket.
- If the computed seeds do not fit the Sleeper bracket's shape (for example a bye team that is not a top seed), the page shows the bracket as Sleeper gives it and hides seed numbers, with a note. Divisions are out of scope (§13).

## 4. The bracket model

### 4.1 Types (in `src/shared/playoffs.ts`)

```ts
type Slot = { seed: number } | { rosterId: number } | { winnerOf: string } | { loserOf: string }

interface BracketRound {
  section: 'main' | 'consolation'
  index: number // 1-based within the section
  weeks: number[] // one or two NFL weeks
  kind: 'h2h' | 'points' // points: top `advance` scorers go through, no pairings
  advance?: number // for kind 'points'
}

interface BracketMatch {
  id: string
  section: 'main' | 'consolation'
  round: number
  a: Slot
  b: Slot
  place?: number // the place this match decides (1 = final, 3 = third place)
}

interface BracketFormat {
  seedRule: 'record' | 'pointsFor' | 'allPlay' | 'strength' | 'manual'
  reseed: boolean // re-pair by seed after each round
  scoring:
    { kind: 'league' } | { kind: 'preset'; preset: 'ppr' | 'half' | 'standard' } | { kind: 'rules' }
  lineup: 'starters' | 'optimal' | 'startersElseOptimal'
  seedBonus: number // points added per round to the higher seed, 0 by default
  tiebreakers: ('bench' | 'higherSeed' | 'seasonPoints')[]
}

interface Bracket {
  id: string
  leagueId: string
  season: number
  name: string
  source: 'sleeper' | 'custom'
  official: boolean
  entrants: { rosterId: number; seed: number }[]
  rounds: BracketRound[]
  matches: BracketMatch[]
  format: BracketFormat
  overrides: { matchId: string; winner: number; note: string }[]
  revision: number // bumped on every structural edit
}
```

The Sleeper bracket is mapped into the same shape (`source: 'sleeper'`), so one renderer and one challenge engine serve both.

### 4.2 Generator

`generateBracket(entrants, options)` builds a custom bracket from a few choices:

- **Field:** any number of teams from 2 to the whole league, in seed order. Teams that missed Sleeper's bracket are ordinary entrants.
- **Byes:** in a head-to-head first round, the number of byes follows from the field size (top seeds get them). To change who has a bye, swap seeds. To avoid byes, pick a field that is a power of two (16 → none) or open with a points round.
- **Points round:** any round can be `points`: of the teams still in, the top `advance` scorers go through. Example for 16 teams in three weeks: a points round 16 → 4 in week 15, semi-finals in week 16, final in week 17.
- **Weeks:** a start week and one or two weeks per round. The generator refuses a format that runs past week 18 and warns when it uses week 18 (NFL teams rest starters).
- **Placement:** third-place game on or off; a consolation section on or off, fed by first-round losers or by the teams left out.
- **Play-in:** a preset: a field of N+1 or N+2 where the last seeds play for the last spot.

After generation, the editor (§9.3) allows direct changes: swap two seeds, replace a team, change a round's weeks or kind. Any structural edit bumps `revision`.

### 4.3 Resolving and scoring

`resolveBracket(bracket, weekScores, nflWeek)` returns every match with its two teams, scores, state and winner.

- **Round score** of a team: the sum over the round's weeks of its week score, plus `seedBonus` if it is the higher seed.
- **Week score** depends on `format.scoring` and `format.lineup`:

| Scoring         | Lineup   | Source                                                                                           |
| --------------- | -------- | ------------------------------------------------------------------------------------------------ |
| league          | starters | Sleeper's `points` for the roster and week (includes commissioner corrections).                  |
| league          | optimal  | Sleeper's `players_points`, placed by `optimalLineup` over the league's roster slots.            |
| preset or rules | either   | Each player's stat line scored by `scoreStatLine` under those rules, then summed for the lineup. |

- **`startersElseOptimal`:** starters are used unless the team left a starting slot empty or started a player who was out all week; then the optimal lineup is used. This covers a manager on a Sleeper bye who did not set a lineup.
- **State:** `scheduled` (first week not started), `live`, `final` (the NFL week is past the round's last week). Winners exist only for `final` matches.
- **Ties** are broken by `format.tiebreakers` in order; the last resort is always the higher seed.
- **Overrides** (custom brackets only) replace the computed winner and are marked on the match.
- **Re-seeding:** when `reseed` is on, later rounds are paired after each round ends (best remaining seed against worst), so later matches show "to be decided" until then.
- **Future rounds** show the lineup model's projected week total for each known team, labelled as a projection.

## 5. Storage (migration 015)

| Table               | Holds                                                                                                                                                                                       |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `brackets`          | One row per bracket: id, league, season, name, source, official, `bracket_json` (the `Bracket`), `published_id` (PO5), timestamps. One Sleeper row per league and season, replaced on sync. |
| `challenges`        | One per bracket: mode, points per round, upset bonus, tiebreak on or off, lock times per round.                                                                                             |
| `challenge_entries` | One per participant: name, Sleeper user id if known, `picks_json`, tiebreak guess, `locked_at`, origin (`local`, `code`, `service`).                                                        |
| `matchups`          | New column `players_points_json`.                                                                                                                                                           |

A unique index allows one official bracket per league and season.

## 6. Bracket challenge

- **Modes.** _Full bracket:_ every pick is made before round 1. _Round by round:_ picks are made before each round, for that round only. Brackets with re-seeding or a points round allow round by round only, since later pairings are unknown.
- **Picks.** For a head-to-head match, the team that advances. For a points round, the set of teams that go through.
- **Lock.** A round's picks lock at the first NFL kickoff of its first week (from the `games` table). Full-bracket entries lock at round 1.
- **Points.** Per correct pick, by round: 1, 2, 4, 8 by default, editable. Optional upset bonus: the seed difference when the lower seed was picked and won. In a points round, one point per correct team.
- **Tiebreak.** Guess the combined score of the final; closest wins.
- **Leaderboard.** Points, correct picks, most points still possible, tiebreak guess. Selecting an entry draws its picks on the bracket, right and wrong marked.
- **House entry.** The app's own favourites (by projection, or by odds once PO4 exists) appear as a marked benchmark that does not take a rank.
- **Scope.** The main section only; consolation picks are out of scope for the first version.
- **Local use (PO3).** The commissioner keeps the challenge on their machine. Members with the app send a pick code (§7); for anyone else the commissioner types the picks in. Lock times are enforced by the commissioner's app at import: a pick code imported after the lock is refused unless the commissioner overrides it, which is shown on the entry.

## 7. Share codes

- A share code is the JSON payload, compressed and base64url-encoded, with a prefix and version: `FCB1.` a bracket (with its challenge settings), `FCP1.` one entry's picks, `FCS1.` the standings of a challenge (so members can see the leaderboard).
- Each payload carries the league id, season, bracket id and `revision`. Import refuses a code for another league, and a pick code made for an older revision of the bracket.
- Codes are validated against a schema on import; nothing in a code is executed or trusted beyond its fields.
- The page offers "Copy code" and "Import code". It also exports the bracket as an image for the league chat.
- The payloads are the same objects the online service stores, so PO5 adds transport, not a second format.

## 8. Online service (PO5)

### 8.1 What it is

A small serverless API with a database, kept in `server/` in this repository as its own package. Proposed host: Cloudflare Workers with D1; free-tier limits and terms are **to check** when PO5 is planned. It stores published brackets, challenges and entries. It holds no stats, no rosters and no scores: each app computes results from its own Sleeper sync.

### 8.2 Identity: proof through Sleeper

1. The app sends the member's Sleeper user id and league id. The service checks with Sleeper that the user is in the league, and returns a short code such as `FC-4821`.
2. The member adds the code to their Sleeper team name. The app shows where.
3. The app asks the service to verify. The service reads the league's users from Sleeper and looks for the code in that user's `team_name`.
4. On success the service issues a device token for that user and league. The app stores it with Electron `safeStorage`; the service keeps only its hash. The member can change the team name back.

- The commissioner is the league user with `is_owner`. Only a verified commissioner can publish or change the official bracket and the challenge, and add guest entries by name.
- One entry per league user, so a co-owner has their own.
- A lighter option, left to the league: the commissioner switches a league to "join code only", where a member claims their team with the league's join code and the commissioner can undo a claim.

### 8.3 Behaviour

- **Publish.** The commissioner's app sends the official bracket, the challenge settings and the lock times. The service returns a published id and a join code.
- **Discover.** Another member's app asks the service for a published bracket by Sleeper league id and season when the Playoffs page opens, or takes a join code.
- **Pick and lock.** Picks are saved as a draft on the service and can change until the member locks or the round's lock time passes. The service enforces lock times with its own clock.
- **Visibility.** Before a round locks, other members see only who has locked, not what they picked. After the lock, all picks for that round are visible.
- **Updates.** While the page is open, the app asks for changes every 60 seconds with the last revision it has; an unchanged answer is empty. No permanent connection.
- **Offline.** The last fetched state is cached locally and shown with its age. A lock needs the service; share codes remain as the fallback.
- **Compatibility.** Every request carries an API version; the service answers "update required" to versions it no longer supports, and the page says so.

### 8.4 Privacy and abuse

- Stored: Sleeper league id, Sleeper user ids, display and team names, picks, token hashes. No email, password or IP address in the database.
- A league's data is deleted on the commissioner's request and automatically six months after the season ends.
- Rate limits per token and per address; verification attempts are limited per user; a league must exist on Sleeper to be published.
- The service address ships in the app. It is treated as public: every write needs a valid token, and every payload is schema-checked.

## 9. The Playoffs screen

To be mocked in Claude Design before the screen plans are written, as with the other Edition screens.

### 9.1 Layout

- **Masthead:** league, season, current round, and the bracket switcher: the official bracket (if any), "Sleeper", other saved brackets, "New bracket".
- **Centre:** the bracket. Rounds as columns with their weeks, byes shown as such, a points round as a ranked list with a cut line. Tabs for the main and consolation sections. My team is highlighted along its path.
- **Right panel**, one of: the selected matchup (both lineups, player scores or projections, which lineup rule applied, tiebreak or override notes; a link to the Lineup screen for that week); **Customise** (custom brackets); **Challenge**.
- **Change chips** under the masthead on a custom bracket: each difference from the Sleeper bracket ("16 teams", "no byes", "half-PPR", "seeds 3 ↔ 5"), with "Reset to Sleeper".

### 9.2 States

- Before Sleeper publishes its bracket: a projected bracket from current standings, marked "projected", for the Sleeper tab and for new custom brackets.
- No playoff settings at all: the page explains that and offers "New bracket".
- Off-season: the last season's brackets, read only.

### 9.3 Customise panel

Sections in this order: Field (team list with seeds; drag to reorder, add, remove), Format (rounds, kinds, weeks, third place, consolation, re-seed), Scoring (rules, lineup, seed bonus, tiebreakers), Results (overrides). Structural edits are refused once a round is final unless the commissioner confirms, since they change results and invalidate picks made on the old revision.

## 10. Odds and what-ifs (PO4)

- **Title odds.** A simulation of the remaining rounds: each team's week score is drawn around its projected total, with a spread taken from its own weekly scores this season. Each team gets a chance to advance per round and to win. Odds refresh when a week turns final; in-week live odds are out of scope.
- **What if.** Picking a winner by hand in a what-if copy shows the bracket and odds that follow. A what-if copy is a custom bracket that can never be official.
- **My path.** Likely opponents round by round, and the results elsewhere that help.
- **Alternate seeding.** "Who would be in, and where, under this seed rule" before the playoffs start.

## 11. Testing

- **Engine:** generator shapes for 4 to 16 teams, byes, points rounds, two-week rounds, re-seeding; scoring under each scoring and lineup combination; tiebreakers; overrides; the Sleeper mapping, with the user's bracket of 2026-12-19 as a fixture.
- **Standings:** against a season of stored matchups, including the median game.
- **Sync:** the stale-week fix; bracket step with empty, partial and decided brackets.
- **Challenge:** points, upset bonus, most-possible, tiebreak, locks, late pick codes.
- **Share codes:** round trip, wrong league, old revision, malformed input.
- **Service:** verification against a fake Sleeper, lock enforcement by server clock, visibility before and after lock, rate limits, version refusal.
- **Screen:** component tests for the bracket, the points round, the customise panel and the leaderboard.

## 12. Plans

| Plan | Delivers                                                                                                                                             |
| ---- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| PO1  | Bracket sync, the stale-week fix, new settings, standings and seeds, the shared model, migration, the Playoffs screen read-only with matchup detail. |
| PO2  | Generator, customise panel, scoring and lineup rules, tiebreakers, overrides, official bracket, change chips.                                        |
| PO3  | Share codes, image export, the challenge on one machine with pick codes and the leaderboard.                                                         |
| PO4  | Title odds, what-if copies, my path, alternate seeding.                                                                                              |
| PO5  | The online service, Sleeper proof, publish and discover, live picks.                                                                                 |

The 2026 playoffs are in week 15 of 17 today, so at most PO1 can be useful this season; the custom formats and the challenge are aimed at the 2027 playoffs. A custom bracket can still be created now and scored from week 15, since Sleeper reports every team's points.

## 13. Out of scope

- Writing anything to Sleeper: the app cannot change Sleeper's bracket, matchups or standings.
- Divisions and division-winner seeding.
- Double elimination, and byes that span more than one round.
- Consolation picks in the challenge.
- Prizes, payments and dues.
- Past seasons' brackets from `previous_league_id` (a later addition).

## 14. Risks

- **Lineups set for the wrong opponent.** In a custom bracket, managers see a different opponent, or none, in the Sleeper app. The page states each week's real pairing, and the image export exists to post it.
- **Unset lineups.** Teams Sleeper treats as eliminated may stop setting lineups; `startersElseOptimal` is the default for custom brackets.
- **Sleeper's seeding rules.** Sleeper's own tiebreakers may differ from wins-then-points; the Sleeper tab falls back to showing no seed numbers (§3.3).
- **The online service is a new kind of dependency.** It needs upkeep, and it is the first part of the app that stores anything outside the user's machine. It comes last and nothing else depends on it.
- **Proof by team name** depends on Sleeper keeping `team_name` public in the league users endpoint.

## 15. To decide at approval

1. Whether PO1 should be built now for the last two weeks of this season, or everything waits for 2027.
2. Challenge entries: one per league user (proposed), or one per team.
3. The host for the online service (proposed: Cloudflare Workers + D1), or leave it open until PO5.
4. Whether a round in week 18 is allowed with a warning (proposed) or refused.
