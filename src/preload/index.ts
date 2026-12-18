import { contextBridge, ipcRenderer } from 'electron'
import type { UpdateState } from '../shared/update-state'

contextBridge.exposeInMainWorld('library', {
  windowTheme: (color: string, symbolColor: string): Promise<void> => ipcRenderer.invoke('window:theme', color, symbolColor),
  windowMenu: (): Promise<void> => ipcRenderer.invoke('window:menu'),
  appVersion: (): Promise<string> => ipcRenderer.invoke('app:version'),
  openDataFolder: (): Promise<void> => ipcRenderer.invoke('app:open-data-folder'),
  checkUpdates: (): Promise<string> => ipcRenderer.invoke('updates:check'),
  updateState: (): Promise<UpdateState> => ipcRenderer.invoke('updates:state'),
  onUpdateState: (callback: (state: UpdateState) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, state: UpdateState) => callback(state)
    ipcRenderer.on('updates:state', listener)
    return () => ipcRenderer.removeListener('updates:state', listener)
  },
  createBackup: (): Promise<string | null> => ipcRenderer.invoke('backup:create'),
  restoreBackup: (): Promise<boolean> => ipcRenderer.invoke('backup:restore'),
  fonts: (): Promise<string[]> => ipcRenderer.invoke('fonts:list'),
  exportNotes: (markdown: string): Promise<string | null> => ipcRenderer.invoke('notes:export', markdown),
  list: (): Promise<string[]> => ipcRenderer.invoke('books:list'),
  add: (): Promise<string[]> => ipcRenderer.invoke('books:add'),
  read: (path: string): Promise<Uint8Array> => ipcRenderer.invoke('books:read', path),
  markdownImage: (path: string, reference: string): Promise<{ bytes: Uint8Array, type: string }> =>
    ipcRenderer.invoke('markdown:image', path, reference),
  openExternalLink: (target: string): Promise<void> => ipcRenderer.invoke('books:external-link', target),
  getCover: (path: string): Promise<string | null> => ipcRenderer.invoke('covers:get', path),
  chooseCover: (path: string): Promise<string | null> => ipcRenderer.invoke('covers:choose', path),
  readingMenu: (text: string) => ipcRenderer.invoke('reading:menu', text),
  bookMenu: (path: string, hasCover: boolean, reading: string, favorite: boolean) => ipcRenderer.invoke('books:menu', path, hasCover, reading, favorite),
  openWindow: (kind: 'note' | 'link' | 'highlights', path: string, target: string, title: string): Promise<void> =>
    ipcRenderer.invoke('windows:open', kind, path, target, title)
})
