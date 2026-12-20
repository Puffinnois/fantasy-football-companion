import type { PlayoffsApi } from '@shared/playoffsApi'
import { bracketMethods, type BracketMethods } from './appBrackets'
import { challengeMethods, type ChallengeMethods } from './appChallenge'
import { codeMethods, type CodeMethods } from './appCodes'
import { createContext } from './appContext'
import type { PlayoffsDeps } from './appData'

/** Every method the screen calls, with its arguments and result; a result may come at once. */
type Served = {
  [K in Exclude<keyof PlayoffsApi, 'saveImage' | 'online'>]: (
    ...args: Parameters<PlayoffsApi[K]>
  ) => ReturnType<PlayoffsApi[K]> | Awaited<ReturnType<PlayoffsApi[K]>>
}

export interface PlayoffsApp extends BracketMethods, ChallengeMethods, CodeMethods {
  /** The league's stored data changed: load it again for the next call. */
  invalidate(): void
}

/**
 * The main-process side of `PlayoffsApi` (src/shared/playoffsApi.ts), without Electron: it loads
 * the league's data, runs the engine and stores what the user makes. `saveImage` needs the calling
 * window and is in `appImage.ts`.
 */
export function createPlayoffsApp(deps: PlayoffsDeps): PlayoffsApp {
  const context = createContext(deps)
  return {
    ...bracketMethods(context),
    ...challengeMethods(context),
    ...codeMethods(context),
    invalidate: context.invalidate
  } satisfies Served & PlayoffsApp
}
