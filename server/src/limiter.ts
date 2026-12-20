/**
 * Request limits. `address`: every request of one network address; `sensitive`: the guessable or
 * Sleeper-calling ones of an address; `token`: every request of one device token.
 */
export type LimitBucket = 'address' | 'sensitive' | 'token'

export interface RateLimiter {
  /** Counts one request; false when the key is over its limit. */
  allow(bucket: LimitBucket, key: string): Promise<boolean>
}

/** Cloudflare's rate limiting bindings: counters live in memory at the edge, not in the database. */
export function createBindingLimiter(bindings: Record<LimitBucket, RateLimit>): RateLimiter {
  return {
    async allow(bucket, key) {
      return (await bindings[bucket].limit({ key })).success
    }
  }
}
