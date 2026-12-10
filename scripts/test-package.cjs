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
    assert.equal(await app.evaluate(({ app }) => app.isPackaged), true)
    assert.deepEqual(errors, [])
    console.log('Packaged Windows app: startup, library IPC, settings and renderer isolation passed.')
  } finally {
    if (app) await app.close()
    await rm(temp, { recursive: true, force: true })
  }
}
main().catch(error => { console.error(error); process.exitCode = 1 })
