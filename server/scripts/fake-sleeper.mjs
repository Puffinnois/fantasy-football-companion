// A stand-in for Sleeper while developing: one league "1000" of season 2026 with three members.
//   node scripts/fake-sleeper.mjs [port]
// Rename a team, for example to add a verification code:
//   curl -X PUT localhost:8788/teams/12 -d 'My team FC-4821'
import { createServer } from 'node:http'

const port = Number(process.argv[2] ?? 8788)
const league = { league_id: '1000', season: '2026' }
const users = [
  { user_id: '11', display_name: 'Cam', is_owner: true, metadata: { team_name: 'Kings' } },
  { user_id: '12', display_name: 'Ann', is_owner: null, metadata: { team_name: 'Aces' } },
  { user_id: '13', display_name: 'Bob', is_owner: null, metadata: {} }
]

createServer(async (request, response) => {
  const path = new URL(request.url, 'http://localhost').pathname
  const reply = (status, body) =>
    response
      .writeHead(status, { 'content-type': 'application/json' })
      .end(JSON.stringify(body) + '\n')

  const team = /^\/teams\/(\d+)$/.exec(path)
  if (team && request.method === 'PUT') {
    const user = users.find((u) => u.user_id === team[1])
    if (!user) return reply(404, null)
    const chunks = []
    for await (const chunk of request) chunks.push(chunk)
    user.metadata.team_name = Buffer.concat(chunks).toString().trim()
    return reply(200, user)
  }
  if (path === '/v1/league/1000') return reply(200, league)
  if (path === '/v1/league/1000/users') return reply(200, users)
  return path.endsWith('/users') ? reply(200, []) : reply(404, null)
}).listen(port, '127.0.0.1', () => console.log(`Fake Sleeper on http://127.0.0.1:${port}/v1`))
