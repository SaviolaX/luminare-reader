const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const { stripTypeScriptTypes } = require('node:module')
const { runInNewContext } = require('node:vm')
const { EventEmitter } = require('node:events')

const source = stripTypeScriptTypes(readFileSync('src/main/updates.ts', 'utf8'))
  .replace(/^import .*$/gm, '').replace('export function registerUpdates', 'function registerUpdates')

function setup({ responses = [], available = true, packaged = true, portable = false,
  backup = false, windows = 1, failDownload = false, failInstall = false, failSave = false } = {}) {
  const updater = new EventEmitter()
  const window = new EventEmitter()
  const counts = { checks: 0, downloads: 0, installs: 0, saves: 0, flushes: 0 }
  const dialogs = []
  const states = []
  const installArguments = []
  const handlers = {}
  const frame = {}
  window.webContents = { mainFrame: frame,
    send: (_channel, state) => states.push(state),
    session: { flushStorageData: async () => { counts.flushes++ } } }
  window.isDestroyed = () => false
  window.setProgressBar = () => {}
  updater.checkForUpdates = async () => {
    counts.checks++
    return { isUpdateAvailable: available, updateInfo: { version: '1.0.1' } }
  }
  updater.downloadUpdate = async () => {
    counts.downloads++
    updater.emit('download-progress', { percent: 50, transferred: 1024, total: 2048 })
    if (failDownload) throw new Error('Offline')
  }
  updater.quitAndInstall = (...args) => {
    counts.installs++
    installArguments.push(args)
    if (failInstall) updater.emit('error', new Error('Installer failed'))
  }
  const locked = runInNewContext(`${source}\nregisterUpdates(mainWindow, backupBusy, savePending)`, {
    app: { isPackaged: packaged, getVersion: () => '1.0.0' },
    BrowserWindow: { getAllWindows: () => Array(windows).fill(window) },
    dialog: { showMessageBox: async (_window, options) => {
      dialogs.push(options)
      return { response: responses.shift() ?? 1 }
    } },
    ipcMain: { handle: (name, callback) => { handlers[name] = callback } },
    autoUpdater: updater,
    process: { env: portable ? { PORTABLE_EXECUTABLE_FILE: 'reader.exe' } : {} },
    mainWindow: () => window, backupBusy: () => backup,
    savePending: async () => { counts.saves++; if (failSave) throw new Error('Save failed') }
  })
  const event = { sender: window.webContents, senderFrame: frame }
  return { updater, counts, dialogs, states, installArguments, locked,
    check: () => handlers['updates:check'](event),
    snapshot: () => handlers['updates:state'](event),
    untrusted: () => handlers['updates:check']({ sender: {}, senderFrame: frame }),
    untrustedState: () => handlers['updates:state']({ sender: {}, senderFrame: frame }) }
}

async function main() {
  let test = setup({ responses: [1] })
  assert.equal(test.updater.autoDownload, false)
  assert.equal(test.updater.autoInstallOnAppQuit, false)
  await test.check()
  assert.equal(test.counts.downloads, 0, 'Declining must not download')

  test = setup({ responses: [0] })
  await test.check()
  assert.equal(test.counts.downloads, 1)
  assert.equal(test.dialogs.length, 1, 'One consent must download and install without another prompt')
  assert.equal(test.counts.installs, 1)
  assert.deepEqual(test.installArguments, [[true, true]], 'Installer must be silent and relaunch the app')
  assert.equal(test.counts.saves, 1)
  assert.equal(test.counts.flushes, 1)
  assert.equal(test.states.find(state => state.percent === 50).transferred, 1024)
  assert.equal(test.snapshot().phase, 'installing')
  assert.equal(test.locked(), true)
  assert.match(await test.check(), /already running/)

  for (const options of [{ packaged: false }, { portable: true }, { backup: true }]) {
    test = setup(options)
    await test.check()
    assert.equal(test.counts.checks, 0)
  }
  test = setup({ available: false })
  assert.match(await test.check(), /latest version/)
  assert.equal(test.dialogs.length, 0)

  test = setup({ responses: [0], windows: 2 })
  await test.check()
  assert.equal(test.counts.installs, 0, 'Additional windows must prevent installation')
  assert.equal(test.counts.downloads, 0)
  assert.equal(test.snapshot().phase, 'error')

  test = setup({ responses: [0], failDownload: true })
  assert.match(await test.check(), /Could not/)
  assert.equal(test.counts.installs, 0)
  assert.equal(test.snapshot().phase, 'error')
  assert.equal(test.locked(), false)
  test.updater.downloadUpdate = async () => { test.counts.downloads++ }
  test.dialogs.length = 0
  // A failed download needs a fresh confirmation on retry.
  await test.check()
  assert.equal(test.dialogs.length, 1)

  test = setup({ responses: [0], failInstall: true })
  await test.check()
  assert.equal(test.snapshot().phase, 'error')
  assert.equal(test.locked(), false)
  test.updater.quitAndInstall = (...args) => { test.installArguments.push(args); test.counts.installs++ }
  await test.check()
  assert.equal(test.counts.downloads, 1, 'Retry installation reuses the accepted download')
  assert.equal(test.dialogs.length, 1, 'Retry needs no second consent for the downloaded update')
  assert.equal(test.snapshot().phase, 'installing')
  test.updater.emit('error', new Error('Asynchronous install failure'))
  assert.equal(test.snapshot().phase, 'error')
  assert.equal(test.locked(), false)

  test = setup({ responses: [0], failSave: true })
  await test.check()
  assert.equal(test.counts.installs, 0, 'Do not install if saving data fails')
  assert.equal(test.locked(), false)

  test = setup()
  assert.throws(test.untrusted, /Invalid update request/)
  assert.throws(test.untrustedState, /Invalid update request/)
  const first = test.check()
  assert.match(await test.check(), /already running/)
  await first
  console.log('Updates: single consent, progress, silent install/relaunch, data flush, retries, errors, locking and IPC validation passed.')
}
main().catch(error => { console.error(error); process.exitCode = 1 })
