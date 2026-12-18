import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, shell } from 'electron'
import { join, extname } from 'node:path'
import { readFile, writeFile, rename, mkdir, stat, unlink } from 'node:fs/promises'
import { createHash, randomUUID } from 'node:crypto'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { restoreWindowState, trackWindowState } from './window-state'
import { registerBackup } from './backup'
import { registerUpdates } from './updates'
import { bookFormat, supportedBook } from '../shared/book-format'
import { readMarkdownImage } from './markdown-assets'

let systemFonts: Promise<string[]> | undefined
function listSystemFonts(): Promise<string[]> {
  systemFonts ??= promisify(execFile)(
    join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    ['-NoProfile', '-NonInteractive', '-Command',
      '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; Add-Type -AssemblyName System.Drawing; $fonts = New-Object System.Drawing.Text.InstalledFontCollection; try { ConvertTo-Json -Compress -InputObject @($fonts.Families | ForEach-Object { $_.Name } | Sort-Object -Unique) } finally { $fonts.Dispose() }'],
    { windowsHide: true, timeout: 15000, maxBuffer: 1024 * 1024, encoding: 'utf8' }
  ).then(({ stdout }) => {
    const names: unknown = JSON.parse(stdout.replace(/^\uFEFF/, '').trim())
    if (!Array.isArray(names) || !names.every(name => typeof name === 'string')) throw new Error('Invalid font list')
    return names
  }).catch(error => { systemFonts = undefined; throw error })
  return systemFonts
}

// Ізольоване сховище для автоматичних перевірок; звичайний запуск його не задає.
// Keep the development profile location when packaging with a display product name.
app.setPath('userData', process.env.READER_TEST_USER_DATA || join(app.getPath('appData'), 'app_3'))

let books: string[] = []
let mainWindow: BrowserWindow | undefined
let backupBusy = () => false
let updateBusy = () => false

