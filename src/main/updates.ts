import { app, BrowserWindow, dialog, ipcMain, type IpcMainInvokeEvent } from 'electron'
import { autoUpdater } from 'electron-updater'
import type { UpdateState } from '../shared/update-state'

export function registerUpdates(mainWindow: () => BrowserWindow | undefined,
  backupBusy: () => boolean, savePending: () => Promise<void>): () => boolean {
  autoUpdater.autoDownload = false
  autoUpdater.autoInstallOnAppQuit = false
  autoUpdater.allowPrerelease = false
  autoUpdater.allowDowngrade = false
  let busy = false
  let locked = false
  let downloaded = false
  let updateError: Error | undefined
  let state: UpdateState = { phase: 'idle', message: '' }

  function publish(next: UpdateState): void {
    state = next
    const window = mainWindow()
    if (!window || window.isDestroyed()) return
    window.webContents.send('updates:state', state)
    window.setProgressBar(next.phase === 'downloading' ? (next.percent ?? 0) / 100
      : next.phase === 'installing' ? 2 : -1)
  }
  function fail(message: string): string {
    locked = false
    publish({ phase: 'error', message })
    return message
  }
  autoUpdater.on('error', error => {
    updateError = error
    if (!busy) fail('Could not install the update. Please retry.')
  })

  async function check(manual: boolean): Promise<string> {
    const window = mainWindow()
    if (!window || window.isDestroyed()) return 'The main window is closed.'
    if (!app.isPackaged || process.env.READER_TEST_USER_DATA) return 'Updates are disabled in development and test builds.'
    if (process.env.PORTABLE_EXECUTABLE_FILE) return 'Portable updates are manual. Install the Setup version from GitHub Releases to enable automatic updates.'
    if (busy || locked) return 'An update check, download or installation is already running.'
    if (backupBusy()) return manual
      ? fail('Wait for the backup operation to finish, then retry.') : 'A backup operation is running.'
    busy = true
    updateError = undefined
    let accepted = downloaded
    publish({ phase: 'checking', message: 'Checking for updates…' })
    try {
      if (!downloaded) {
        const result = await autoUpdater.checkForUpdates()
        if (!result?.isUpdateAvailable) {
          const message = `You are using the latest version (${app.getVersion()}).`
          publish({ phase: 'idle', message })
          return message
        }
        if (window.isDestroyed()) return 'The main window is closed.'
        if (backupBusy() || BrowserWindow.getAllWindows().length !== 1) {
          return fail('An update is available. Close additional reader windows and finish backup operations, then retry.')
        }
        const consent = await dialog.showMessageBox(window, {
          type: 'info', title: 'Luminare Reader update',
          message: `Version ${result.updateInfo.version} is available.`,
          detail: `Current version: ${app.getVersion()}. Download and install this update? After downloading, the app will close, update automatically in the same folder and reopen. Your library, notes and settings will be kept.`,
          buttons: ['Update and restart', 'Later'], defaultId: 0, cancelId: 1
        })
        if (consent.response !== 0) {
          const message = 'Update postponed. Check again in Settings when ready.'
          publish({ phase: 'idle', message })
          return message
        }
        accepted = true
      }
      if (backupBusy() || BrowserWindow.getAllWindows().length !== 1) {
        return fail('Close additional reader windows and finish backup operations, then retry.')
      }
      // Prevent new backup operations and auxiliary windows until installation.
      locked = true
      if (!downloaded) {
        publish({ phase: 'downloading', message: 'Downloading update…', percent: 0, transferred: 0, total: 0 })
        await autoUpdater.downloadUpdate()
        downloaded = true
      }
      if (window.isDestroyed()) { locked = false; return 'Update downloaded. Restart the app to continue.' }
      publish({ phase: 'installing', message: 'Installing update… The app will close and reopen automatically.' })
      await savePending()
      await window.webContents.session.flushStorageData()
      autoUpdater.quitAndInstall(true, true)
      if (updateError) throw updateError
      return state.message
    } catch {
      const message = 'Could not check, download or install the update. Check your connection and available disk space, then retry. Your data is kept.'
      if (manual || accepted) return fail(message)
      publish({ phase: 'idle', message: '' })
      return message
    } finally {
      busy = false
    }
  }

  autoUpdater.on('download-progress', progress => {
    if (state.phase !== 'downloading') return
    publish({
      phase: 'downloading', message: 'Downloading update…',
      percent: Math.max(0, Math.min(100, progress.percent)),
      transferred: progress.transferred, total: progress.total
    })
  })
  function validate(event: IpcMainInvokeEvent): void {
    const window = mainWindow()
    if (!window || event.sender !== window.webContents || event.senderFrame !== event.sender.mainFrame) {
      throw new Error('Invalid update request')
    }
  }
  ipcMain.handle('updates:check', event => { validate(event); return check(true) })
  ipcMain.handle('updates:state', event => { validate(event); return state })
  mainWindow()?.once('ready-to-show', () => { void check(false).catch(() => {}) })
  return () => locked
}
