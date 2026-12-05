import { app, screen, type BrowserWindow, type Rectangle } from 'electron'
import { readFileSync, writeFileSync, renameSync } from 'node:fs'
import { join } from 'node:path'

type WindowKind = 'main' | 'note' | 'link' | 'highlights'
type WindowState = { bounds: Rectangle, maximized: boolean }
const states: Partial<Record<WindowKind, WindowState>> = {}
let loaded = false

function load(): void {
  if (loaded) return
  loaded = true
  try {
    const saved = JSON.parse(readFileSync(join(app.getPath('userData'), 'window-state.json'), 'utf8'))
    for (const kind of ['main', 'note', 'link', 'highlights'] as const) {
      const entry = saved?.[kind]
      const bounds = entry?.bounds
      if (bounds && ['x', 'y', 'width', 'height'].every(key => Number.isSafeInteger(bounds[key]) && Math.abs(bounds[key]) < 100000) &&
        bounds.width > 0 && bounds.height > 0 && typeof entry.maximized === 'boolean') {
        states[kind] = { bounds, maximized: entry.maximized }
      }
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') console.warn('Could not restore window layout:', error)
  }
}

export function restoreWindowState(kind: WindowKind) {
  load()
  const saved = states[kind]
  const workArea = (saved ? screen.getDisplayMatching(saved.bounds) : screen.getPrimaryDisplay()).workArea
  const minWidth = Math.min(kind === 'main' ? 800 : 360, workArea.width)
  const minHeight = Math.min(kind === 'main' ? 600 : 300, workArea.height)
  const width = Math.min(workArea.width, Math.max(minWidth, saved?.bounds.width ?? (kind === 'main' ? 1200 : 680)))
  const height = Math.min(workArea.height, Math.max(minHeight, saved?.bounds.height ?? (kind === 'main' ? 800 : 700)))
  const x = Math.max(workArea.x, Math.min(saved?.bounds.x ?? workArea.x + Math.round((workArea.width - width) / 2), workArea.x + workArea.width - width))
  const y = Math.max(workArea.y, Math.min(saved?.bounds.y ?? workArea.y + Math.round((workArea.height - height) / 2), workArea.y + workArea.height - height))
  return { x, y, width, height, minWidth, minHeight, maximized: saved?.maximized ?? false }
}

export function trackWindowState(window: BrowserWindow, kind: WindowKind, initiallyMaximized: boolean): void {
  let maximized = initiallyMaximized
  window.on('maximize', () => { maximized = true })
  window.on('unmaximize', () => { maximized = false })
  window.on('close', () => {
    states[kind] = { bounds: window.getNormalBounds(), maximized }
    // A small synchronous write on close finishes before Electron exits.
    const path = join(app.getPath('userData'), 'window-state.json')
    try {
      writeFileSync(`${path}.tmp`, JSON.stringify(states), 'utf8')
      renameSync(`${path}.tmp`, path)
    } catch (error) { console.warn('Could not save window layout:', error) }
  })
}
