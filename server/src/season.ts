/**
 * A league of season N is over by the end of January N+1; its data goes six months later, on
 * 1 August N+1 (spec §8.4).
 */
export const purgeAt = (season: number): number => Date.UTC(season + 1, 7, 1)

/** How long verification rows stay: their codes must not be given out again while still shown. */
export const VERIFICATION_RETENTION_MS = 30 * 24 * 3_600_000
