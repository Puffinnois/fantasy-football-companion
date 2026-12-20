import { createD1Store } from './d1Store'
import { createBindingLimiter } from './limiter'
import { createService, type Service } from './service'
import { createHttpSleeper } from './sleeper'

/** The Cloudflare entry point: the only file, with `d1Store` and `limiter`, that knows the host. */

export interface Env {
  DB: D1Database
  ADDRESS_LIMITER: RateLimit
  SENSITIVE_LIMITER: RateLimit
  TOKEN_LIMITER: RateLimit
  SLEEPER_BASE_URL: string
}

const serviceFor = (env: Env): Service =>
  createService({
    store: createD1Store(env.DB),
    sleeper: createHttpSleeper(env.SLEEPER_BASE_URL),
    limiter: createBindingLimiter({
      address: env.ADDRESS_LIMITER,
      sensitive: env.SENSITIVE_LIMITER,
      token: env.TOKEN_LIMITER
    }),
    now: Date.now,
    addressOf: (request) => request.headers.get('cf-connecting-ip') ?? 'unknown'
  })

export default {
  fetch: (request, env) => serviceFor(env).handle(request),
  async scheduled(_controller, env) {
    const { leagues } = await serviceFor(env).purge()
    console.log(`Purged ${leagues} leagues`)
  }
} satisfies ExportedHandler<Env>
