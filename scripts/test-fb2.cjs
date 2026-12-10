const { _electron: electron } = require('playwright-core')
const { mkdtemp, writeFile, readFile, rm } = require('node:fs/promises')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const assert = require('node:assert/strict')
const JSZip = require('jszip')

async function main() {
  const temp = await mkdtemp(join(process.env.OPENCODE_TEST_TEMP || tmpdir(), 'reader-fb2-'))
  const path = join(temp, 'книга.FB2')
  const zipped = join(temp, 'архів.FB2.ZIP')
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/a9sAAAAASUVORK5CYII='
  const source = `<?xml version="1.0" encoding="utf-8"?>
    <FictionBook xmlns="http://www.gribuser.ru/xml/fictionbook/2.0" xmlns:l="http://www.w3.org/1999/xlink">
    <description><title-info><genre>prose</genre>
    <author><first-name>Тестовий</first-name><last-name>Автор</last-name></author>
    <author><nickname>Співавтор</nickname></author>
    <book-title>Українська FB2</book-title><lang>uk</lang><coverpage><image l:href="#cover"/></coverpage>
    </title-info></description>
    <body><title><p>Книга</p></title><section id="first"><title><p>Перший розділ</p></title>
    <p><strong>Жирний</strong> і <emphasis>курсив</emphasis>, <strikethrough>закреслено</strikethrough>.</p>
    <image l:href="#cover" alt="Ілюстрація"/><image l:href="#broken" alt="Пошкоджена"/>
    <image l:href="file:///C:/Windows/win.ini" alt="Зовнішня"/>
    <p>Посилання <a l:href="#note-1" type="note">[1]</a>.</p>
    <p><a l:href="javascript:alert(1)">Небезпечне посилання</a></p>
    <script>alert(1)</script><p xmlns="http://www.w3.org/1999/xhtml" onclick="alert(1)">HTML injection</p>
    <poem><title><p>Вірш</p></title><stanza><v>Перший рядок</v><v>Другий рядок</v></stanza><text-author>Поет</text-author></poem>
    <table><tr><th>Назва</th><th>Число</th></tr><tr><td>Текст</td><td align="right">42</td></tr></table>
    ${Array.from({ length: 35 }, (_, i) => `<p>Абзац ${i}: текст для прокручування.</p>`).join('')}
    <section id="nested"><title><p>Вкладений розділ</p></title><p>Унікальнийпошук у вкладеному розділі.</p>
    ${Array.from({ length: 30 }, () => '<p>Продовження тексту.</p>').join('')}
    </section></section><section><p>Розділ без назви.</p></section></body>
    <body name="notes"><title><p>Примітки</p></title><section id="note-1"><title><p>Примітка 1</p></title>
    <p>Текст виноски українською. <a l:href="#first">Назад</a></p></section></body>
    <binary id="cover" content-type="image/png">${png}</binary>
    <binary id="broken" content-type="image/png">broken!</binary></FictionBook>`
  await writeFile(path, source)
  const zip = new JSZip()
  zip.file('folder/book.fb2', source.replace('Українська FB2', 'Архівна FB2'))
  const zipBytes = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' })
  await writeFile(zipped, zipBytes)
  const simple = (title, body = '<p>Текст без розділів.</p>') =>
    `<FictionBook><description><title-info><book-title>${title}</book-title></title-info></description><body>${body}</body></FictionBook>`
  const cpPath = join(temp, 'windows-1251.fb2')
  const cpSource = '<?xml version="1.0" encoding="windows-1251"?>' + simple('Кириллица', '<p>Привет мир</p>')
  await writeFile(cpPath, Buffer.from(Array.from(cpSource, char => {
    const code = char.charCodeAt(0)
    return code >= 0x410 && code <= 0x44f ? code - 0x410 + 0xc0 : code
  })))
  const utf16Path = join(temp, 'utf16.fb2')
  await writeFile(utf16Path, Buffer.from('\uFEFF<?xml version="1.0" encoding="utf-16"?>' + simple('UTF16 книга'), 'utf16le'))
  const fallback = join(temp, 'без-метаданих.fb2')
  await writeFile(fallback, '<FictionBook><body><p>Текст без метаданих.</p></body></FictionBook>')
  const invalids = {
    'broken.fb2': '<FictionBook><body>',
    'empty.fb2': '<FictionBook><body/></FictionBook>',
    'wrong.fb2': '<html><body>Not FB2</body></html>',
    'entity.fb2': '<!DOCTYPE FictionBook [<!ENTITY x SYSTEM "file:///C:/Windows/win.ini">]><FictionBook><body><p>&x;</p></body></FictionBook>',
    'broken.fb2.zip': 'Not a ZIP'
  }
  for (const [name, value] of Object.entries(invalids)) await writeFile(join(temp, name), value)
  const multiple = new JSZip().file('one.fb2', simple('One')).file('two.fb2', simple('Two'))
  await writeFile(join(temp, 'multiple.fb2.zip'), await multiple.generateAsync({ type: 'nodebuffer' }))
  const noBook = new JSZip().file('readme.txt', 'No book')
  await writeFile(join(temp, 'no-book.fb2.zip'), await noBook.generateAsync({ type: 'nodebuffer' }))
  const oversized = new JSZip().file('large.fb2', 'x'.repeat(64 * 1024 * 1024 + 1))
  await writeFile(join(temp, 'oversized.fb2.zip'), await oversized.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }))
  const paths = [path, zipped, cpPath, utf16Path, fallback, ...Object.keys(invalids).map(name => join(temp, name)),
    join(temp, 'multiple.fb2.zip'), join(temp, 'no-book.fb2.zip'), join(temp, 'oversized.fb2.zip')]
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
  const back = page => page.getByRole('button', { name: 'Library', exact: false }).click()
  try {
    let page = await launch(join(temp, 'profile'))
    await app.evaluate(({ dialog }, paths) => {
      dialog.showOpenDialog = async options => {
        if (!options.filters.some(filter => filter.extensions.includes('fb2') && filter.extensions.includes('zip'))) throw new Error('Missing FB2 filter')
        return { canceled: false, filePaths: paths }
      }
    }, paths)
    await page.getByRole('button', { name: 'Import Books' }).first().click()
    const card = page.locator('.book-card').filter({ has: page.getByRole('button', { name: 'Open: Українська FB2', exact: true }) })
    await card.locator('img[src^="data:image/"]').waitFor()
    assert.equal(await card.locator('.book-format').innerText(), 'Тестовий Автор, Співавтор')
    await open(page, 'Українська FB2')
    const frame = page.frameLocator('.pages iframe').first()
    await frame.getByText('Жирний', { exact: true }).waitFor()
    assert.equal(await frame.locator('strong').innerText(), 'Жирний')
    assert.equal(await frame.locator('em').innerText(), 'курсив')
    assert.equal(await frame.locator('script, [onclick], iframe').count(), 0)
    assert.equal(await frame.getByText('HTML injection', { exact: true }).count(), 0)
    assert.equal(await frame.locator('a[href^="javascript"]').count(), 0)
    await page.waitForFunction(() => document.querySelector('.pages iframe').contentDocument.querySelector('img')?.naturalWidth > 0)
    assert.equal(await frame.locator('.missing-image').count(), 2)
    assert.equal(await frame.locator('.fb2-v').count(), 2)
    assert.equal(await frame.locator('td').last().evaluate(cell => getComputedStyle(cell).textAlign), 'right')
    assert.equal(await page.locator('.toc .toc .toc button').count(), 1)
    const pending = app.waitForEvent('window')
    await frame.getByRole('link', { name: '[1]', exact: true }).click()
    const link = await pending
    await link.frameLocator('iframe').first().getByText('Текст виноски українською.', { exact: false }).waitFor()
    assert.equal(await link.getByRole('alert').count(), 0)
    await link.close()
    await page.locator('.toc button').filter({ hasText: 'Вкладений розділ' }).click()
    await page.waitForFunction(() => document.querySelector('.toc button.active')?.textContent.includes('Вкладений розділ'))
    const notePending = app.waitForEvent('window')
    await page.locator('.reader-actions > button').last().click()
    const note = await notePending
    await note.locator('#chapter-note').fill('Нотатка до FB2')
    await note.waitForFunction(() => Object.entries(localStorage).some(([key, value]) => key.startsWith('["note"') && value === 'Нотатка до FB2'))
    await note.close()
    await page.getByRole('button', { name: 'Search', exact: true }).click()
    await page.getByRole('searchbox', { name: 'Find text' }).fill('Унікальнийпошук')
    await page.getByRole('searchbox', { name: 'Find text' }).press('Enter')
    await page.getByText('1 matches', { exact: true }).waitFor()
    await page.locator('.search-results button').click()
    await page.getByRole('button', { name: 'Close search' }).click()
    await app.evaluate(({ Menu }) => {
      const original = Menu.prototype.popup
      Menu.prototype.popup = function(options) {
        Menu.prototype.popup = original
        this.items.find(item => item.label === 'Highlight').click()
        options.callback()
      }
    })
    await frame.getByText('Унікальнийпошук у вкладеному розділі.', { exact: true }).evaluate(node => {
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
    await open(page, 'Українська FB2')
    await page.locator('.reader.theme-dark').waitFor()
    await page.waitForFunction(() => document.querySelector('.toc button.active')?.textContent.includes('Вкладений розділ'))
    await back(page)
    for (const [title, passage] of [['Архівна FB2', 'Жирний'], ['Кириллица', 'Привет мир'],
      ['UTF16 книга', 'Текст без розділів.'], ['без-метаданих', 'Текст без метаданих.']]) {
      await open(page, title)
      await page.frameLocator('.pages iframe').first().getByText(passage, { exact: true }).waitFor()
      await back(page)
    }
    for (const title of ['broken', 'empty', 'wrong', 'entity', 'multiple', 'no-book', 'oversized']) {
      // Two broken files share a fallback title.
      await page.getByRole('button', { name: `Open: ${title}`, exact: true }).first().click()
      await page.getByText('Opening your book…').waitFor({ state: 'hidden' })
      await page.getByRole('alert').filter({ hasText: 'Could not open this book' }).waitFor()
      await back(page)
    }
    await page.getByRole('button', { name: 'Open: broken', exact: true }).last().click()
    await page.getByRole('alert').filter({ hasText: 'Could not open this book' }).waitFor()
    await back(page)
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
    assert.deepEqual(await page.evaluate(() => window.library.list()), paths)
    assert.deepEqual(await page.evaluate(() => Object.fromEntries(Object.entries(localStorage).filter(([key]) => key.startsWith('["')))), saved.records)
    assert.equal(await readFile(path, 'utf8'), source)
    assert.deepEqual(await readFile(zipped), zipBytes)
    assert.deepEqual(errors, [])
    console.log('FB2: import, ZIP, metadata, cover, chapters, notes, images, search, highlights, encodings, restart, backup and invalid files passed.')
  } finally {
    if (app) await app.close().catch(() => {})
    await rm(temp, { recursive: true, force: true })
  }
}
main().catch(error => { console.error(error); process.exitCode = 1 })
