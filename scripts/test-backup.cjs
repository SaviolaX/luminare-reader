const { _electron: electron } = require('playwright-core')
const { mkdtemp, mkdir, readFile, writeFile, rm, readdir } = require('node:fs/promises')
const { tmpdir } = require('node:os')
const { join, resolve } = require('node:path')
const { createHash } = require('node:crypto')
const assert = require('node:assert/strict')

async function main() {
  const temp = await mkdtemp(join(process.env.OPENCODE_TEST_TEMP || tmpdir(), 'reader-backup-'))
  let app
  async function launch(profile) {
    app = await electron.launch({ args: ['.'], env: { ...process.env, READER_TEST_USER_DATA: profile } })
    const page = await app.firstWindow()
    await page.locator('.library-shell').waitFor()
    return page
  }
  async function selectBackup(file, response = 1) {
    await app.evaluate(({ dialog }, { file, response }) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] })
      dialog.showMessageBox = async () => ({ response })
    }, { file, response })
  }
  const storage = page => page.evaluate(() => Object.fromEntries(Object.entries(localStorage).sort()))
  try {
    const source = join(temp, 'source')
    const target = join(temp, 'target')
    await mkdir(join(source, 'covers'), { recursive: true })
    await mkdir(target)
    const file = (await readdir(resolve('test-books'))).find(name => name.endsWith('.epub'))
    if (!file) throw new Error('Потрібна тестова EPUB-книга')
    const path = resolve('test-books', file)
    const missingPath = join(temp, 'недоступна.epub')
    const note = JSON.stringify(['note', path, 'chapter'])
    const removedNote = JSON.stringify(['note', missingPath, 'removed'])
    const entries = {
      [note]: '**Нотатка** українською',
      [removedNote]: 'Запис видаленої книги',
      [JSON.stringify(['highlight', path, 'epubcfi(/6/2!/4/2:0)'])]: 'Цитата',
      [`position:${path}`]: 'epubcfi(/6/2!/4/2:0)',
      [`progress:${path}`]: '42',
      [`last-opened:${path}`]: '123456789',
      [`book-status:${path}`]: '{"reading":"reading","favorite":true}',
      [`book-metadata:${path}`]: '{"title":"Назва","author":"Автор"}',
      'reading-settings': '{"theme":"dark","size":120,"font":"Arial"}',
      'library-sort': 'author', 'library-view': 'list'
    }
    const coverId = `${createHash('sha256').update(path).digest('hex')}.json`
    const cover = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aL1sAAAAASUVORK5CYII='
    await writeFile(join(source, 'books.json'), JSON.stringify([path]))
    await writeFile(join(source, 'covers', coverId), cover)
    let page = await launch(source)
    await page.evaluate(entries => { for (const [key, value] of Object.entries(entries)) localStorage.setItem(key, value) }, entries)
    const backupPath = join(temp, 'копія.json')
    await app.evaluate(({ dialog }, file) => {
      dialog.showSaveDialog = async (_owner, options) => {
        if (!options.properties.includes('showOverwriteConfirmation')) throw new Error('Missing overwrite confirmation')
        return { canceled: false, filePath: file }
      }
    }, backupPath)
    await page.locator('.library-settings summary').click()
    await page.getByRole('button', { name: 'Create backup…' }).click()
    await page.getByRole('status').filter({ hasText: 'Backup saved:' }).waitFor()
    const backup = JSON.parse(await readFile(backupPath, 'utf8'))
    assert.deepEqual(Object.fromEntries(backup.storage), entries)
    assert.deepEqual(backup.books, [path])
    assert.deepEqual(backup.covers, [{ id: coverId, data: cover }])
    const original = await readFile(backupPath, 'utf8')
    await app.evaluate(({ dialog }, file) => { dialog.showSaveDialog = async () => ({ canceled: true, filePath: file }) }, backupPath)
    assert.equal(await page.evaluate(() => window.library.createBackup()), null)
    assert.equal(await readFile(backupPath, 'utf8'), original)
    await app.evaluate(({ dialog }, file) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: file }) }, join(temp, 'absent', 'copy.json'))
    await assert.rejects(() => page.evaluate(() => window.library.createBackup()))
    assert.equal(await readFile(backupPath, 'utf8'), original)
    await app.close()

    page = await launch(target)
    await selectBackup(backupPath, 0)
    assert.equal(await page.evaluate(() => window.library.restoreBackup()), false)
    assert.deepEqual(await storage(page), {})
    await app.evaluate(({ dialog }) => { dialog.showOpenDialog = async () => ({ canceled: true, filePaths: [] }) })
    assert.equal(await page.evaluate(() => window.library.restoreBackup()), false)
    await selectBackup(backupPath)
    await page.locator('.library-settings summary').click()
    await page.getByRole('button', { name: 'Restore backup…' }).click()
    await page.locator('.book-open').first().waitFor()
    assert.deepEqual(await storage(page), entries)
    assert.equal(await readFile(join(target, 'covers', coverId), 'utf8'), cover)
    assert.deepEqual(JSON.parse(await readFile(join(target, 'books.json'), 'utf8')), [path])
    await app.close()
    page = await launch(target)
    assert.deepEqual(await storage(page), entries)
    assert.deepEqual(await page.evaluate(() => window.library.list()), [path])
    assert.equal(await page.evaluate(path => window.library.getCover(path), path), cover)
    assert.equal(await page.locator('.book-card strong').first().textContent(), 'Назва')

    // Conflicts keep current values; missing records and unavailable EPUB paths are added.
    await page.evaluate(note => localStorage.setItem(note, 'Новіша нотатка'), note)
    const extended = { ...backup, books: [...backup.books, missingPath], storage: [...backup.storage, ['progress:missing.epub', '5']] }
    const extendedPath = join(temp, 'extended.json')
    await writeFile(extendedPath, JSON.stringify(extended))
    await selectBackup(extendedPath)
    assert.equal(await page.evaluate(() => window.library.restoreBackup()), true)
    assert.equal(await page.evaluate(note => localStorage.getItem(note), note), 'Новіша нотатка')
    assert.deepEqual(await page.evaluate(() => window.library.list()), [path, missingPath])
    const before = await storage(page)
    const beforeBooks = await readFile(join(target, 'books.json'), 'utf8')
    for (const invalid of ['{bad json', JSON.stringify({ ...backup, version: 99 }),
      JSON.stringify({ ...backup, covers: [{ id: '../books.json', data: cover }] }),
      JSON.stringify({ ...backup, storage: [['unknown-key', 'value']] })]) {
      const invalidPath = join(temp, 'invalid.json')
      await writeFile(invalidPath, invalid)
      await selectBackup(invalidPath)
      await assert.rejects(() => page.evaluate(() => window.library.restoreBackup()))
      assert.deepEqual(await storage(page), before)
      assert.equal(await readFile(join(target, 'books.json'), 'utf8'), beforeBooks)
    }

    // Quota failure must remove every key added before the failure and every new cover.
    const newCoverId = `${'a'.repeat(64)}.json`
    const quotaPath = join(temp, 'quota.json')
    await writeFile(quotaPath, JSON.stringify({ ...backup, storage: [
      ['progress:rollback.epub', '17'], [JSON.stringify(['note', path, 'huge']), 'quota-test']
    ], covers: [{ id: newCoverId, data: cover }] }))
    await selectBackup(quotaPath)
    await page.evaluate(() => {
      window.originalSetItem = Storage.prototype.setItem
      Storage.prototype.setItem = function(key, value) {
        if (value === 'quota-test') throw new DOMException('Storage quota exceeded', 'QuotaExceededError')
        return window.originalSetItem.call(this, key, value)
      }
    })
    await assert.rejects(() => page.evaluate(() => window.library.restoreBackup()))
    await page.evaluate(() => { Storage.prototype.setItem = window.originalSetItem; delete window.originalSetItem })
    assert.deepEqual(await storage(page), before)
    assert.ok(!(await readdir(join(target, 'covers'))).includes(newCoverId))
    assert.equal(await readFile(join(target, 'books.json'), 'utf8'), beforeBooks)

    // A failed library write also rolls back added localStorage and covers.
    await writeFile(quotaPath, JSON.stringify({ ...backup, storage: [['progress:rollback.epub', '17']], covers: [{ id: newCoverId, data: cover }] }))
    await mkdir(join(target, 'books.json.tmp'))
    await assert.rejects(() => page.evaluate(() => window.library.restoreBackup()))
    assert.deepEqual(await storage(page), before)
    assert.ok(!(await readdir(join(target, 'covers'))).includes(newCoverId))
    await rm(join(target, 'books.json.tmp'), { recursive: true })
    assert.equal(await page.evaluate(() => window.library.restoreBackup()), true)

    const pending = app.waitForEvent('window')
    await page.evaluate(path => window.library.openWindow('note', path, 'chapter', 'Note'), path)
    const popup = await pending
    await popup.locator('textarea').waitFor()
    await assert.rejects(() => page.evaluate(() => window.library.restoreBackup()))
    await assert.rejects(() => popup.evaluate(() => window.library.createBackup()))
    await popup.close()
    assert.ok(!(await readdir(join(target, 'covers'))).some(name => name.endsWith('.tmp')))
    assert.equal(await readFile(backupPath, 'utf8'), original)
    console.log('Перевірено копіювання, відновлення після перезапуску, конфлікти, кирилицю, обкладинки, відсутні EPUB, скасування, пошкоджені файли, квоту, відкат і повторну спробу.')
  } finally {
    if (app) await app.close()
    await rm(temp, { recursive: true, force: true })
  }
}
main().catch(error => { console.error(error); process.exitCode = 1 })
