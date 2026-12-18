const { _electron: electron } = require('playwright-core')
const { mkdtemp, readFile, writeFile, rm, readdir } = require('node:fs/promises')
const { tmpdir } = require('node:os')
const { join, resolve } = require('node:path')
const assert = require('node:assert/strict')

async function main() {
  const temp = await mkdtemp(join(process.env.OPENCODE_TEST_TEMP || tmpdir(), 'reader-windows-'))
  let app
  const launch = async () => {
    app = await electron.launch({ args: ['.'], env: { ...process.env, READER_TEST_USER_DATA: temp } })
    const page = await app.firstWindow()
    await page.locator('.library-shell').waitFor()
    const handle = await app.browserWindow(page)
    await page.waitForFunction(() => document.visibilityState === 'visible')
    return { page, handle }
  }
  try {
    const file = (await readdir(resolve('test-books'))).find(name => name.endsWith('.epub'))
    if (!file) throw new Error('Потрібна тестова EPUB-книга')
    const bookPath = resolve('test-books', file)
    await writeFile(join(temp, 'books.json'), JSON.stringify([bookPath]))
    let { page, handle } = await launch()
    await page.locator('.window-titlebar').waitFor()
    assert.equal(await handle.evaluate(win => win.isMenuBarVisible()), false)
    assert.ok(await page.locator('.library-shell').evaluate(el =>
      el.getBoundingClientRect().bottom <= innerHeight + 1), 'Панель вікна витісняє бібліотеку за межі екрана')
    assert.equal(await page.evaluate(async () => {
      try { await window.library.windowTheme('invalid', '#ffffff'); return false }
      catch { return true }
    }), true, 'IPC приймає некоректний колір')
    await app.evaluate(({ Menu }) => {
      const menu = Menu.getApplicationMenu()
      if (!menu) throw new Error('Відсутнє меню застосунку')
      const popup = menu.popup
      globalThis.titlebarMenuOpened = false
      menu.popup = function (options) {
        globalThis.titlebarMenuOpened = !!options.window
        menu.popup = popup
      }
    })
    await page.getByRole('button', { name: 'Application menu', exact: true }).click()
    assert.equal(await app.evaluate(() => globalThis.titlebarMenuOpened), true, 'Кнопка не відкриває меню')
    const area = await app.evaluate(({ screen }) => screen.getPrimaryDisplay().workArea)
    const mainBounds = { x: area.x + 12, y: area.y + 12, width: Math.min(900, area.width - 24), height: Math.min(650, area.height - 24) }
    await handle.evaluate((win, bounds) => win.setBounds(bounds), mainBounds)
    const expectedMain = await handle.evaluate(win => win.getBounds())
    const popupBounds = {}
    for (const [index, kind] of ['note', 'highlights', 'link'].entries()) {
      const pending = app.waitForEvent('window')
      await page.evaluate(({ kind, bookPath }) => window.library.openWindow(kind, bookPath, 'chapter', 'Geometry test'), { kind, bookPath })
      const popup = await pending
      await popup.locator('main').waitFor()
      const popupHandle = await app.browserWindow(popup)
      await popup.waitForFunction(() => document.visibilityState === 'visible')
      await popupHandle.evaluate((win, bounds) => win.setBounds(bounds), {
        x: area.x + 30 + index * 20, y: area.y + 30 + index * 20, width: 480 + index * 40, height: 400 + index * 40
      })
      popupBounds[kind] = await popupHandle.evaluate(win => win.getBounds())
      await Promise.all([popup.waitForEvent('close'), popupHandle.evaluate(win => win.close())])
    }
    await handle.evaluate(win => win.maximize())
    assert.equal(await handle.evaluate(win => win.isMaximized()), true)
    await app.close()
    const saved = JSON.parse(await readFile(join(temp, 'window-state.json'), 'utf8'))
    assert.deepEqual(saved.main.bounds, expectedMain)
    assert.equal(saved.main.maximized, true)
    ;({ page, handle } = await launch())
    assert.equal(await handle.evaluate(win => win.isMaximized()), true)
    await handle.evaluate(win => win.unmaximize())
    assert.deepEqual(await handle.evaluate(win => win.getBounds()), expectedMain)
    for (const kind of ['note', 'highlights', 'link']) {
      const pending = app.waitForEvent('window')
      await page.evaluate(({ kind, bookPath }) => window.library.openWindow(kind, bookPath, 'chapter', 'Geometry test'), { kind, bookPath })
      const popup = await pending
      await popup.locator('main').waitFor()
      const popupHandle = await app.browserWindow(popup)
      assert.deepEqual(await popupHandle.evaluate(win => win.getBounds()), popupBounds[kind])
      await Promise.all([popup.waitForEvent('close'), popupHandle.evaluate(win => win.close())])
    }
    await handle.evaluate(win => win.minimize())
    await app.close()
    ;({ page, handle } = await launch())
    assert.equal(await handle.evaluate(win => win.isMinimized()), false)
    assert.deepEqual(await handle.evaluate(win => win.getBounds()), expectedMain)
    await app.close()
    await writeFile(join(temp, 'window-state.json'), JSON.stringify({
      main: { bounds: { x: -90000, y: 90000, width: 90000, height: 90000 }, maximized: false },
      note: { bounds: { x: 'bad', width: -1 }, maximized: 'bad' }
    }))
    ;({ page, handle } = await launch())
    const restored = await handle.evaluate(win => win.getBounds())
    const visible = await app.evaluate(({ screen }, bounds) => {
      const area = screen.getDisplayMatching(bounds).workArea
      return bounds.x >= area.x && bounds.y >= area.y &&
        bounds.x + bounds.width <= area.x + area.width && bounds.y + bounds.height <= area.y + area.height
    }, restored)
    assert.equal(visible, true, 'Вікно має залишатися в межах доступного екрана')
    console.log('Перевірено перезапуск, геометрію чотирьох типів вікон, розгорнутий стан, вихід зі згорнутого стану й недоступний екран.')
  } finally {
    if (app) await app.close()
    await rm(temp, { recursive: true, force: true })
  }
}
main().catch(error => { console.error(error); process.exitCode = 1 })
