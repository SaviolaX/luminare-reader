const { _electron: electron } = require('playwright-core')
const { mkdtemp, readFile, rm } = require('node:fs/promises')
const { tmpdir } = require('node:os')
const { join, resolve } = require('node:path')
const { createHash } = require('node:crypto')
const assert = require('node:assert/strict')

// Optional local regression: private books stay in the ignored test-books directory.
async function main() {
  const path = resolve(process.argv[2] || 'test-books/Pyschology-of-Intelligence-Analysis.pdf')
  const bytes = await readFile(path)
  const hash = data => createHash('sha256').update(data).digest('hex')
  const originalHash = hash(bytes)
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs')
  const task = getDocument({ data: new Uint8Array(bytes) })
  const expected = []
  let count, samplePage, sample, query, linkedContents = 0
  try {
    const pdf = await task.promise
    count = pdf.numPages
    async function visit(items) {
      for (const item of items || []) {
        const dest = typeof item.dest === 'string' ? await pdf.getDestination(item.dest) : item.dest
        if (dest) expected.push({
          title: item.title,
          page: (typeof dest[0] === 'number' ? dest[0] : await pdf.getPageIndex(dest[0])) + 1
        })
        await visit(item.items)
      }
    }
    await visit(await pdf.getOutline())
    for (let number = 1; number <= Math.min(5, count); number++) {
      const page = await pdf.getPage(number)
      linkedContents += (await page.getAnnotations()).filter(item => item.subtype === 'Link' && item.dest).length
    }
    samplePage = Math.min(18, count)
    const content = await (await pdf.getPage(samplePage)).getTextContent()
    sample = content.items.find(item => item.str?.trim().length > 12)?.str
    assert.ok(sample, 'The selected sample page must have a text layer')
    query = sample.match(/\p{L}{5,}/u)?.[0]
    assert.ok(query, 'Expected a searchable word')
  } finally { await task.destroy() }

  const temp = await mkdtemp(join(process.env.OPENCODE_TEST_TEMP || tmpdir(), 'reader-pdf-file-'))
  let app
  const errors = []
  async function launch() {
    app = await electron.launch({ args: ['.'], env: { ...process.env, READER_TEST_USER_DATA: temp } })
    const page = await app.firstWindow()
    page.on('pageerror', error => errors.push(error.message))
    await page.locator('.library-shell').waitFor()
    return page
  }
  async function ready(page) {
    await page.locator('.pdf-page canvas').first().waitFor()
    await page.getByText('Opening your book…').waitFor({ state: 'hidden' })
    await page.waitForFunction(() => document.querySelector(`.pdf-page[data-page="${document.querySelector('[aria-label="Page number"]').value}"]`)?.dataset.rendered === 'true')
    assert.equal(await page.getByRole('alert').count(), 0)
  }
  async function open(page) {
    await page.locator('.book-open').first().click()
    await ready(page)
  }
  try {
    let page = await launch()
    await app.evaluate(({ dialog }, path) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] })
    }, path)
    await page.getByRole('button', { name: 'Import Books' }).first().click()
    await open(page)
    assert.equal(await page.getByRole('spinbutton', { name: 'Page number' }).getAttribute('max'), String(count))
    assert.ok(await page.locator('.pdf-page canvas').first().evaluate(canvas => {
      const data = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data
      return data.some((value, index) => index % 4 !== 3 && value < 100)
    }), 'Cover must be rendered')
    await page.locator('.pdf-scroll').hover()
    await page.mouse.wheel(0, 1500)
    await page.waitForFunction(() => Number(document.querySelector('[aria-label="Page number"]').value) > 1)
    await ready(page)
    assert.ok(await page.locator('.pdf-page canvas').count() < 10, 'Only nearby pages should have canvases')
    await page.getByRole('button', { name: 'Contents', exact: true }).click()
    if (expected.length) {
      assert.equal(await page.locator('.sidebar .toc button:not([disabled])').count(), expected.length)
      for (const item of expected) {
        await page.locator('.sidebar').getByRole('button', { name: item.title, exact: true }).first().click()
        await ready(page)
        assert.equal(await page.getByRole('spinbutton', { name: 'Page number' }).inputValue(), String(item.page))
      }
    } else {
      await page.getByText('No table of contents.', { exact: true }).waitFor()
    }
    await page.getByRole('button', { name: 'Close contents' }).click()
    await page.getByRole('spinbutton', { name: 'Page number' }).fill(String(samplePage))
    await ready(page)
    await page.locator('.textLayer').getByText(sample, { exact: true }).first().waitFor()
    await page.keyboard.press('Control+f')
    await page.getByRole('searchbox', { name: 'Find text' }).fill(query.toLocaleUpperCase())
    await page.getByRole('button', { name: 'Find', exact: true }).click()
    await page.getByText('Searching…', { exact: true }).waitFor({ state: 'hidden', timeout: 120000 })
    const result = page.locator('.pdf-search-results button').filter({ hasText: new RegExp(`^Page ${samplePage}:`) })
    await result.click()
    await page.getByRole('button', { name: 'Close search' }).click()
    await page.getByRole('combobox', { name: 'PDF zoom' }).selectOption('1.5')
    await ready(page)
    await page.locator('.pdf-scroll').evaluate((node, number) => { node.scrollTop = node.querySelector(`[data-page="${number}"]`).offsetTop + 300 }, samplePage)
    await page.waitForFunction(path => JSON.parse(localStorage.getItem(`position:${path}`)).top > 0, path)
    const saved = await page.evaluate(path => JSON.parse(localStorage.getItem(`position:${path}`)), path)
    await page.getByRole('button', { name: 'Contents', exact: true }).click()
    await ready(page)
    await page.getByRole('button', { name: 'Close contents' }).click()
    await ready(page)
    const afterResize = await page.evaluate(path => JSON.parse(localStorage.getItem(`position:${path}`)), path)
    assert.equal(afterResize.page, saved.page)
    assert.ok(Math.abs(afterResize.top - saved.top) < 0.01, 'Sidebar resizing must preserve the reading position')
    await app.evaluate(({ Menu }) => {
      const popup = Menu.prototype.popup
      Menu.prototype.popup = function(options) {
        Menu.prototype.popup = popup
        this.items.find(item => item.label === 'Highlight').click()
        options.callback()
      }
    })
    await page.locator(`.pdf-page[data-page="${samplePage}"] .textLayer`).evaluate(layer => {
      const spans = [...layer.querySelectorAll('span')].filter(node => node.firstChild?.nodeType === Node.TEXT_NODE && node.textContent.trim().length > 10)
      const range = document.createRange()
      range.setStart(spans[0].firstChild, 0)
      range.setEnd(spans[1].firstChild, spans[1].firstChild.length)
      getSelection().removeAllRanges()
      getSelection().addRange(range)
      layer.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
    })
    await page.locator(`.pdf-page[data-page="${samplePage}"] .pdf-highlight`).first().waitFor()
    const quote = await page.evaluate(path => {
      const key = Object.keys(localStorage).find(key => key.startsWith(JSON.stringify(['highlight', path]).slice(0, -1)))
      return { key, text: localStorage.getItem(key) }
    }, path)
    assert.ok(quote.text.includes(sample), 'Real PDF highlight must preserve the selected text')
    const marks = await page.locator(`.pdf-page[data-page="${samplePage}"] .pdf-highlight`).count()
    assert.ok(marks >= 2, 'A multi-line selection must have multiple rectangles')
    // Force canvas recycling and confirm highlights return with the page.
    await page.getByRole('spinbutton', { name: 'Page number' }).fill('1')
    await ready(page)
    await page.getByRole('spinbutton', { name: 'Page number' }).fill(String(samplePage))
    await ready(page)
    assert.equal(await page.locator(`.pdf-page[data-page="${samplePage}"] .pdf-highlight`).count(), marks)
    await page.locator('.pdf-scroll').evaluate((node, { number, top }) => {
      const slot = node.querySelector(`[data-page="${number}"]`)
      node.scrollTop = slot.offsetTop + 20 + top * slot.clientHeight
    }, { number: samplePage, top: saved.top })
    await page.getByRole('combobox', { name: 'PDF theme' }).selectOption('dark')
    assert.match(await page.locator('.pdf-page canvas').first().evaluate(node => getComputedStyle(node).filter), /invert\(1\)/)
    const notePending = app.waitForEvent('window')
    await page.getByRole('button', { name: 'Page note', exact: true }).click()
    const note = await notePending
    await note.locator('#chapter-note').fill('Перевірка реального PDF')
    await note.close()
    await app.close()
    page = await launch()
    await open(page)
    await page.locator('.textLayer').getByText(sample, { exact: true }).first().waitFor()
    assert.equal(await page.getByRole('spinbutton', { name: 'Page number' }).inputValue(), String(samplePage))
    assert.equal(await page.getByRole('combobox', { name: 'PDF zoom' }).inputValue(), '1.5')
    assert.equal(await page.getByRole('combobox', { name: 'PDF theme' }).inputValue(), 'dark')
    assert.equal(await page.locator(`.pdf-page[data-page="${samplePage}"] .pdf-highlight`).count(), marks)
    assert.equal(await page.evaluate(key => localStorage.getItem(key), quote.key), quote.text)
    const restored = await page.evaluate(path => JSON.parse(localStorage.getItem(`position:${path}`)), path)
    assert.ok(Math.abs(saved.top - restored.top) < 0.01)
    assert.equal(await page.evaluate(({ path, samplePage }) =>
      localStorage.getItem(JSON.stringify(['note', path, `pdf:page:${samplePage}`])), { path, samplePage }), 'Перевірка реального PDF')
    assert.deepEqual(errors, [])
    assert.equal(hash(await readFile(path)), originalHash)
    console.log(`Real PDF: ${count} pages; ${expected.length} outline destinations; ${linkedContents} internal links in first 5 pages.`)
    console.log('Passed: import, cover, text layer, all outline destinations, search, continuous wheel scrolling, lazy rendering, zoom, sidebar resize, night mode/restart, page note, multi-line highlights/recycling/restart, original checksum.')
    if (!expected.length && linkedContents) console.log('Limitation: page links exist, but this reader does not yet expose clickable PDF annotations.')
  } finally {
    await app?.close().catch(() => {})
    await rm(temp, { recursive: true, force: true })
  }
}
main().catch(error => { console.error(error); process.exitCode = 1 })
