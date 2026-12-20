import { applyD1Migrations, type D1Migration } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { beforeEach } from 'vitest'

export const testEnv = env as unknown as { DB: D1Database; TEST_MIGRATIONS: D1Migration[] }

// Storage is shared by the tests of one file, so every test starts by emptying it.
beforeEach(async () => {
  await applyD1Migrations(testEnv.DB, testEnv.TEST_MIGRATIONS)
  await testEnv.DB.batch([
    testEnv.DB.prepare('DELETE FROM leagues'),
    testEnv.DB.prepare('DELETE FROM verifications')
  ])
})
