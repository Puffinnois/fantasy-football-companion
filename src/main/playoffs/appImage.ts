import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { app, BrowserWindow, dialog, type WebContents } from 'electron'

/** `PlayoffsApi.saveImage`: part of the calling window as a PNG; null when cancelled. */
export async function saveWindowImage(
  contents: WebContents,
  rect: { x: number; y: number; width: number; height: number }
): Promise<string | null> {
  const area = {
    x: Math.max(0, Math.round(rect.x)),
    y: Math.max(0, Math.round(rect.y)),
    width: Math.round(rect.width),
    height: Math.round(rect.height)
  }
  if (!(area.width > 0 && area.height > 0)) throw new Error('There is nothing to save.')
  // Captured before the dialog opens over the window.
  const image = await contents.capturePage(area)
  if (image.isEmpty()) throw new Error('The bracket could not be captured.')
  const window = BrowserWindow.fromWebContents(contents)
  const options = {
    defaultPath: join(app.getPath('downloads'), 'playoffs-bracket.png'),
    filters: [{ name: 'PNG image', extensions: ['png'] }]
  }
  const picked = window
    ? await dialog.showSaveDialog(window, options)
    : await dialog.showSaveDialog(options)
  if (picked.canceled || !picked.filePath) return null
  await writeFile(picked.filePath, image.toPNG())
  return picked.filePath
}
