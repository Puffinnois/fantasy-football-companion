// Runs the whole flow over HTTP against a local service that uses the fake Sleeper:
//   npm run fake-sleeper      (one terminal)
//   npm run dev:fake          (another)
//   npm run smoke
import assert from 'node:assert/strict'

const base = process.argv[2] ?? 'http://127.0.0.1:8787'
const fake = 'http://127.0.0.1:8788'

async function call(method, path, { token, body, expect = 200 } = {}) {
  const response = await fetch(base + path, {
    method,
    headers: {
      'x-ffc-api-version': '1',
      ...(token && { authorization: `Bearer ${token}` })
    },
    body: body && JSON.stringify(body)
  })
  const answer = await response.json()
  assert.equal(response.status, expect, `${method} ${path}: ${JSON.stringify(answer)}`)
  console.log(`ok  ${method} ${path} ${response.status} ${answer.error?.code ?? ''}`)
  return answer
}

const rename = (userId, name) => fetch(`${fake}/teams/${userId}`, { method: 'PUT', body: name })

async function signIn(sleeperUserId, teamName) {
  const { verificationId, code } = await call('POST', '/verify/start', {
    body: { leagueId: '1000', sleeperUserId }
  })
  await call('POST', '/verify/check', { body: { verificationId }, expect: 403 })
  await rename(sleeperUserId, `${teamName} ${code}`)
  const { token } = await call('POST', '/verify/check', { body: { verificationId } })
  await rename(sleeperUserId, teamName)
  return token
}

const bracket = {
  id: 'smoke',
  leagueId: '1000',
  season: 2026,
  name: 'Smoke test',
  source: 'custom',
  official: true,
  entrants: [
    { rosterId: 1, seed: 1 },
    { rosterId: 2, seed: 2 }
  ],
  rounds: [{ section: 'main', index: 1, weeks: [17], kind: 'h2h' }],
  matches: [{ id: 'F', section: 'main', round: 1, a: { seed: 1 }, b: { seed: 2 }, place: 1 }],
  format: {
    seedRule: 'record',
    reseed: false,
    scoring: { kind: 'league' },
    lineup: 'starters',
    seedBonus: 0,
    tiebreakers: ['bench']
  },
  overrides: [],
  revision: 1
}
const challenge = {
  bracketId: 'smoke',
  mode: 'full',
  roundPoints: [1],
  upsetBonus: false,
  tiebreak: true,
  locks: [{ round: 1, at: '' }]
}
const picks = (F) => ({ bracketRevision: 1, picks: { F }, roundPicks: {}, tiebreakGuess: 240 })

const cam = await signIn('11', 'Kings')
const ann = await signIn('12', 'Aces')
// A bracket left by an earlier run may hold a locked round, so start from nothing.
await call('DELETE', '/league?leagueId=1000', { token: cam })
const commissioner = await signIn('11', 'Kings')
await call('GET', '/me', { token: ann, expect: 401 })
const member = await signIn('12', 'Aces')

challenge.locks[0].at = new Date(Date.now() + 3_000).toISOString()
const payload = { v: 1, kind: 'bracket', leagueId: '1000', season: 2026, bracket, challenge }
await call('PUT', '/published', { token: member, body: { payload }, expect: 403 })
await call('PUT', '/published', { token: commissioner, body: { payload } })
await call('GET', '/published?leagueId=1000&season=2026')
await call('PUT', '/entry', { token: member, body: picks(2) })

const before = await call('GET', '/state', { token: commissioner })
assert.deepEqual(before.entries[0].picks, {})
const same = await call('GET', `/state?since=${before.revision}`, { token: commissioner })
assert.equal(same.changed, false)

await new Promise((resolve) => setTimeout(resolve, 3_100))
const after = await call('GET', `/state?since=${before.revision}`, { token: commissioner })
assert.deepEqual(after.entries[0].picks, { F: 2 })
await call('PUT', '/entry', { token: member, body: picks(1), expect: 409 })
await call('DELETE', '/league?leagueId=1000', { token: commissioner })
console.log('Smoke test passed')
