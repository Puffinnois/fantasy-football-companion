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
  // The tests publish brackets made by the app's generator, which imports by these names.
  resolve: {
    alias: {
      '@shared': `${import.meta.dirname}/../src/shared`,
      '@main': `${import.meta.dirname}/../src/main`
    }
  },
  test: {
    include: ['test/**/*.test.ts'],
    setupFiles: ['./test/setup.ts']
  }
})
