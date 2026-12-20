/** Random ids, codes and token hashing, all on Web Crypto so any host can run them. */

function base64url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replaceAll('=', '')
}

/** 256 random bits: device tokens and verification ids. */
export function randomSecret(prefix: string): string {
  return prefix + base64url(crypto.getRandomValues(new Uint8Array(32)))
}

/** A plain SHA-256 is enough: the input is 256 random bits, so it cannot be guessed. */
export async function hashSecret(secret: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(secret))
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

// 32 symbols, so a byte modulo 32 is unbiased; I, O, 0 and 1 are left out.
const JOIN_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ'

/** 40 random bits, stored without the dash. */
export function randomJoinCode(): string {
  return [...crypto.getRandomValues(new Uint8Array(8))].map((b) => JOIN_ALPHABET[b % 32]).join('')
}

export const formatJoinCode = (code: string): string => `${code.slice(0, 4)}-${code.slice(4)}`

export const normaliseJoinCode = (typed: string): string =>
  typed.toUpperCase().replace(/[\s-]/g, '')

/**
 * A code for the team name that this user was never given recently and does not already show.
 * Null when every code is taken.
 */
export function pickVerificationCode(taken: Iterable<string>, teamName: string): string | null {
  const used = new Set(taken)
  for (let i = 0; i < 100; i++) {
    const code = `FC-${1000 + (crypto.getRandomValues(new Uint32Array(1))[0] % 9000)}`
    if (!used.has(code) && !showsCode(teamName, code)) return code
  }
  return null
}

const codePattern = (code: string): RegExp => new RegExp(`(?<![A-Za-z0-9])${code}(?![0-9])`, 'i')

export const showsCode = (teamName: string, code: string): boolean =>
  codePattern(code).test(teamName)

/** The team name without any verification code left in it; null when nothing else remains. */
export const withoutCode = (teamName: string | null): string | null =>
  teamName
    ?.replace(/(?<![A-Za-z0-9])FC-[0-9]{4}(?![0-9])/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim() || null
