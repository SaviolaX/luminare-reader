import { BrowserWindow, dialog, ipcMain, type IpcMainInvokeEvent } from 'electron'
import { extname, join } from 'node:path'
import { link, mkdir, readFile, readdir, rename, stat, unlink, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { supportedBook } from '../shared/book-format'

const maxBytes = 128 * 1024 * 1024
type Backup = {
  format: 'luminare-backup', version: 1, createdAt: string,
  books: string[], storage: [string, string][], covers: { id: string, data: string }[]
}

function knownKey(key: string): boolean {
  if (['reading-settings', 'library-sort', 'library-view'].includes(key)) return true
  if (/^(position|progress|last-opened|book-status|book-metadata):.+/.test(key)) return true
  try {
    const parts = JSON.parse(key)
    return Array.isArray(parts) && parts.length === 3 && ['note', 'highlight'].includes(parts[0]) &&
      parts.slice(1).every(value => typeof value === 'string' && value.length > 0)
  } catch { return false }
}

function validate(value: unknown): asserts value is Backup {
  if (!value || typeof value !== 'object') throw new Error('Invalid backup')
  const data = value as Backup
  if (data.format !== 'luminare-backup' || data.version !== 1 || typeof data.createdAt !== 'string' ||
    !Array.isArray(data.books) || data.books.length > 100000 ||
    !data.books.every(path => typeof path === 'string' && path.length > 0 && path.length <= 32767 &&
      !path.includes('\0') && supportedBook(path)) ||
    new Set(data.books).size !== data.books.length ||
    !Array.isArray(data.storage) || data.storage.length > 100000 ||
    !data.storage.every(entry => Array.isArray(entry) && entry.length === 2 &&
      typeof entry[0] === 'string' && entry[0].length <= 65536 && knownKey(entry[0]) && typeof entry[1] === 'string') ||
    new Set(data.storage.map(entry => entry[0])).size !== data.storage.length ||
    !Array.isArray(data.covers) || data.covers.length > 100000 ||
    !data.covers.every(cover => cover && typeof cover.id === 'string' && /^[a-f0-9]{64}\.json$/.test(cover.id) &&
      typeof cover.data === 'string' && cover.data.length <= 14 * 1024 * 1024 &&
      /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(cover.data)) ||
    new Set(data.covers.map(cover => cover.id)).size !== data.covers.length) throw new Error('Invalid or unsupported backup')
}

async function readLimited(path: string): Promise<string> {
  if ((await stat(path)).size > maxBytes) throw new Error('Backup exceeds 128 MB')
  const text = await readFile(path, 'utf8')
  if (Buffer.byteLength(text) > maxBytes) throw new Error('Backup exceeds 128 MB')
  return text
}

export function registerBackup(userData: string, mainWindow: () => BrowserWindow | undefined,
  getBooks: () => string[], updateBooks: (change: (current: string[]) => string[]) => Promise<void>,
  updateBusy: () => boolean = () => false) {
  let busy = false
  function owner(event: IpcMainInvokeEvent): BrowserWindow {
    const window = mainWindow()
    if (!window || event.sender !== window.webContents || event.senderFrame !== event.sender.mainFrame) throw new Error('Invalid backup request')
    if (updateBusy()) throw new Error('An application update is running')
    if (BrowserWindow.getAllWindows().length !== 1) throw new Error('Close notes, highlights and link windows first')
    return window
  }

  ipcMain.handle('backup:create', async event => {
    const window = owner(event)
    if (busy) throw new Error('A backup operation is already running')
    busy = true
    try {
      const result = await dialog.showSaveDialog(window, {
        title: 'Create library backup', defaultPath: 'luminare-backup.json',
        filters: [{ name: 'Luminare backup', extensions: ['json'] }],
        properties: ['showOverwriteConfirmation', 'createDirectory']
      })
      if (result.canceled || !result.filePath) return null
      if (extname(result.filePath).toLowerCase() !== '.json') throw new Error('Choose a .json file')
      const storage: [string, string][] = await window.webContents.executeJavaScript(
        'Object.entries(localStorage)')
      const covers: Backup['covers'] = []
      const directory = join(userData, 'covers')
      let files: string[] = []
      try { files = await readdir(directory) } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      }
      let total = Buffer.byteLength(JSON.stringify(storage))
      for (const id of files.filter(file => /^[a-f0-9]{64}\.json$/.test(file))) {
        const data = await readLimited(join(directory, id))
        total += Buffer.byteLength(data)
        if (total > maxBytes) throw new Error('Backup exceeds 128 MB')
        covers.push({ id, data })
      }
      const data: Backup = { format: 'luminare-backup', version: 1, createdAt: new Date().toISOString(),
        books: [...getBooks()], storage: storage.filter(([key]) => knownKey(key)), covers }
      validate(data)
      const text = JSON.stringify(data)
      if (Buffer.byteLength(text) > maxBytes) throw new Error('Backup exceeds 128 MB')
      const temporary = `${result.filePath}.${randomUUID()}.tmp`
      try {
        await writeFile(temporary, text, { encoding: 'utf8', flag: 'wx' })
        await rename(temporary, result.filePath)
      } finally { await unlink(temporary).catch(() => {}) }
      return result.filePath
    } finally { busy = false }
  })

  ipcMain.handle('backup:restore', async event => {
    const window = owner(event)
    if (busy) throw new Error('A backup operation is already running')
    busy = true
    try {
      const selected = await dialog.showOpenDialog(window, {
        title: 'Restore library backup', properties: ['openFile'],
        filters: [{ name: 'Luminare backup', extensions: ['json'] }]
      })
      if (selected.canceled || !selected.filePaths[0]) return false
      const data: unknown = JSON.parse((await readLimited(selected.filePaths[0])).replace(/^\uFEFF/, ''))
      validate(data)
      const confirmation = await dialog.showMessageBox(window, {
        type: 'question', message: 'Add data from this backup?',
        detail: `${data.books.length} books, ${data.storage.length} saved records.\n\nMissing books, notes, highlights, covers and settings will be added. Existing records take priority and will not be replaced. Book files are not included; their original paths must still be available. The library will reload.`,
        buttons: ['Cancel', 'Restore'], defaultId: 0, cancelId: 0
      })
      if (confirmation.response !== 1) return false
      owner(event)
      const created: string[] = []
      let added: string[] = []
      try {
        if (data.covers.length) await mkdir(join(userData, 'covers'), { recursive: true })
        for (const cover of data.covers) {
          const target = join(userData, 'covers', cover.id)
          const temporary = `${target}.${randomUUID()}.tmp`
          try {
            // Publish a complete file without replacing an existing custom cover.
            await writeFile(temporary, cover.data, { encoding: 'utf8', flag: 'wx' })
            await link(temporary, target)
            created.push(target)
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
          } finally { await unlink(temporary).catch(() => {}) }
        }
        // One synchronous renderer transaction: quota errors roll back all new keys.
        added = await window.webContents.executeJavaScript(`(() => {
          const entries = ${JSON.stringify(data.storage)};
          const added = [];
          try {
            for (const [key, value] of entries) if (localStorage.getItem(key) === null) {
              localStorage.setItem(key, value); added.push(key);
            }
            return added;
          } catch (error) {
            for (const key of added) localStorage.removeItem(key);
            throw error;
          }
        })()`)
        await updateBooks(current => [...new Set([...current, ...data.books])])
      } catch (error) {
        if (added.length) await window.webContents.executeJavaScript(
          `for (const key of ${JSON.stringify(added)}) localStorage.removeItem(key)`)
        for (const path of created) await unlink(path)
        throw error
      }
      return true
    } finally { busy = false }
  })
  return () => busy
}
