/// <reference types="vite/client" />
interface Window {
  library: {
    windowTheme(color: string, symbolColor: string): Promise<void>
    windowMenu(): Promise<void>
    appVersion(): Promise<string>
    openDataFolder(): Promise<void>
    checkUpdates(): Promise<string>
    updateState(): Promise<import('../../shared/update-state').UpdateState>
    onUpdateState(callback: (state: import('../../shared/update-state').UpdateState) => void): () => void
    createBackup(): Promise<string | null>
    restoreBackup(): Promise<boolean>
    fonts(): Promise<string[]>
    exportNotes(markdown: string): Promise<string | null>
    list(): Promise<string[]>
    add(): Promise<string[]>
    read(path: string): Promise<Uint8Array>
    markdownImage(path: string, reference: string): Promise<{ bytes: Uint8Array, type: string }>
    openExternalLink(target: string): Promise<void>
    getCover(path: string): Promise<string | null>
    chooseCover(path: string): Promise<string | null>
    readingMenu(text: string): Promise<'copy' | 'highlight' | 'note' | null>
    bookMenu(path: string, hasCover: boolean, reading: 'unread' | 'reading' | 'finished', favorite: boolean): Promise<'open' | 'details' | 'cover' | 'removed' | 'unread' | 'reading' | 'finished' | 'favorite' | null>
    openWindow(kind: 'note' | 'link' | 'highlights', path: string, target: string, title: string): Promise<void>
  }
}
