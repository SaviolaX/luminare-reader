const { _electron: electron } = require('playwright-core')
const { mkdtemp, mkdir, writeFile, readFile, rm } = require('node:fs/promises')
const { createServer } = require('node:http')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const assert = require('node:assert/strict')

async function main() {
  const temp = await mkdtemp(join(process.env.OPENCODE_TEST_TEMP || tmpdir(), 'reader-markdown-'))
  const path = join(temp, 'книга.MD')
  const plain = join(temp, 'без-заголовків.markdown')
  const empty = join(temp, 'empty.md')
  const invalid = join(temp, 'invalid.md')
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/a9sAAAAASUVORK5CYII=', 'base64')
  let imageRequests = 0
  const server = createServer((request, response) => {
    imageRequests++
    if (request.url === '/image.png') response.writeHead(200, { 'Content-Type': 'image/png' }).end(png)
    else response.writeHead(404).end()
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const imageUrl = `http://127.0.0.1:${server.address().port}/image.png`
  await mkdir(join(temp, 'images'))
  await writeFile(join(temp, 'images', 'картинка з пробілом.png'), png)
  await writeFile(join(temp, 'images', 'drawing.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="50"><script>alert(1)</script><rect width="100" height="50" fill="red" onload="alert(1)"/></svg>')
  const source = '---\ntitle: Українська книга\nauthor: Тестовий автор\n---\n\n' +
    '# Українська книга\n\n**Жирний** та *курсив*.\n\n[Розділ](#другий-розділ)\n\n' +
    `![Локальна](images/картинка%20з%20пробілом.png)\n\n![Віддалена](${imageUrl})\n\n` +
    `![Вбудована](data:image/png;base64,${png.toString('base64')})\n\n` +
    '![Векторна](images/drawing.svg)\n\n![Відсутня](missing.png)\n\n' +
    '![Заборонена](../outside.png)\n\n' +
    '<script>window.markdownScript = true</script><iframe src="https://example.com"></iframe>\n\n' +
    '<img src="images/картинка%20з%20пробілом.png" alt="HTML image" onerror="alert(1)" />\n\n' +
    '| Назва | Кількість |\n| :--- | ---: |\n| Рядок | 42 |\n\n' +
    '- [x] Зроблено\n- [ ] Заплановано\n\n~~Закреслено~~\n\n' +
    'Виноска[^one]. https://example.com\n\n[^one]: Текст виноски.\n\n' +
    '<details><summary>Подробиці</summary><p>Прихований текст</p></details>\n\n' +
    '<a href="#custom">До HTML-якоря</a><p id="custom">HTML-якір</p>\n\n' +
    Array.from({ length: 35 }, (_, i) => `Абзац ${i}: текст для прокручування.\n\n`).join('') +
    '## Другий розділ\n\nУнікальнийпошук та нотатки.\n\n### Підрозділ\n\n- Один\n- Два\n\n' +
    '```js\nconst value = "<tag>";\n```\n\n## Другий розділ\n\nКінець.\n\n' +
    Array.from({ length: 25 }, () => 'Завершальний абзац.\n\n').join('')
  await writeFile(path, source)
  await writeFile(plain, 'Документ без заголовків.\n\n> Цитата\n')
  await writeFile(empty, ' \n')
  await writeFile(invalid, Buffer.from([0xff, 0xfe, 0x00]))
  let app
  const errors = []
  async function launch(profile) {
    app = await electron.launch({ args: ['.'], env: { ...process.env, READER_TEST_USER_DATA: profile } })
    const page = await app.firstWindow()
    page.on('pageerror', error => errors.push(error.message))
    await page.locator('.library-shell').waitFor()
    return page
  }
  async function open(page, title) {
    await page.getByRole('button', { name: `Open: ${title}`, exact: true }).click()
    await page.getByText('Opening your book…').waitFor({ state: 'hidden' })
  }
  try {
    let page = await launch(join(temp, 'profile'))
    await app.evaluate(({ dialog }, paths) => {
      dialog.showOpenDialog = async options => {
        if (!options.filters.some(filter => filter.extensions.includes('markdown') && filter.extensions.includes('md'))) {
          throw new Error('Missing Markdown import filter')
        }
        return { canceled: false, filePaths: paths }
      }
    }, [path, plain, empty, invalid])
    await page.getByRole('button', { name: 'Import Books' }).first().click()
    await page.getByRole('button', { name: 'Open: Українська книга', exact: true }).waitFor()
    assert.equal(await page.locator('.book-format').first().innerText(), 'Тестовий автор')
    assert.equal(imageRequests, 0, 'Library metadata must not download images')
    await assert.rejects(() => page.evaluate(path => window.library.markdownImage(path, '../outside.png'), path))
    await assert.rejects(() => page.evaluate(path => window.library.markdownImage(path, 'file:///C:/Windows/win.ini'), path))
    await assert.rejects(() => page.evaluate(path => window.library.markdownImage(path, path), path))
    await assert.rejects(() => page.evaluate(() => window.library.markdownImage('unknown.md', 'image.png')))
    await assert.rejects(() => page.evaluate(() => window.library.openExternalLink('javascript:alert(1)')))
    await assert.rejects(() => page.evaluate(() => window.library.openExternalLink('file:///C:/Windows/win.ini')))
    await open(page, 'Українська книга')
    const frame = page.frameLocator('.pages iframe').first()
    await frame.locator('h1').waitFor()
    assert.equal(await frame.locator('strong').innerText(), 'Жирний')
    assert.equal(await frame.locator('script, iframe, [onerror], [onload]').count(), 0)
    assert.equal(await frame.locator('img').count(), 7)
    await page.waitForFunction(() => Array.from(document.querySelector('.pages iframe').contentDocument.images)
      .every(image => image.complete && image.naturalWidth > 0))
    assert.equal(await frame.locator('img[alt="Локальна"]').evaluate(image => image.naturalWidth), 1)
    assert.equal(await frame.locator('img[alt="Віддалена"]').evaluate(image => image.naturalWidth), 1)
    assert.equal(await frame.locator('img[alt="Вбудована"]').evaluate(image => image.naturalWidth), 1)
    assert.match(await frame.locator('img[alt="Відсутня"]').getAttribute('title'), /unavailable/)
    assert.equal(await frame.locator('img[alt="Векторна"]').evaluate(image => image.naturalWidth), 100)
    assert.equal(await frame.locator('table td').last().innerText(), '42')
    assert.equal(await frame.locator('table td').last().evaluate(cell => getComputedStyle(cell).textAlign), 'right')
    assert.equal(await frame.locator('input[type=checkbox]:checked:disabled').count(), 1)
    assert.equal(await frame.locator('input[type=checkbox]:not(:checked):disabled').count(), 1)
    assert.equal(await frame.locator('del').innerText(), 'Закреслено')
    await frame.getByText('Подробиці', { exact: true }).click()
    await frame.getByText('Прихований текст', { exact: true }).waitFor()
    assert.ok(await frame.locator('pre .hljs-keyword').count())
    assert.equal(await frame.getByRole('link', { name: 'До HTML-якоря' }).getAttribute('href'), '#user-content-custom')
    await app.evaluate(({ shell }) => {
      global.openedMarkdownLink = ''
      shell.openExternal = async url => { global.openedMarkdownLink = url }
    })
    await frame.getByRole('link', { name: 'https://example.com', exact: true }).click()
    assert.equal(await app.evaluate(() => global.openedMarkdownLink), 'https://example.com/')
    const footnotePending = app.waitForEvent('window')
    await frame.locator('a[data-footnote-ref]').click()
    const footnote = await footnotePending
    await footnote.frameLocator('iframe').first().getByText('Текст виноски.', { exact: false }).waitFor()
    assert.equal(await footnote.getByRole('alert').count(), 0)
    await footnote.close()
    assert.equal(await frame.locator('pre code').innerText(), 'const value = "<tag>";\n')
    assert.equal(await page.locator('.toc .toc .toc button').count(), 1)
    assert.equal(await frame.locator('h2').filter({ hasText: 'Другий розділ' }).last().getAttribute('id'), 'другий-розділ-1')

    // Internal links open the same adapted document in an isolated link window.
    const linkPending = app.waitForEvent('window')
    await frame.getByRole('link', { name: 'Розділ', exact: true }).click()
    const link = await linkPending
    await link.frameLocator('iframe').first().getByText('Унікальнийпошук та нотатки.').waitFor()
    await link.close()

    await page.locator('.toc button').filter({ hasText: 'Другий розділ' }).first().click()
    await page.waitForFunction(() => document.querySelector('.toc button.active')?.textContent.includes('Другий розділ'))
    const notePending = app.waitForEvent('window')
    await page.locator('.reader-actions > button').last().click()
    const note = await notePending
    await note.locator('#chapter-note').fill('Збережена **нотатка**')
    await note.waitForFunction(() => Object.entries(localStorage).some(([key, value]) =>
      key.startsWith('["note"') && value === 'Збережена **нотатка**'))
    await note.close()

    await page.getByRole('button', { name: 'Search', exact: true }).click()
    await page.getByRole('searchbox', { name: 'Find text' }).fill('Унікальнийпошук')
    await page.getByRole('searchbox', { name: 'Find text' }).press('Enter')
    await page.getByText('1 matches', { exact: true }).waitFor()
    await page.locator('.search-results button').click()
    await page.getByRole('button', { name: 'Close search' }).click()
    // Select text and exercise the actual reading menu and CFI annotation.
    await app.evaluate(({ Menu }) => {
      Menu.prototype.popup = function(options) {
        this.items.find(item => item.label === 'Highlight').click()
        options.callback()
      }
    })
    await frame.getByText('Унікальнийпошук та нотатки.', { exact: true }).evaluate(node => {
      const range = document.createRange()
      range.selectNodeContents(node)
      getSelection().removeAllRanges()
      getSelection().addRange(range)
      node.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
    })
    await page.waitForFunction(() => Object.keys(localStorage).some(key => key.startsWith('["highlight"')))
    await page.locator('.reading-settings-panel summary').click()
    await page.locator('.reading-settings-panel select').first().selectOption('dark')
    await page.getByRole('button', { name: 'Close settings' }).click()
    await page.waitForFunction(path => localStorage.getItem(`position:${path}`)?.startsWith('epubcfi('), path)
    const saved = await page.evaluate(path => ({
      position: localStorage.getItem(`position:${path}`),
      records: Object.fromEntries(Object.entries(localStorage).filter(([key]) => key.startsWith('["')))
    }), path)
    await app.close()
    page = await launch(join(temp, 'profile'))
    assert.equal(await page.evaluate(path => localStorage.getItem(`position:${path}`), path), saved.position)
    assert.deepEqual(await page.evaluate(() => Object.fromEntries(Object.entries(localStorage).filter(([key]) => key.startsWith('["')))), saved.records)
    await open(page, 'Українська книга')
    await page.locator('.reader.theme-dark').waitFor()
    await page.waitForFunction(() => document.querySelector('.toc button.active')?.textContent.includes('Другий розділ'))
    await page.frameLocator('.pages iframe').first().getByText('Унікальнийпошук та нотатки.').waitFor()
    assert.equal(await page.frameLocator('.pages iframe').first().locator('.hljs-keyword').first()
      .evaluate(element => getComputedStyle(element).color), 'rgb(227, 160, 237)')
    await page.getByRole('button', { name: 'Library', exact: false }).click()
    await open(page, 'без-заголовків')
    assert.equal(await page.locator('.toc button').count(), 1)
    await page.frameLocator('.pages iframe').first().getByText('Документ без заголовків.').waitFor()
    await page.getByRole('button', { name: 'Library', exact: false }).click()
    for (const title of ['empty', 'invalid']) {
      await open(page, title)
      await page.getByRole('alert').filter({ hasText: 'Could not open this book' }).waitFor()
      await page.getByRole('button', { name: 'Library', exact: false }).click()
    }

    const backup = join(temp, 'backup.json')
    await app.evaluate(({ dialog }, file) => {
      dialog.showSaveDialog = async () => ({ canceled: false, filePath: file })
    }, backup)
    await page.evaluate(() => window.library.createBackup())
    await app.close()
    page = await launch(join(temp, 'restored'))
    await app.evaluate(({ dialog }, file) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] })
      dialog.showMessageBox = async () => ({ response: 1 })
    }, backup)
    assert.equal(await page.evaluate(() => window.library.restoreBackup()), true)
    assert.deepEqual(await page.evaluate(() => window.library.list()), [path, plain, empty, invalid])
    assert.deepEqual(await page.evaluate(() => Object.fromEntries(Object.entries(localStorage).filter(([key]) => key.startsWith('["')))), saved.records)
    assert.equal(await readFile(path, 'utf8'), source)
    assert.deepEqual(errors, [])
    console.log('Markdown: import, rendering, TOC, links, search, notes, highlights, restart, settings, invalid files and backup passed.')
  } finally {
    if (app) await app.close().catch(() => {})
    await new Promise(resolve => server.close(resolve))
    await rm(temp, { recursive: true, force: true })
  }
}
main().catch(error => { console.error(error); process.exitCode = 1 })
