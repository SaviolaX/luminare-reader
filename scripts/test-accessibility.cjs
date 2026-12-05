const { _electron: electron } = require('playwright-core')
const { mkdtemp, writeFile, rm, readdir } = require('node:fs/promises')
const { tmpdir } = require('node:os')
const { join, resolve } = require('node:path')
const assert = require('node:assert/strict')

async function tabTo(page, locator) {
  for (let i = 0; i < 100; i++) {
    if (await locator.evaluate(el => el === document.activeElement)) return
    await page.keyboard.press('Tab')
  }
  throw new Error(`Недоступний через Tab: ${locator}`)
}

async function fits(locator) {
  const result = await locator.evaluate(el => {
    const r = el.getBoundingClientRect()
    return { visible: r.width > 0 && r.height > 0 && r.left >= -1 && r.top >= -1 &&
      r.right <= innerWidth + 1 && r.bottom <= innerHeight + 1,
    rect: { x: r.x, y: r.y, width: r.width, height: r.height }, viewport: [innerWidth, innerHeight] }
  })
  assert.ok(result.visible, `Елемент за межами вікна: ${locator}: ${JSON.stringify(result)}`)
}

async function main() {
  const file = (await readdir(resolve('test-books'))).find(name => name.endsWith('.epub'))
  if (!file) throw new Error('Потрібна тестова EPUB-книга')
  for (const scale of [1.25, 1.5, 1.75, 2]) {
    const temp = await mkdtemp(join(process.env.OPENCODE_TEST_TEMP || tmpdir(), 'reader-accessibility-'))
    let app
    try {
      await writeFile(join(temp, 'books.json'), JSON.stringify([resolve('test-books', file)]))
      app = await electron.launch({
        args: ['.', `--force-device-scale-factor=${scale}`],
        env: { ...process.env, READER_TEST_USER_DATA: temp }
      })
      const page = await app.firstWindow()
      await page.locator('.book-open').waitFor()
      const handle = await app.browserWindow(page)
      await handle.evaluate(win => win.setBounds({ width: 800, height: 600 }))
      assert.ok(Math.abs(await page.evaluate(() => devicePixelRatio) - scale) < 0.02)
      const settings = page.locator('.library-settings summary')
      await tabTo(page, settings)
      assert.ok(await settings.evaluate(el => getComputedStyle(el).outlineStyle !== 'none'), 'Немає видимого індикатора фокусу')
      await page.keyboard.press('Enter')
      await page.locator('.library-settings .settings-menu').waitFor()
      await page.locator('.library-settings select').selectOption('custom')
      await fits(page.locator('.library-settings .settings-menu'))
      await tabTo(page, page.getByRole('button', { name: 'Close settings', exact: true }))
      await page.keyboard.press('Enter')
      assert.ok(await settings.evaluate(el => el === document.activeElement))
      await page.keyboard.press('Shift+Tab')
      assert.ok(!await settings.evaluate(el => el === document.activeElement), 'Shift+Tab не змінює фокус')
      await page.keyboard.press('Tab')
      assert.ok(await settings.evaluate(el => el === document.activeElement), 'Tab не повертає фокус')
      const open = page.locator('.book-open').first()
      await tabTo(page, open)
      await page.keyboard.press('Enter')
      await page.locator('.pages iframe').first().waitFor()
      await page.getByText('Opening your book…').waitFor({ state: 'hidden' })
      for (const name of ['Contents', 'Search', 'Highlights']) await fits(page.getByRole('button', { name, exact: true }))
      await fits(page.locator('.reading-settings-panel summary'))
      assert.ok(await page.locator('.pages').evaluate(el => el.clientWidth >= 250), 'Замало місця для тексту')
      const contents = page.getByRole('button', { name: 'Contents', exact: true })
      await tabTo(page, contents)
      await page.keyboard.press('Enter')
      await page.locator('.toc-panel').waitFor({ state: 'detached' })
      await page.keyboard.press('Enter')
      const grip = page.getByRole('separator')
      await tabTo(page, grip)
      const width = Number(await grip.getAttribute('aria-valuenow'))
      await page.keyboard.press('ArrowRight')
      assert.equal(Number(await grip.getAttribute('aria-valuenow')), width + 20)
      await page.keyboard.press('ArrowLeft')
      await page.keyboard.press('Control+f')
      const query = page.getByRole('searchbox', { name: 'Find text' })
      await query.waitFor()
      assert.ok(await query.evaluate(el => el === document.activeElement))
      await fits(page.locator('.book-search'))
      await page.keyboard.press('Escape')
      assert.ok(await page.getByRole('button', { name: 'Search', exact: true }).evaluate(el => el === document.activeElement))
      const readerSettings = page.locator('.reading-settings-panel summary')
      await tabTo(page, readerSettings)
      await page.keyboard.press('Enter')
      await fits(page.locator('.reading-settings-panel .settings-menu'))
      const reset = page.getByRole('button', { name: 'Reset reading settings' })
      await tabTo(page, reset)
      await fits(reset)
      await page.keyboard.press('Escape')
      assert.ok(await readerSettings.evaluate(el => el === document.activeElement))
      // A small work area can override the usual 800×600 minimum at high DPI.
      await handle.evaluate(win => { win.setMinimumSize(0, 0); win.setBounds({ width: 640, height: 440 }) })
      for (const name of ['Contents', 'Search', 'Highlights']) await fits(page.getByRole('button', { name, exact: true }))
      await fits(readerSettings)
      assert.ok(await page.locator('.pages').evaluate(el => el.clientWidth >= 250), 'Замало місця для тексту в малому вікні')
      await page.keyboard.press('Enter')
      await fits(page.locator('.reading-settings-panel .settings-menu'))
      await tabTo(page, reset)
      await fits(reset)
      await page.keyboard.press('Escape')
      await page.getByRole('button', { name: 'Library', exact: false }).click()
      await settings.click()
      await fits(page.locator('.library-settings .settings-menu'))
      await tabTo(page, page.getByLabel('Theme name'))
      await fits(page.getByLabel('Theme name'))
      await page.keyboard.press('Escape')
      for (const view of ['List', 'Cards']) {
        await page.getByRole('button', { name: view, exact: true }).click()
        assert.ok(await page.locator('.content').first().evaluate(el => el.scrollWidth <= el.clientWidth + 1),
          `Горизонтальне переповнення бібліотеки: ${view}`)
      }
      console.log(`Масштаб ${scale * 100}%: бібліотека, читалка, панелі, Tab / Enter / Esc і клавіатурна зміна ширини змісту.`)
    } finally {
      if (app) await app.close()
      await rm(temp, { recursive: true, force: true })
    }
  }
}
main().catch(error => { console.error(error); process.exitCode = 1 })
