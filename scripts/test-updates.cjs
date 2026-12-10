const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const { stripTypeScriptTypes } = require('node:module')
const { runInNewContext } = require('node:vm')
const { EventEmitter } = require('node:events')

const source = stripTypeScriptTypes(readFileSync('src/main/updates.ts', 'utf8'))
  .replace(/^import .*$/gm, '').replace('export function registerUpdates', 'function registerUpdates')

function setup({ responses = [], available = true, packaged = true, portable = false,
  backup = false, windows = 1, failDownload = false } = {}) {
  const updater = new EventEmitter()
  const window = new EventEmitter()
  const counts = { checks: 0, downloads: 0, installs: 0, saves: 0, flushes: 0 }
  const dialogs = []
  const frame = {}
  window.webContents = { mainFrame: frame, session: { flushStorageData: async () => { counts.flushes++ } } }
  window.isDestroyed = () => false
  window.setProgressBar = () => {}
  updater.checkForUpdates = async () => {
    counts.checks++
    return { isUpdateAvailable: available, updateInfo: { version: '1.0.1' } }
  }
  updater.downloadUpdate = async () => {
    counts.downloads++
    if (failDownload) throw new Error('Offline')
  }
  updater.quitAndInstall = () => { counts.installs++ }
  let handler
  runInNewContext(`${source}\nregisterUpdates(mainWindow, backupBusy, savePending)`, {
    app: { isPackaged: packaged, getVersion: () => '1.0.0' },
    BrowserWindow: { getAllWindows: () => Array(windows).fill(window) },
    dialog: { showMessageBox: async (_window, options) => {
      dialogs.push(options)
      return { response: responses.shift() ?? 1 }
    } },
    ipcMain: { handle: (_name, callback) => { handler = callback } },
    autoUpdater: updater,
    process: { env: portable ? { PORTABLE_EXECUTABLE_FILE: 'reader.exe' } : {} },
    mainWindow: () => window, backupBusy: () => backup,
    savePending: async () => { counts.saves++ }
  })
  return { updater, counts, dialogs, check: () => handler({ sender: window.webContents, senderFrame: frame }),
    untrusted: () => handler({ sender: {}, senderFrame: frame }) }
}

async function main() {
  let test = setup({ responses: [1] })
  assert.equal(test.updater.autoDownload, false)
  assert.equal(test.updater.autoInstallOnAppQuit, false)
  await test.check()
  assert.equal(test.counts.downloads, 0, 'Declining must not download')

  test = setup({ responses: [0, 1, 0] })
  await test.check()
  assert.equal(test.counts.downloads, 1)
  assert.equal(test.counts.installs, 0, 'Later must not install')
  await test.check()
  assert.equal(test.counts.downloads, 1, 'A ready update should be reused')
  assert.equal(test.counts.installs, 1)
  assert.equal(test.counts.saves, 1)
  assert.equal(test.counts.flushes, 1)

  for (const options of [{ packaged: false }, { portable: true }, { backup: true }]) {
    test = setup(options)
    await test.check()
    assert.equal(test.counts.checks, 0)
  }
  test = setup({ available: false })
  assert.match(await test.check(), /latest version/)
  assert.equal(test.dialogs.length, 0)

  test = setup({ responses: [0, 0], windows: 2 })
  await test.check()
  assert.equal(test.counts.installs, 0, 'Additional windows must prevent installation')

  test = setup({ responses: [0], failDownload: true })
  assert.match(await test.check(), /Could not/)
  assert.equal(test.counts.installs, 0)
  assert.equal(test.dialogs.at(-1).type, 'error')

  test = setup()
  assert.throws(test.untrusted, /Invalid update request/)
  const first = test.check()
  assert.match(await test.check(), /already running/)
  await first
  console.log('Updates: consent, deferred install, data flush, unsupported builds, errors, concurrency and IPC validation passed.')
}
main().catch(error => { console.error(error); process.exitCode = 1 })
