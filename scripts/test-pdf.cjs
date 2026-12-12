const { _electron: electron } = require('playwright-core')
const { mkdtemp, writeFile, rm, readFile } = require('node:fs/promises')
const { tmpdir } = require('node:os')
const { join, resolve } = require('node:path')
const assert = require('node:assert/strict')

function fixture() {
  const stream = text => {
    const value = `BT /F1 24 Tf 50 750 Td (${text}) Tj ET`
    return `<< /Length ${value.length} >>\nstream\n${value}\nendstream`
  }
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R /Outlines 9 0 R >>',
    '<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 1200] /Resources << /Font << /F1 5 0 R >> >> /Contents 6 0 R >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 1200] /Resources << /Font << /F1 5 0 R >> >> /Contents 7 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    stream('First page'), stream('Unique PDF passage'),
    '<< /Title (PDF test book) /Author (Test author) >>',
    '<< /Type /Outlines /First 10 0 R /Last 10 0 R /Count 1 >>',
    '<< /Title (Second chapter) /Parent 9 0 R /Dest [4 0 R /Fit] >>'
  ]
  let source = '%PDF-1.7\n'
  const offsets = [0]
  objects.forEach((object, index) => { offsets.push(Buffer.byteLength(source)); source += `${index + 1} 0 obj\n${object}\nendobj\n` })
  const xref = Buffer.byteLength(source)
  source += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`
  source += offsets.slice(1).map(offset => `${String(offset).padStart(10, '0')} 00000 n \n`).join('')
  source += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R /Info 8 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  return source
}

async function main() {
  const temp = await mkdtemp(join(process.env.OPENCODE_TEST_TEMP || tmpdir(), 'reader-pdf-'))
  const path = join(temp, 'книга.PDF')
  const broken = join(temp, 'broken.pdf')
  const profile = join(temp, 'profile')
  const original = fixture()
  await writeFile(path, original)
  await writeFile(broken, 'invalid PDF')
  let app
  const errors = []
  async function launch(userData = profile) {
    app = await electron.launch({
      ...(process.argv.includes('--packaged')
        ? { executablePath: resolve('release/win-unpacked/Luminare Reader.exe') }
        : { args: ['.'] }),
      env: { ...process.env, READER_TEST_USER_DATA: userData }
    })
    const page = await app.firstWindow()
    page.on('pageerror', error => errors.push(error.message))
    await page.locator('.library-shell').waitFor()
    return page
  }
  async function rendered(page, text) {
    await page.locator('.pdf-page .textLayer').getByText(text, { exact: true }).waitFor()
    await page.getByText('Opening your book…').waitFor({ state: 'hidden' })
    await page.waitForFunction(() => document.querySelector(`.pdf-page[data-page="${document.querySelector('[aria-label="Page number"]').value}"]`)?.dataset.rendered === 'true')
  }
  try {
    let page = await launch()
    await app.evaluate(({ dialog }, paths) => {
      dialog.showOpenDialog = async options => {
        const assertFilter = options.filters.some(filter => filter.extensions.includes('pdf'))
        if (!assertFilter) throw new Error('Missing PDF filter')
        return { canceled: false, filePaths: paths }
      }
    }, [path, broken])
    await page.getByRole('button', { name: 'Import Books' }).first().click()
    await page.getByRole('button', { name: 'Open: PDF test book', exact: true }).click()
    await rendered(page, 'First page')
    assert.equal(await page.locator('.pdf-page canvas').first().evaluate(canvas => {
      const data = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data
      return data.some((value, index) => index % 4 !== 3 && value < 100)
    }), true)
    // Scroll across the page boundary without the navigation buttons.
    await page.locator('.pdf-scroll').evaluate(node => {
      node.scrollTop = node.querySelector('[data-page="2"]').offsetTop + 100
    })
    await page.waitForFunction(() => document.querySelector('[aria-label="Page number"]').value === '2')
    await rendered(page, 'Unique PDF passage')
    await page.getByRole('button', { name: 'Previous page' }).click()
    await page.waitForFunction(() => document.querySelector('[aria-label="Page number"]').value === '1')
    await page.getByRole('button', { name: 'Contents', exact: true }).click()
    await page.getByRole('button', { name: 'Second chapter' }).click()
    await rendered(page, 'Unique PDF passage')
    await page.getByRole('button', { name: 'Close contents' }).click()
    await page.getByRole('combobox', { name: 'PDF zoom' }).selectOption('1.5')
    await rendered(page, 'Unique PDF passage')
    await page.locator('.pdf-scroll').evaluate(node => { node.scrollTop = node.querySelector('[data-page="2"]').offsetTop + 400 })
    await page.waitForFunction(path => JSON.parse(localStorage.getItem(`position:${path}`)).top > 0, path)
    const notePending = app.waitForEvent('window')
    await page.getByRole('button', { name: 'Page note', exact: true }).click()
    const note = await notePending
    await note.locator('#chapter-note').fill('Нотатка до PDF')
    await note.close()
    await page.keyboard.press('Control+f')
    await page.getByRole('searchbox', { name: 'Find text' }).fill('unique')
    await page.getByRole('button', { name: 'Find', exact: true }).click()
    await page.locator('.pdf-search-results button').waitFor()
    assert.match(await page.locator('.pdf-search-results').innerText(), /Page 2/)
    await page.getByRole('button', { name: 'Close search' }).click()
    await rendered(page, 'Unique PDF passage')
    await app.evaluate(({ Menu }) => {
      const popup = Menu.prototype.popup
      Menu.prototype.popup = function(options) {
        Menu.prototype.popup = popup
        this.items.find(item => item.label === 'Highlight').click()
        options.callback()
      }
    })
    await page.locator('.pdf-page[data-page="2"] .textLayer').getByText('Unique PDF passage', { exact: true }).evaluate(node => {
      const range = document.createRange()
      range.setStart(node.firstChild, 0)
      range.setEnd(node.firstChild, 10)
      getSelection().removeAllRanges()
      getSelection().addRange(range)
      node.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
    })
    await page.locator('.pdf-page[data-page="2"] .pdf-highlight').first().waitFor()
    const highlight = await page.evaluate(path => {
      const key = Object.keys(localStorage).find(key => key.startsWith(JSON.stringify(['highlight', path]).slice(0, -1)))
      return { key, text: localStorage.getItem(key) }
    }, path)
    assert.equal(highlight.text, 'Unique PDF')
    const markBefore = await page.locator('.pdf-page[data-page="2"] .pdf-highlight').first().evaluate(node => ({
      left: node.style.left, top: node.style.top, width: node.getBoundingClientRect().width
    }))
    await page.getByRole('combobox', { name: 'PDF zoom' }).selectOption('1')
    await rendered(page, 'Unique PDF passage')
    const markAfter = await page.locator('.pdf-page[data-page="2"] .pdf-highlight').first().evaluate(node => ({
      left: node.style.left, top: node.style.top, width: node.getBoundingClientRect().width
    }))
    assert.equal(markAfter.left, markBefore.left)
    assert.equal(markAfter.top, markBefore.top)
    assert.ok(Math.abs(markAfter.width / markBefore.width - 1 / 1.5) < .01)
    await page.getByRole('combobox', { name: 'PDF zoom' }).selectOption('1.5')
    await rendered(page, 'Unique PDF passage')
    await page.getByRole('combobox', { name: 'PDF theme' }).selectOption('dark')
    assert.match(await page.locator('.pdf-page canvas').first().evaluate(node => getComputedStyle(node).filter), /invert\(1\)/)
    const saved = await page.evaluate(path => localStorage.getItem(`position:${path}`), path)
    await app.close()
    page = await launch()
    await page.getByRole('button', { name: 'Open: PDF test book', exact: true }).click()
    await rendered(page, 'Unique PDF passage')
    assert.equal(await page.getByRole('combobox', { name: 'PDF zoom' }).inputValue(), '1.5')
    assert.equal(await page.getByRole('combobox', { name: 'PDF theme' }).inputValue(), 'dark')
    await page.locator('.pdf-page[data-page="2"] .pdf-highlight').first().waitFor()
    assert.equal(await page.evaluate(key => localStorage.getItem(key), highlight.key), highlight.text)
    const restored = await page.evaluate(path => JSON.parse(localStorage.getItem(`position:${path}`)), path)
    assert.equal(restored.page, 2)
    assert.ok(Math.abs(restored.top - JSON.parse(saved).top) < 0.01, `Saved ${saved}; restored ${JSON.stringify(restored)}`)
    assert.equal(await page.evaluate(path => localStorage.getItem(JSON.stringify(['note', path, 'pdf:page:2'])), path), 'Нотатка до PDF')
    await page.getByRole('button', { name: 'Library', exact: false }).click()
    await page.getByRole('button', { name: 'Notes and highlights', exact: true }).click()
    await page.getByText('Нотатка до PDF', { exact: true }).waitFor()
    await page.getByText('Page 2', { exact: true }).first().waitFor()
    await page.getByRole('button', { name: 'Open passage', exact: true }).click()
    await rendered(page, 'Unique PDF passage')
    assert.equal(await page.locator('.pdf-page[data-page="2"] .pdf-highlight').first().evaluate(node => {
      const rect = node.getBoundingClientRect()
      const view = document.querySelector('.pdf-scroll').getBoundingClientRect()
      return rect.top >= view.top && rect.bottom <= view.bottom
    }), true, 'Open passage must bring the highlighted text into view')
    await page.getByRole('button', { name: 'Notes & Highlights', exact: false }).click()
    await page.getByRole('button', { name: 'All Books', exact: true }).click()
    await page.getByRole('button', { name: 'Open: broken', exact: true }).click()
    await page.getByRole('alert').filter({ hasText: 'Could not open this PDF' }).waitFor()
    await page.getByRole('button', { name: 'Library', exact: false }).click()
    const backup = join(temp, 'backup.json')
    await app.evaluate(({ dialog }, file) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: file }) }, backup)
    await page.evaluate(() => window.library.createBackup())
    await app.close()
    page = await launch(join(temp, 'restored'))
    await app.evaluate(({ dialog }, file) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] })
      dialog.showMessageBox = async () => ({ response: 1 })
    }, backup)
    assert.equal(await page.evaluate(() => window.library.restoreBackup()), true)
    assert.deepEqual(await page.evaluate(() => window.library.list()), [path, broken])
    assert.equal(await page.evaluate(path => localStorage.getItem(JSON.stringify(['note', path, 'pdf:page:2'])), path), 'Нотатка до PDF')
    assert.equal(await page.evaluate(path => JSON.parse(localStorage.getItem(`position:${path}`)).page, path), 2)
    assert.equal(await page.evaluate(key => localStorage.getItem(key), highlight.key), highlight.text)
    assert.equal(await readFile(path, 'utf8'), original)
    assert.deepEqual(errors, [])
    console.log('PDF: import, metadata, canvas/text, outline, search, zoom, restart/scroll, page notes, journal, backup/restore, corrupt file passed.')
  } finally {
    await app?.close()
    await rm(temp, { recursive: true, force: true })
  }
}
main().catch(error => { console.error(error); process.exitCode = 1 })
