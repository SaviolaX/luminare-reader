import { app, BrowserWindow, dialog, ipcMain } from 'electron'
import { autoUpdater } from 'electron-updater'

export function registerUpdates(mainWindow: () => BrowserWindow | undefined,
  backupBusy: () => boolean, savePending: () => Promise<void>): void {
  autoUpdater.autoDownload = false
  autoUpdater.autoInstallOnAppQuit = false
  autoUpdater.allowPrerelease = false
  autoUpdater.allowDowngrade = false
  let busy = false
  let downloaded = false
  let updateError: Error | undefined
  autoUpdater.on('error', error => {
    updateError = error
    const window = mainWindow()
    if (!busy && window && !window.isDestroyed()) {
      void dialog.showMessageBox(window, {
        type: 'error', title: 'Update failed',
        message: 'Could not install the update. Please try again in Settings.'
      }).catch(() => {})
    }
  })

  async function check(manual: boolean): Promise<string> {
    const window = mainWindow()
    if (!window || window.isDestroyed()) return 'The main window is closed.'
    if (!app.isPackaged || process.env.READER_TEST_USER_DATA) return 'Updates are disabled in development and test builds.'
    if (process.env.PORTABLE_EXECUTABLE_FILE) return 'Portable updates are manual. Install the Setup version from GitHub Releases to enable automatic updates.'
    if (busy) return 'An update check or download is already running.'
    if (backupBusy()) return 'Wait for the backup operation to finish, then try again.'
    busy = true
    updateError = undefined
    let accepted = downloaded
    try {
      if (!downloaded) {
        const result = await autoUpdater.checkForUpdates()
        if (!result?.isUpdateAvailable) return `You are using the latest version (${app.getVersion()}).`
        if (window.isDestroyed()) return 'The main window is closed.'
        const consent = await dialog.showMessageBox(window, {
          type: 'info', title: 'Luminare Reader update',
          message: `Version ${result.updateInfo.version} is available.`,
          detail: `Current version: ${app.getVersion()}. Download the update from GitHub Releases? You can keep reading while it downloads.`,
          buttons: ['Download update', 'Later'], defaultId: 0, cancelId: 1
        })
        if (consent.response !== 0) return 'Update postponed. Check again in Settings when ready.'
        accepted = true
        window.setProgressBar(0)
        await autoUpdater.downloadUpdate()
        downloaded = true
      }
      if (window.isDestroyed()) return 'Update downloaded. Check again in Settings to install.'
      const install = await dialog.showMessageBox(window, {
        type: 'info', title: 'Update ready', message: 'The update is ready to install.',
        detail: 'Luminare Reader will close and restart. Your library, notes and settings will be kept. Close any additional reader windows before installing.',
        buttons: ['Install and restart', 'Later'], defaultId: 1, cancelId: 1
      })
      if (install.response !== 0) return 'Update downloaded. Check again in Settings to install.'
      if (backupBusy() || BrowserWindow.getAllWindows().length !== 1) {
        return 'Close additional reader windows and finish backup operations, then check again to install.'
      }
      await savePending()
      await window.webContents.session.flushStorageData()
      autoUpdater.quitAndInstall(false, true)
      if (updateError) throw updateError
      return 'Starting the installer…'
    } catch {
      const message = 'Could not check, download or install the update. Check your connection and try again in Settings. Your current version is kept.'
      if (manual || accepted) {
        if (!window.isDestroyed()) await dialog.showMessageBox(window, { type: 'error', title: 'Update failed', message })
      }
      return message
    } finally {
      if (!window.isDestroyed()) window.setProgressBar(-1)
      busy = false
    }
  }

  autoUpdater.on('download-progress', progress => {
    const window = mainWindow()
    if (window && !window.isDestroyed()) window.setProgressBar(progress.percent / 100)
  })
  ipcMain.handle('updates:check', event => {
    const window = mainWindow()
    if (!window || event.sender !== window.webContents || event.senderFrame !== event.sender.mainFrame) {
      throw new Error('Invalid update request')
    }
    return check(true)
  })
  mainWindow()?.once('ready-to-show', () => { void check(false).catch(() => {}) })
}
