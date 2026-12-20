import { cloudflareTest, readD1Migrations } from '@cloudflare/vitest-plugin'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  plugins: [
    cloudflareTest(async () => ({
      wrangler: { configPath: './wrangler.jsonc' },
      miniflare: {
        // Only the tests get this binding; test/setup.ts applies it to the local database.
        bindings: {
          TEST_MIGRATIONS: await readD1Migrations(`${import.meta.dirname}/migrations`)
        }
      }
    }))
  ],
  test: {
    include: ['test/**/*.test.ts'],
    setupFiles: ['./test/setup.ts']
  }
})