async function loadBooks(): Promise<void> {
  try {
    const data: unknown = JSON.parse(await readFile(join(app.getPath('userData'), 'books.json'), 'utf8'))
    if (Array.isArray(data) && data.every((value) => typeof value === 'string')) books = data
    else throw new Error('Неправильний формат бібліотеки')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
}

let pendingSave = Promise.resolve()

function updateBooks(change: (current: string[]) => string[]): Promise<void> {
  const path = join(app.getPath('userData'), 'books.json')
  const save = pendingSave.then(async () => {
    const next = change(books)
    await writeFile(`${path}.tmp`, JSON.stringify(next), 'utf8')
    await rename(`${path}.tmp`, path)
    books = next
  })
  pendingSave = save.catch(() => {})
  return save
}

function coverPath(path: string): string {
  return join(app.getPath('userData'), 'covers', `${createHash('sha256').update(path).digest('hex')}.json`)
}

function validateBook(path: unknown): asserts path is string {
  if (typeof path !== 'string' || !books.includes(path)) throw new Error('Книгу не знайдено в бібліотеці')
}

const noteWindows = new Map<string, BrowserWindow>()

function createWindow(options?: { kind: 'note' | 'link' | 'highlights', path: string, target: string, title?: string }): BrowserWindow {
  const kind = options?.kind || 'main'
  const { maximized, ...geometry } = restoreWindowState(kind)
  const window = new BrowserWindow({
    ...geometry,
    show: false,
    ...(!options ? {
      titleBarStyle: 'hidden' as const,
      // Leave the title bar's bottom pixel visible below the native caption buttons.
      titleBarOverlay: { color: '#f6f4ef', symbolColor: '#332e28', height: 37 }
    } : {}),
    title: options?.kind === 'highlights' ? 'Book Highlights' : options?.kind === 'note' ? 'Chapter Note' : options ? 'Book Link' : 'Luminare Reader',
    backgroundColor: '#f6f4ef',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  })
  if (!options) {
    mainWindow = window
    window.setMenuBarVisibility(false)
  }
  trackWindowState(window, kind, maximized)
  window.once('ready-to-show', () => {
    if (maximized) window.maximize()
    window.show()
  })

  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  window.webContents.on('will-navigate', (event) => event.preventDefault())

  const query: Record<string, string> = options ? { kind: options.kind, path: options.path, target: options.target, title: options.title || '' } : {}
  if (!app.isPackaged && process.env.ELECTRON_RENDERER_URL) {
    const url = new URL(process.env.ELECTRON_RENDERER_URL)
    Object.entries(query).forEach(([key, value]) => url.searchParams.set(key, value))
    void window.loadURL(url.toString())
  } else {
    void window.loadFile(join(__dirname, '../renderer/index.html'), { query })
  }
  return window
}

app.whenReady().then(async () => {
  try {
    await loadBooks()
  } catch {
    await dialog.showMessageBox({ type: 'error', message: 'Could not read your library. Your data has not been changed.' })
    app.quit()
    return
  }
  ipcMain.handle('books:list', () => books)
  ipcMain.handle('window:theme', (event, color: unknown, symbolColor: unknown) => {
    if (!mainWindow || event.sender !== mainWindow.webContents || event.senderFrame !== event.sender.mainFrame ||
      typeof color !== 'string' || typeof symbolColor !== 'string' ||
      !/^#[0-9a-f]{6}$/i.test(color) || !/^#[0-9a-f]{6}$/i.test(symbolColor)) {
      throw new Error('Invalid window theme request')
    }
    mainWindow.setTitleBarOverlay({ color, symbolColor, height: 37 })
  })
  ipcMain.handle('window:menu', event => {
    if (!mainWindow || event.sender !== mainWindow.webContents || event.senderFrame !== event.sender.mainFrame) {
      throw new Error('Invalid window menu request')
    }
    Menu.getApplicationMenu()?.popup({ window: mainWindow, x: 150, y: 38 })
  })
  ipcMain.handle('app:version', event => {
    if (!mainWindow || event.sender !== mainWindow.webContents || event.senderFrame !== event.sender.mainFrame) {
      throw new Error('Invalid application information request')
    }
    return app.getVersion()
  })
  ipcMain.handle('app:open-data-folder', async event => {
    if (!mainWindow || event.sender !== mainWindow.webContents || event.senderFrame !== event.sender.mainFrame) {
      throw new Error('Invalid data folder request')
    }
    const error = await shell.openPath(app.getPath('userData'))
    if (error) throw new Error('Could not open the data folder')
  })
  ipcMain.handle('notes:export', async (event, markdown: unknown) => {
    const owner = BrowserWindow.fromWebContents(event.sender)
    if (!owner || event.senderFrame !== event.sender.mainFrame ||
      typeof markdown !== 'string' || !markdown.trim() || Buffer.byteLength(markdown, 'utf8') > 32 * 1024 * 1024) {
      throw new Error('Invalid Markdown export')
    }
    const result = await dialog.showSaveDialog(owner, {
      title: 'Export notes and highlights',
      defaultPath: 'notes-and-highlights.md',
      filters: [{ name: 'Markdown', extensions: ['md'] }],
      properties: ['showOverwriteConfirmation', 'createDirectory']
    })
    if (result.canceled || !result.filePath) return null
    if (extname(result.filePath).toLowerCase() !== '.md') throw new Error('Choose a .md file')
    const temporary = `${result.filePath}.${randomUUID()}.tmp`
    try {
      await writeFile(temporary, markdown, { encoding: 'utf8', flag: 'wx' })
      await rename(temporary, result.filePath)
    } finally {
      await unlink(temporary).catch(() => {})
    }
    return result.filePath
  })
  ipcMain.handle('fonts:list', event => {
    if (event.senderFrame !== event.sender.mainFrame) throw new Error('Invalid font request')
    return listSystemFonts()
  })
  ipcMain.handle('books:add', async () => {
    if (backupBusy()) throw new Error('A backup operation is running')
    const result = await dialog.showOpenDialog({
      title: 'Import books',
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: 'Books', extensions: ['epub', 'md', 'markdown', 'fb2', 'zip', 'pdf'] },
        { name: 'PDF', extensions: ['pdf'] },
        { name: 'EPUB', extensions: ['epub'] }, { name: 'Markdown', extensions: ['md', 'markdown'] },
        { name: 'FictionBook (.fb2, .fb2.zip)', extensions: ['fb2', 'zip'] }]
    })
    if (!result.canceled) {
      if (!result.filePaths.every(supportedBook)) throw new Error('Unsupported book format')
      await updateBooks(current => [...new Set([...current, ...result.filePaths])])
    }
    return books
  })
  ipcMain.handle('books:menu', async (event, path: unknown, hasCover: unknown, reading: unknown, favorite: unknown) => {
    if (backupBusy()) throw new Error('A backup operation is running')
    validateBook(path)
    if (!['unread', 'reading', 'finished'].includes(reading as string) || typeof favorite !== 'boolean') throw new Error('Invalid book status')
    const owner = BrowserWindow.fromWebContents(event.sender)
    if (!owner || event.senderFrame !== event.sender.mainFrame) return null
    const action = await new Promise<string | null>(resolve => {
      Menu.buildFromTemplate([
        { label: 'Open book', click: () => resolve('open') },
        { label: 'Book details…', click: () => resolve('details') },
        { type: 'separator' },
        { label: 'Not started', type: 'radio', checked: reading === 'unread', click: () => resolve('unread') },
        { label: 'Reading', type: 'radio', checked: reading === 'reading', click: () => resolve('reading') },
        { label: 'Finished', type: 'radio', checked: reading === 'finished', click: () => resolve('finished') },
        { type: 'separator' },
        { label: favorite ? 'Remove from favorites' : 'Add to favorites', click: () => resolve('favorite') },
        { type: 'separator' },
        { label: hasCover === true ? 'Change cover…' : 'Add cover…', click: () => resolve('cover') },
        { type: 'separator' },
        { label: 'Remove from library…', click: () => resolve('remove') }
      ]).popup({ window: owner, callback: () => setImmediate(() => resolve(null)) })
    })
    if (action !== 'remove') return action
    const result = await dialog.showMessageBox(owner, {
      type: 'question', message: 'Remove this book from your library?', detail: `${path}\n\nThe book file, notes and reading progress will be kept.`,
      buttons: ['Cancel', 'Remove'], defaultId: 0, cancelId: 0
    })
    if (result.response !== 1) return null
    await updateBooks(current => current.filter(book => book !== path))
    return 'removed'
  })
  ipcMain.handle('books:read', async (_event, path: unknown) => {
    validateBook(path)
    if (bookFormat(path) === 'PDF' && (await stat(path)).size > 256 * 1024 * 1024) {
      throw new Error('PDF file exceeds 256 MB')
    }
    if (bookFormat(path) === 'FB2' && (await stat(path)).size > 64 * 1024 * 1024) {
      throw new Error('FB2 file exceeds 64 MB')
    }
    return new Uint8Array(await readFile(path))
  })
  ipcMain.handle('markdown:image', async (event, path: unknown, reference: unknown) => {
    validateBook(path)
    if (event.senderFrame !== event.sender.mainFrame || bookFormat(path) !== 'Markdown' ||
      typeof reference !== 'string' || reference.length > 14 * 1024 * 1024) throw new Error('Invalid image request')
    return readMarkdownImage(path, reference)
  })
  ipcMain.handle('books:external-link', async (event, target: unknown) => {
    if (event.senderFrame !== event.sender.mainFrame || typeof target !== 'string' || target.length > 8192) {
      throw new Error('Invalid link request')
    }
    const url = new URL(target)
    if (!['https:', 'http:', 'mailto:'].includes(url.protocol) || url.username || url.password) throw new Error('Unsupported link')
    await shell.openExternal(url.href)
  })
  ipcMain.handle('windows:open', (_event, kind: unknown, path: unknown, target: unknown, title: unknown) => {
    if (backupBusy()) throw new Error('A backup operation is running')
    validateBook(path)
    if ((kind !== 'note' && kind !== 'link' && kind !== 'highlights') || typeof target !== 'string' || !target || target.length > 4096 ||
        typeof title !== 'string' || title.length > 1024) throw new Error('Недопустимі параметри вікна')
    if (kind === 'link' && (/^[a-z][a-z\d+.-]*:/i.test(target) || target.startsWith('//'))) {
      throw new Error('Дозволені лише посилання всередині книги')
    }
    const key = JSON.stringify([path, target])
    if (kind === 'note') {
      const existing = noteWindows.get(key)
      if (existing && !existing.isDestroyed()) { existing.focus(); return }
    }
    const window = createWindow({ kind, path, target, title })
    if (kind === 'note') {
      noteWindows.set(key, window)
      window.on('closed', () => noteWindows.delete(key))
    }
  })
  ipcMain.handle('reading:menu', (event, text: unknown) => {
    const owner = BrowserWindow.fromWebContents(event.sender)
    if (!owner || event.senderFrame !== event.sender.mainFrame || typeof text !== 'string') return null
    return new Promise(resolve => {
      let action: string | null = null
      const menu = Menu.buildFromTemplate([
        { label: 'Copy', enabled: !!text, click: () => { clipboard.writeText(text); action = 'copy' } },
        { label: 'Highlight', enabled: !!text, click: () => { action = 'highlight' } },
        { label: 'Chapter note', click: () => { action = 'note' } }
      ])
      menu.popup({ window: owner, callback: () => setImmediate(() => resolve(action)) })
    })
  })
  ipcMain.handle('covers:get', async (_event, path: unknown) => {
    validateBook(path)
    try {
      return await readFile(coverPath(path), 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
      throw error
    }
  })
  ipcMain.handle('covers:choose', async (_event, path: unknown) => {
    if (backupBusy()) throw new Error('A backup operation is running')
    validateBook(path)
    const result = await dialog.showOpenDialog({
      title: 'Choose a book cover',
      properties: ['openFile'],
      filters: [{ name: 'Зображення', extensions: ['jpg', 'jpeg', 'png', 'webp'] }]
    })
    if (result.canceled || !result.filePaths[0]) return null
    const file = result.filePaths[0]
    if ((await stat(file)).size > 10 * 1024 * 1024) throw new Error('Зображення більше 10 МБ')
    const bytes = await readFile(file)
    const png = bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
    const jpeg = bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff
    const webp = bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP'
    if (!png && !jpeg && !webp) throw new Error('Непідтримуваний формат зображення')
    const data = `data:image/${png ? 'png' : jpeg ? 'jpeg' : 'webp'};base64,${bytes.toString('base64')}`
    await mkdir(join(app.getPath('userData'), 'covers'), { recursive: true })
    const target = coverPath(path)
    await writeFile(`${target}.tmp`, data, 'utf8')
    await rename(`${target}.tmp`, target)
    return data
  })
  const backupOperationBusy = registerBackup(app.getPath('userData'), () => mainWindow, () => books, updateBooks, () => updateBusy())
  backupBusy = () => backupOperationBusy() || updateBusy()
  createWindow()
  updateBusy = registerUpdates(() => mainWindow, backupOperationBusy, () => pendingSave)
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
