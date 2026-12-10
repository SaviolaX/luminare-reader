const { _electron: electron } = require('playwright-core')
const { mkdtemp, rm } = require('node:fs/promises')
const { tmpdir } = require('node:os')
const { join, resolve } = require('node:path')
const assert = require('node:assert/strict')

async function main() {
  const temp = await mkdtemp(join(process.env.OPENCODE_TEST_TEMP || tmpdir(), 'reader-package-'))
  let app
  try {
    app = await electron.launch({
      executablePath: resolve('release/win-unpacked/Luminare Reader.exe'),
      env: { ...process.env, READER_TEST_USER_DATA: temp }
    })
    const page = await app.firstWindow()
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    await page.getByRole('heading', { name: 'Your Library', exact: true }).waitFor()
    assert.deepEqual(await page.evaluate(() => window.library.list()), [])
    assert.equal(await page.evaluate(() => typeof window.require), 'undefined')
    await page.locator('.library-settings summary').click()
    await page.getByRole('button', { name: 'Create backup…' }).waitFor()
    await page.getByRole('button', { name: 'Check for updates' }).click()
    await page.getByRole('status').filter({ hasText: 'Updates are disabled in development and test builds.' }).waitFor()
    const about = page.getByRole('region', { name: 'About Luminare Reader' })
    const version = require('../package.json').version
    await about.getByText(`Luminare Reader · Version ${version}`, { exact: true }).waitFor()
    assert.equal(await page.evaluate(() => window.library.appVersion()), version)
    // Exercise IPC without opening Explorer on the developer's machine or CI.
    await app.evaluate(({ shell }) => {
      globalThis.testOpenedDataPath = null
      shell.openPath = async path => { globalThis.testOpenedDataPath = path; return 'Test failure' }
    })
    await about.getByRole('button', { name: 'Open data folder' }).click()
    await about.getByRole('alert').waitFor()
    assert.equal(await app.evaluate(() => globalThis.testOpenedDataPath), temp)
    await app.evaluate(({ shell }) => {
      shell.openPath = async path => { globalThis.testOpenedDataPath = path; return '' }
    })
    await about.getByRole('button', { name: 'Open data folder' }).click()
    await about.getByRole('button', { name: 'Open data folder' }).waitFor()
    await page.waitForFunction(() => !document.querySelector('[aria-label="About Luminare Reader"] button').disabled)
    assert.equal(await about.getByRole('alert').count(), 0)
    await page.getByRole('button', { name: 'Close settings', exact: true }).click()
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0].webContents.send('updates:state', {
        phase: 'downloading', message: 'Downloading update…',
        percent: 50, transferred: 5 * 1024 * 1024, total: 10 * 1024 * 1024
      })
    })
    const progress = page.getByRole('region', { name: 'Update progress' })
    await progress.getByText('50% · 5.0 / 10.0 MB', { exact: true }).waitFor()
    assert.equal(await progress.getByRole('progressbar').getAttribute('value'), '50')
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0].webContents.send('updates:state', {
        phase: 'installing', message: 'Installing update… The app will close and reopen automatically.'
      })
    })
    await progress.getByRole('progressbar', { name: 'Installing update' }).waitFor()
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0].webContents.send('updates:state', { phase: 'error', message: 'Test update error' })
    })
    await progress.getByRole('alert').waitFor()
    await progress.getByRole('button', { name: 'Retry update' }).waitFor()
    await progress.getByRole('button', { name: 'Dismiss' }).click()
    await progress.waitFor({ state: 'hidden' })
    assert.equal(await app.evaluate(({ app }) => app.isPackaged), true)
    assert.deepEqual(errors, [])
    console.log('Packaged Windows app: startup, library IPC, settings and renderer isolation passed.')
  } finally {
    if (app) await app.close()
    await rm(temp, { recursive: true, force: true })
  }
}
main().catch(error => { console.error(error); process.exitCode = 1 })
