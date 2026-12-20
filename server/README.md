# Playoffs service

The online half of the Playoffs bracket challenge (design: `docs/superpowers/specs/2026-12-19-playoffs-design.md`, §8). It stores one published bracket per league and season, its challenge settings, and the members' picks. It holds no stats, rosters or scores: each app works out results from its own Sleeper sync.

It is a package of its own, built for Cloudflare Workers with a D1 database. **Deployed since 2026-12-20** at `https://fantasycompanion-playoffs.puffinn.workers.dev` (the app's built-in address, `DEFAULT_PLAYOFFS_SERVICE`). The app's only contact with it is HTTP.

## Run and test

Node 22.19 or newer. Everything runs on this machine; no Cloudflare account or login is used.

```bash
cd server
npm install
npm run typecheck
npm test
```

The tests run inside Cloudflare's local runtime against a real local D1 database, with a fake Sleeper and a clock they control.

| Command                | What it does                                                                                                             |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `npm run dev`          | The service on `http://localhost:8787`, reading the real Sleeper. The local database is in `.wrangler/`.                 |
| `npm run fake-sleeper` | A fake Sleeper on port 8788: league `1000`, season 2026, users `11` (commissioner), `12`, `13`.                          |
| `npm run dev:fake`     | The service reading that fake Sleeper. Rename a team with `curl -X PUT localhost:8788/teams/12 -d 'My team FC-4821'`.    |
| `npm run smoke`        | Walks through the whole flow over HTTP; needs the two commands above running. It deletes league `1000` from the service. |
| `npm run bundle`       | Builds what would be deployed into `dist/`, without deploying.                                                           |

## Conventions

- JSON in and out. Types for every request and response are in [`src/api.ts`](src/api.ts); `BracketPayload` and `ChallengeEntry` come from [`../src/shared/playoffs.ts`](../src/shared/playoffs.ts).
- Every request except `GET /health` sends **`x-ffc-api-version: 1`**.
- Endpoints marked _token_ need **`authorization: Bearer <device token>`**. A token stands for one user in one league, so those endpoints take no league id.
- Success is always `200`. Any refusal is `{ "error": { "code", "message", "details"? } }`. Act on `code`; `message` is English, for logs.
- Times are ISO 8601 in UTC. `serverTime` is the service's clock, for a countdown that agrees with it.
- Unknown fields are dropped, not refused. Bodies are limited to 16 KB, or 64 KB for `PUT /published`.
- Call it from the main process: there are no CORS headers.

### Errors any endpoint can give

| Status | Code                  | Meaning, and what to do                                                                 |
| ------ | --------------------- | --------------------------------------------------------------------------------------- |
| 400    | `invalid_request`     | A field is missing or wrong; `details.path` names it when it is a field check.          |
| 400    | `version_required`    | The version header is missing or not a number.                                          |
| 400    | `version_unknown`     | The app is newer than the service; `details` has `min` and `max`.                       |
| 426    | `update_required`     | The app is too old. Show "update required".                                             |
| 401    | `unauthorized`        | No token, or one that was signed out, undone, or deleted with its league. Verify again. |
| 404    | `not_found`           | No such endpoint.                                                                       |
| 405    | `method_not_allowed`  | Wrong method.                                                                           |
| 409    | `conflict`            | Something changed at the same moment. Read `/state` and try again.                      |
| 413    | `payload_too_large`   | The body is over the limit.                                                             |
| 429    | `rate_limited`        | Too many requests; wait `retry-after` seconds (60).                                     |
| 500    | `internal`            | The service failed.                                                                     |
| 502    | `sleeper_unavailable` | The service had to ask Sleeper and got no answer.                                       |

## Signing in

### `POST /verify/start`

```jsonc
// request
{ "leagueId": "1000", "sleeperUserId": "12" }
// response
{
  "verificationId": "fcv_…", // secret: keep it in memory, never show it
  "code": "FC-4821", // show this one
  "expiresAt": "2026-12-20T05:00:00.000Z", // 30 minutes
  "attemptsLeft": 15,
  "teamName": "Aces" // now, or null; so the app can remind the member to put it back
}
```

Errors: `league_not_found` 404 · `not_in_league` 403 · `season_over` 410 · `too_many_attempts` 429 (10 codes an hour per Sleeper user).

### `POST /verify/check`

```jsonc
// request
{ "verificationId": "fcv_…" }
// response: the token is given this once; store it with safeStorage
{
  "token": "fct_…",
  "leagueId": "1000",
  "season": 2026,
  "member": {
    "sleeperUserId": "12",
    "displayName": "Ann",
    "teamName": "Aces",
    "commissioner": false,
    "method": "sleeper" // or "joinCode"
  }
}
```

Errors: `code_not_in_team_name` 403 (`details.attemptsLeft`, `details.teamName`: try again after the member saves) · `verification_expired` 410 · `too_many_attempts` 429 · `verification_not_found` 404 (unknown or already used) · `not_in_league` 403 · `league_not_found` 404.

Call it when the member presses a button, not in a loop: there are 15 tries per code. A member can have 10 devices per league; the oldest is signed out by the eleventh.

### `POST /claims` — the "join code only" mode

```jsonc
{ "joinCode": "ABCD-2345", "sleeperUserId": "12" } // → same response as /verify/check
```

Works only while the commissioner has `joinCodeOnly` on. Upper or lower case, spaces and dashes do not matter. Errors: `join_code_invalid` 404 · `join_code_disabled` 403 · `not_in_league` 403 · `already_claimed` 409 (someone holds this member: verify through Sleeper, or ask the commissioner to undo) · `proof_required` 403 (the commissioner, and anyone who has verified once, cannot be claimed) · `league_not_found` 404.

A later Sleeper proof of the same member signs out whoever claimed it.

### `GET /me` · _token_

`{ leagueId, season, member }`.

### `DELETE /me/token` · _token_

Signs out this device. `{}`.

## The published bracket

### `GET /published?leagueId=1000&season=2026` or `?joinCode=ABCD-2345`

No token needed. Anyone who knows the league id can read the bracket, never the entries or the join code.

```jsonc
{
  "publishedId": "…uuid…",
  "revision": 7,
  "joinCodeOnly": false,
  "payload": {/* BracketPayload */},
  "serverTime": "…"
}
```

Errors: `not_published` 404.

### `PUT /published` · _token, commissioner_

```jsonc
// request
{ "payload": {/* BracketPayload, challenge may be null */}, "replaceEntries": false }
// response
{ "publishedId": "…uuid…", "joinCode": "ABCD-2345", "revision": 8 }
```

The first call publishes, later calls republish; the id and join code stay the same. The service asks Sleeper again who the commissioner is, and refreshes stored names; members who left the league are signed out.

- `challenge.locks` needs every main round in `byRound` mode, and at least the first in `full` mode. `full` is refused when the bracket re-seeds or has a points round.
- **A round that has locked never opens again** for the same `bracket.id`: a later lock time for it is `round_locked` 409 (`details.rounds`). Before that, lock times can move.
- **Same `bracket.id`, changed structure** (revision, entrants, rounds or matches): entries stay and keep their older `bracketRevision`; early locks of rounds still open are lifted so members can pick again.
- **Another `bracket.id`:** entries and locks of the old bracket are deleted. If there are entries this needs `"replaceEntries": true`, otherwise `entries_exist` 409.

Other errors: `not_commissioner` 403 · `stale_bracket` 409 (a higher `bracket.revision` is published, in `details.revision`) · `league_not_found` 404 · `sleeper_unavailable` 502.

### `PATCH /settings` · _token, commissioner_

`{ "joinCodeOnly"?: boolean, "rotateJoinCode"?: boolean }` → `{ joinCodeOnly, joinCode, revision }`. Rotating makes a new join code and ends the old one; members already in stay in. Errors: `not_commissioner` · `not_published`.

### `POST /claims/undo` · _token, commissioner_

`{ "sleeperUserId": "12", "keepEntry"?: boolean }` → `{}`. Signs out a member who came in with the join code and, unless `keepEntry`, deletes their entry. Rotate the join code too if it leaked. Errors: `not_commissioner` · `not_claimed` 404 (no such member, or one verified through Sleeper).

### `DELETE /league?leagueId=1000` · _token, commissioner_

Deletes everything the service holds about the league, this token included. `leagueId` must repeat the token's league. `{}`. Works for the last known commissioner when Sleeper is down or has dropped the league. Errors: `not_commissioner`.

## Reading the state

### `GET /state?since=7` · _token_

Ask every 60 seconds while the page is open, with the last `revision` received. Leave `since` out the first time.

```jsonc
// nothing new
{ "changed": false, "revision": 7, "serverTime": "…" }
// anything new: always the whole state, to replace the old one
{
  "changed": true,
  "revision": 8,
  "serverTime": "…",
  "publishedId": "…",
  "joinCodeOnly": false,
  "joinCode": null, // the commissioner gets it
  "payload": {/* BracketPayload */},
  "rounds": [{ "round": 1, "at": "2026-12-18T01:15:00.000Z", "locked": true }], // main rounds; [] without a challenge
  "members": [/* Member, everyone who has joined */],
  "entries": [/* ChallengeEntry */],
  "myEntryId": null
}
```

Errors: `not_published` 404. After the league is deleted the token is gone too, so expect `unauthorized`.

What others see of an entry:

| When                        | Others see                                                                |
| --------------------------- | ------------------------------------------------------------------------- |
| Before the round's lock     | The name, and `lockedRounds[round]` if the member locked early. No picks. |
| After the round's lock time | All picks of that round; `lockedRounds[round]` is set for every entry.    |
| Tiebreak guess              | Opens with round 1 in `full` mode, with the last main round in `byRound`. |

`null` or missing picks in someone else's entry therefore mean "hidden or not made" until `rounds[].locked` is true. The caller's own entry is always complete, and the commissioner also sees guest entries in full.

A lock passing counts as a change, although nobody wrote anything.

## Picks

### `PUT /entry` · _token_

```jsonc
// request
{
  "bracketRevision": 1, // payload.bracket.revision the picks were made on
  "picks": { "S1": 1 }, // match id → roster id, main section only
  "roundPicks": { "1": [2, 4] }, // main points rounds only; fewer teams than `advance` is fine
  "tiebreakGuess": 240.5 // or null
}
// response
{ "entry": {/* ChallengeEntry */} }
```

Creates or replaces the caller's draft. It replaces every open round, so send all of them. Locked rounds may be repeated unchanged or left out; changing one is `round_locked` 409 (`details.rounds`) and then nothing is saved. The guess is stored as null when the challenge has no tiebreak.

Other errors: `stale_bracket` 409 (`details.revision`: load the state, show the new bracket, save again) · `no_challenge` 409 · `not_published` 404.

### `POST /entry/lock` · _token_

`{ "round": 1 }` → `{ entry }`. Locks the saved picks before their time; it cannot be undone. In `full` mode any round locks the whole bracket. The service does not ask for every match to be picked, so the app should warn. Errors: `entry_not_found` 404 (save first) · `nothing_to_lock` 409 · `round_locked` 409 (its time has passed) · `stale_bracket` 409 · `no_challenge` · `not_published`.

### Guest entries · _token, commissioner_

| Endpoint                 | Request                         | Response    |
| ------------------------ | ------------------------------- | ----------- |
| `POST /guests`           | `{ "name": "Dad" }`             | `{ entry }` |
| `PUT /guests/{id}`       | As `PUT /entry`, plus `"name"?` | `{ entry }` |
| `POST /guests/{id}/lock` | As `POST /entry/lock`           | `{ entry }` |
| `DELETE /guests/{id}`    |                                 | `{}`        |

The same lock rules and errors as for members apply, plus `not_commissioner` 403, `entry_not_found` 404 and `too_many_guests` 409 (32 per league). Guests have `sleeperUserId: null`.

## `GET /health`

`{ "ok": true, "apiVersion": 1 }`, without a version header.

## Limits and data kept

- **Requests per minute:** 120 per network address, 20 per address for `/verify/*`, `POST /claims` and join code lookups, 60 per token. Cloudflare counts these approximately and per location. The verification caps are exact: they are in the database.
- **Stored:** Sleeper league id, user ids, display and team names, the published bracket, picks, and hashes of tokens. Network addresses are only a rate limit key in Cloudflare's memory. Request logging is off in `wrangler.jsonc`; turning it on would record addresses.
- **Deleted:** a league on the commissioner's request, or by the daily job on 1 August after its season (six months after 31 January). Verification rows go after 30 days; they stay that long so the same code is not given out twice while a member still shows it.
- **Sleeper's cache:** Sleeper caches a league's users for five minutes (seen 2026-12-19), so the service adds an unused query parameter to get a fresh answer. If Sleeper ever ignores that, verification would take up to ten minutes after a rename.

## How it is put together

| File                               | Role                                                                                   |
| ---------------------------------- | -------------------------------------------------------------------------------------- |
| `src/service.ts`                   | Routes and rules. Knows no host: it gets a store, Sleeper, a rate limiter and a clock. |
| `src/locks.ts`                     | Lock times, merging picks, and what each viewer may see.                               |
| `src/validate.ts`                  | Hand-written checks of every payload.                                                  |
| `src/store.ts`, `src/d1Store.ts`   | The storage interface, and D1 behind it.                                               |
| `src/sleeper.ts`, `src/limiter.ts` | The Sleeper and rate limit interfaces, and the real ones.                              |
| `src/index.ts`                     | The Cloudflare entry point and the daily job.                                          |
| `migrations/`                      | The database schema. Add files; do not edit one that has been applied.                 |

To move to another host, write another `Store` and `RateLimiter` and an entry point like `src/index.ts`.

## What a deployment will need

Done once on 2026-12-20; to deploy a new version, run step 3 again (and step 2's `migrations apply` when a migration was added).

1. **A Cloudflare account**, signed in with `npx wrangler login`.
2. **The database:** `npx wrangler d1 create fantasycompanion-playoffs`, its id put in `wrangler.jsonc` in place of the zeros, then `npx wrangler d1 migrations apply DB --remote`.
3. **`npx wrangler deploy`.** This also sets up the rate limits and the daily job. The three `namespace_id` values must not be used by another Worker of the account.
4. **An address** for the app to ship with: the `workers.dev` one Cloudflare gives, or a domain of the user's.

There are **no secrets** to set: Sleeper needs no key, and tokens are random.

Free plan limits read in Cloudflare's documentation on 2026-12-19: 100,000 requests a day, 10 ms of processor time per request, 5 million rows read and 100,000 written a day, 500 MB per database. An open page is one request a minute, so a hundred pages open all day come to 144,000 requests: more than the free plan allows. Processor time per request has not been measured on Cloudflare. Whether the rate limit bindings are included in the free plan was not stated on the pages read; check before deploying.

Cloudflare now recommends its newer `cf` tool for new projects. This package uses `wrangler`, which is still supported.
