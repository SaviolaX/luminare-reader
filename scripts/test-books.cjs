const { _electron: electron } = require('playwright-core')
const { mkdtemp, readdir, rm, writeFile, readFile } = require('node:fs/promises')
const { createHash } = require('node:crypto')
const { tmpdir } = require('node:os')
const { join, resolve } = require('node:path')

async function main() {
  const folder = resolve('test-books')
  const books = (await readdir(folder)).filter((name) => name.toLowerCase().endsWith('.epub'))
  if (!books.length) throw new Error('У test-books немає EPUB-файлів.')
  const temp = await mkdtemp(join(process.env.OPENCODE_TEST_TEMP || tmpdir(), 'reader-test-'))
  let app
  try {
    app = await electron.launch({
      args: ['.'],
      env: { ...process.env, READER_TEST_USER_DATA: temp }
    })
    const window = await app.firstWindow()
    if (await window.locator('.sidebar').count()) throw new Error('Читалка не повинна бути відкрита до вибору книги')
    const journalNav = window.getByRole('button', { name: 'Notes and highlights', exact: true })
    const booksNav = window.getByRole('button', { name: 'All Books', exact: true })
    await journalNav.click()
    await window.getByRole('heading', { name: 'Your reading journal starts here' }).waitFor()
    if (!await window.getByRole('button', { name: 'Export Markdown', exact: true }).isDisabled()) throw new Error('Дозволено порожній експорт')
    await booksNav.click()
    async function openNote() {
      const pending = app.waitForEvent('window')
      await window.locator('.reader-actions > button').last().click()
      const note = await pending
      await note.locator('#chapter-note').waitFor()
      return note
    }
    const pageErrors = []
    window.on('pageerror', (error) => { pageErrors.push(error.message); console.error('Помилка сторінки:', error.stack) })
    await app.evaluate(({ dialog }, paths) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: paths })
    }, books.map((book) => join(folder, book)))
    await window.getByRole('button', { name: 'Import Books' }).first().click()
    const coverFile = join(temp, 'cover.png')
    await writeFile(coverFile, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/a9sAAAAASUVORK5CYII=', 'base64'))
    await app.evaluate(({ dialog }, path) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] })
    }, coverFile)
    async function bookAction(label) {
      await app.evaluate(({ Menu }, label) => {
        const original = Menu.prototype.popup
        Menu.prototype.popup = function(options) {
          Menu.prototype.popup = original
          this.items.find(item => item.label.includes(label)).click()
          options.callback()
        }
      }, label)
      await window.locator('.book-open').first().click({ button: 'right' })
    }
    await bookAction('cover')
    await window.locator('.book-card').first().locator('img[src^="data:image/png;base64,"]').waitFor()
    await window.reload()
    await window.locator('.book-card').first().locator('img[src^="data:image/png;base64,"]').waitFor()
    await window.waitForFunction(() => document.querySelector('.collection-title [role=status]') &&
      !document.querySelector('.collection-title [role=status]').textContent.includes('Loading'))
    const librarySearch = window.getByRole('searchbox', { name: 'Search your library' })
    const targetCard = window.locator('.book-card').last()
    const searchTitle = (await targetCard.locator('strong').innerText()).trim()
    const searchAuthor = (await targetCard.locator('.book-format').innerText()).trim()
    if (searchAuthor === 'EPUB') throw new Error('Для перевірки пошуку потрібен автор тестової книги')
    await librarySearch.fill(`  ${searchTitle.toUpperCase()}  `)
    await window.locator('.book-card:visible strong').filter({ hasText: searchTitle }).waitFor()
    if (await window.locator('.book-card:visible').count() !== 1) throw new Error('Пошук за назвою не відфільтрував книги')
    await librarySearch.fill(searchAuthor.toUpperCase())
    if (await window.locator('.book-card:visible').count() !== 1) throw new Error('Пошук за автором не відфільтрував книги')
    await window.locator('.book-card:visible .book-open').click()
    await window.getByText('Opening your book…').waitFor({ state: 'hidden', timeout: 30000 })
    await window.getByRole('button', { name: 'Library', exact: false }).click()
    if (await librarySearch.inputValue() !== searchAuthor.toUpperCase()) throw new Error('Пошук скинувся після читання')
    if (await window.locator('.book-card:visible').count() !== 1) throw new Error('Фільтр не відновився після читання')
    await librarySearch.fill('zzzz_no_book_123456789')
    await window.getByRole('heading', { name: 'No books found' }).waitFor()
    if (await window.locator('.book-card:visible').count()) throw new Error('Показано книги для запиту без збігів')
    await window.getByRole('button', { name: 'Clear library search', exact: true }).click()
    if (await window.locator('.book-card:visible').count() !== books.length) throw new Error('Очищення пошуку не повернуло всі книги')
    const sortBooks = window.getByRole('combobox', { name: 'Sort books', exact: true })
    const initialTitles = await window.locator('.book-card strong').allTextContents()
    await sortBooks.selectOption('title')
    const sortedTitles = await window.locator('.book-card strong').allTextContents()
    const expectedTitles = [...initialTitles].sort(new Intl.Collator('uk', { sensitivity: 'base', numeric: true }).compare)
    if (JSON.stringify(sortedTitles) !== JSON.stringify(expectedTitles)) throw new Error('Неправильне сортування за назвою')
    await sortBooks.selectOption('author')
    const sortedAuthors = await window.locator('.book-card .book-format').allTextContents()
    const expectedAuthors = [...sortedAuthors].sort(new Intl.Collator('uk', { sensitivity: 'base', numeric: true }).compare)
    if (JSON.stringify(sortedAuthors) !== JSON.stringify(expectedAuthors)) throw new Error('Неправильне сортування за автором')
    await sortBooks.selectOption('recent')
    if ((await window.locator('.book-card strong').first().textContent()).trim() !== searchTitle) throw new Error('Остання відкрита книга не перша')
    await window.evaluate(paths => paths.forEach((path, index) => localStorage.setItem(`progress:${path}`, String(index ? 87 : 12))), books.map(book => join(folder, book)))
    await sortBooks.selectOption('progress')
    if ((await window.locator('.book-card strong').first().textContent()).trim() !== searchTitle) throw new Error('Прогрес не відсортовано за спаданням')
    await librarySearch.fill(searchAuthor)
    if (await window.locator('.book-card:visible').count() !== 1) throw new Error('Сортування порушило фільтрацію')
    await window.reload()
    await window.waitForFunction(() => document.querySelectorAll('.book-card').length > 0 &&
      !document.querySelector('.collection-title [role=status]')?.textContent.includes('Loading'))
    if (await sortBooks.inputValue() !== 'progress') throw new Error('Сортування не збереглося після перезавантаження')
    if ((await window.locator('.book-card strong').first().textContent()).trim() !== searchTitle) throw new Error('Порядок не відновився після перезавантаження')
    await window.evaluate(paths => paths.forEach(path => localStorage.removeItem(`progress:${path}`)), books.map(book => join(folder, book)))
    await sortBooks.selectOption('added')
    if (JSON.stringify(await window.locator('.book-card strong').allTextContents()) !== JSON.stringify(initialTitles)) throw new Error('Порядок імпорту не відновився')
    const cardsView = window.getByRole('button', { name: 'Cards', exact: true })
    const listView = window.getByRole('button', { name: 'List', exact: true })
    await listView.click()
    await window.locator('.book-list').waitFor()
    if (await listView.getAttribute('aria-pressed') !== 'true' ||
      JSON.stringify(await window.locator('.book-card strong').allTextContents()) !== JSON.stringify(initialTitles)) throw new Error('Перемикання вигляду змінило порядок книг')
    const row = window.locator('.book-card').first()
    await row.hover()
    await row.locator('.book-menu-trigger').waitFor({ state: 'visible' })
    const layout = await row.evaluate(element => {
      const card = element.getBoundingClientRect()
      const cover = element.querySelector('.book-cover').getBoundingClientRect()
      const title = element.querySelector('strong').getBoundingClientRect()
      return { height: card.height, coverWidth: cover.width, titleLeft: title.left, coverRight: cover.right }
    })
    if (layout.height > 160 || layout.coverWidth > 70 || layout.titleLeft < layout.coverRight) throw new Error('Неправильне розташування елементів списку')
    const statusFilter = window.getByRole('combobox', { name: 'Filter by reading status' })
    const favoritesOnly = window.getByRole('checkbox', { name: 'Favorites only' })
    const statusCard = window.locator('.book-grid .book-card').filter({ has: window.getByRole('button', { name: `Open: ${searchTitle}`, exact: true }) })
    async function statusAction(label) {
      await app.evaluate(({ Menu }, label) => {
        const original = Menu.prototype.popup
        Menu.prototype.popup = function(options) {
          Menu.prototype.popup = original
          const item = this.items.find(item => item.label === label)
          if (!item) throw new Error(`Missing menu action: ${label}`)
          item.click()
          options.callback()
        }
      }, label)
      await statusCard.hover()
      await statusCard.getByRole('button', { name: `Book actions: ${searchTitle}`, exact: true }).click()
    }
    const favoriteBadge = statusCard.getByRole('img', { name: 'Favorite', exact: true })
    if (await statusCard.getAttribute('data-reading-status') !== 'unread' || await favoriteBadge.count()) throw new Error('Неправильний статус старої книги')
    await statusAction('Reading')
    await window.locator('.continue-grid .book-card').waitFor()
    await statusAction('Add to favorites')
    await statusFilter.selectOption('reading')
    await favoritesOnly.check()
    await librarySearch.fill(searchAuthor.toUpperCase())
    await sortBooks.selectOption('title')
    if (await window.locator('.book-grid .book-card:visible').count() !== 1 || !await statusCard.isVisible()) throw new Error('Статус, обране, пошук і сортування несумісні')
    await statusCard.locator('.book-open').click()
    await window.getByText('Opening your book…').waitFor({ state: 'hidden', timeout: 30000 })
    await window.getByRole('button', { name: 'Library', exact: false }).click()
    if (await statusFilter.inputValue() !== 'reading' || !await favoritesOnly.isChecked()) throw new Error('Фільтри скинулися після читання')
    if (await listView.getAttribute('aria-pressed') !== 'true') throw new Error('Вигляд списку скинувся після читання')
    await statusAction('Finished')
    await window.getByRole('heading', { name: 'No books found' }).waitFor()
    await statusFilter.selectOption('finished')
    if (!await statusCard.isVisible() || !await favoriteBadge.isVisible()) throw new Error('Зміна статусу скинула обране')
    await window.reload()
    await statusCard.waitFor()
    if (await statusCard.getAttribute('data-reading-status') !== 'finished' || !await favoriteBadge.isVisible()) throw new Error('Статуси не збереглися після перезавантаження')
    if (await listView.getAttribute('aria-pressed') !== 'true' || !await window.locator('.book-list').count()) throw new Error('Вигляд списку не зберігся')
    await favoritesOnly.check()
    await statusAction('Remove from favorites')
    await window.getByRole('heading', { name: 'No books found' }).waitFor()
    await window.getByRole('button', { name: 'Clear search and filters', exact: true }).click()
    if (await window.locator('.book-card:visible').count() !== books.length) throw new Error('Скидання фільтрів не повернуло книги')
    if (await statusCard.getAttribute('data-reading-status') !== 'finished') throw new Error('Видалення з обраного змінило статус читання')
    await statusAction('Not started')
    await window.reload()
    await statusCard.waitFor()
    if (await statusCard.getAttribute('data-reading-status') !== 'unread' || await favoriteBadge.count()) throw new Error('Скидання статусів не збереглося')
    await sortBooks.selectOption('added')
    await cardsView.click()
    if (await window.locator('.book-list').count()) throw new Error('Не відновився вигляд карток')
    await window.reload()
    await window.locator('.book-card').first().waitFor()
    if (await cardsView.getAttribute('aria-pressed') !== 'true') throw new Error('Вигляд карток не зберігся')
    const togglePosition = await window.locator('.library-view-toggle').evaluate(element => ({
      inToolbar: !!element.closest('.library-toolbar'),
      right: element.getBoundingClientRect().right,
      parentRight: element.parentElement.getBoundingClientRect().right,
      bottom: element.getBoundingClientRect().bottom,
      statusBottom: document.querySelector('.library-status-filter select').getBoundingClientRect().bottom
    }))
    if (!togglePosition.inToolbar || Math.abs(togglePosition.right - togglePosition.parentRight) > 2 ||
      Math.abs(togglePosition.bottom - togglePosition.statusBottom) > 2) throw new Error('Перемикач має бути справа на рівні фільтрів')
    await window.waitForFunction(() => document.querySelector('.collection-title [role=status]') &&
      !document.querySelector('.collection-title [role=status]').textContent.includes('Loading'))
    const originalFirstTitle = await window.locator('.book-card strong').first().textContent()
    const originalFirstAuthor = await window.locator('.book-card .book-format').first().textContent()
    const epubHash = async () => createHash('sha256').update(await readFile(join(folder, books[0]))).digest('hex')
    const beforeEditHash = await epubHash()
    await bookAction('Book details')
    const details = window.getByRole('dialog', { name: 'Book details', exact: true })
    const titleField = details.getByRole('textbox', { name: 'Title', exact: true })
    const authorField = details.getByRole('textbox', { name: 'Author', exact: true })
    await titleField.fill('   ')
    if (!await details.getByRole('button', { name: 'Save changes' }).isDisabled()) throw new Error('Дозволено порожню назву')
    await titleField.fill('Незбережена назва')
    await titleField.press('Escape')
    await details.waitFor({ state: 'detached' })
    if (await window.locator('.book-card strong').first().textContent() !== originalFirstTitle) throw new Error('Esc зберіг незавершене редагування')
    await bookAction('Book details')
    await titleField.fill('  ААА Оновлена назва  ')
    await authorField.fill('  Автор бібліотеки  ')
    await details.getByRole('button', { name: 'Save changes' }).click()
    await details.waitFor({ state: 'detached' })
    await librarySearch.fill('ОНОВЛЕНА АВТОР')
    await window.locator('.book-card:visible strong').filter({ hasText: 'ААА Оновлена назва' }).waitFor()
    if (await window.locator('.book-card:visible').count() !== 1) throw new Error('Пошук не використовує нові метадані')
    await librarySearch.fill('')
    await sortBooks.selectOption('title')
    if (await window.locator('.book-card strong').first().textContent() !== 'ААА Оновлена назва') throw new Error('Сортування не використовує нову назву')
    await sortBooks.selectOption('added')
    await window.reload()
    await window.locator('.book-card strong').filter({ hasText: 'ААА Оновлена назва' }).waitFor()
    await bookAction('Book details')
    if (await titleField.inputValue() !== 'ААА Оновлена назва' || await authorField.inputValue() !== 'Автор бібліотеки') throw new Error('Метадані не збереглися')
    await details.getByText('Original metadata and file', { exact: true }).click()
    if (!await details.getByText(originalFirstTitle, { exact: true }).count()) throw new Error('Втрачено оригінальну назву')
    await details.getByRole('button', { name: 'Restore original' }).click()
    await window.reload()
    await window.waitForFunction(() => document.querySelectorAll('.book-card').length > 0 &&
      !document.querySelector('.collection-title [role=status]')?.textContent.includes('Loading'))
    if (await window.locator('.book-card strong').first().textContent() !== originalFirstTitle ||
      await window.locator('.book-card .book-format').first().textContent() !== originalFirstAuthor) throw new Error('Не відновлено оригінальні метадані')
    if (await epubHash() !== beforeEditHash) throw new Error('Редагування змінило EPUB')
    const libraryWindow = await app.browserWindow(window)
    const originalBounds = await libraryWindow.evaluate(win => win.getBounds())
    await libraryWindow.evaluate(win => win.setSize(800, 600))
    await sortBooks.selectOption('author')
    for (const view of [cardsView, listView]) {
      await view.click()
      const content = window.locator('.library-main > .content')
      await content.evaluate(element => { element.scrollTop = element.scrollHeight })
      const beforeReading = await content.evaluate(element => element.scrollTop)
      if (beforeReading < 20) throw new Error('Для перевірки відновлення бібліотека має прокручуватися')
      const lastBook = window.locator('.book-card:visible .book-open').last()
      await lastBook.click()
      await window.getByText('Opening your book…').waitFor({ state: 'hidden', timeout: 30000 })
      await window.getByRole('button', { name: 'Library', exact: false }).click()
      const afterReading = await content.evaluate(element => element.scrollTop)
      if (Math.abs(afterReading - beforeReading) > 2) throw new Error(`Прокрутка бібліотеки не відновилася: ${beforeReading} → ${afterReading}`)
      if (await sortBooks.inputValue() !== 'author' || await view.getAttribute('aria-pressed') !== 'true') throw new Error('Повернення змінило вигляд або сортування')
      await window.locator('.book-card img').first().waitFor()
      if (Math.abs(await content.evaluate(element => element.scrollTop) - beforeReading) > 2) throw new Error('Завантаження обкладинок змістило бібліотеку')
    }
    await libraryWindow.evaluate((win, bounds) => win.setBounds(bounds), originalBounds)
    await cardsView.click()
    await sortBooks.selectOption('added')
    let testedNotes = false
    await window.locator('.library-settings summary').click()
    await window.locator('.library-settings select').selectOption('sage')
    await window.keyboard.press('Escape')
    await window.waitForFunction(() => !document.querySelector('.library-settings').open &&
      document.activeElement === document.querySelector('.library-settings summary'))
    await window.locator('.library-settings summary').click()
    // Click the footer's far edge, outside the settings panel.
    const footer = window.locator('.library-status')
    const footerBounds = await footer.boundingBox()
    await footer.click({ position: { x: footerBounds.width - 10, y: 5 } })
    await window.waitForFunction(() => !document.querySelector('.library-settings').open)
    await window.locator('.library-settings summary').click()
    await window.getByRole('button', { name: 'Close settings', exact: true }).click()
    await window.waitForFunction(() => !document.querySelector('.library-settings').open)
    for (const [index, name] of books.entries()) {
      let notesForThisBook = false
      await window.locator('.book-open').nth(index).click()
      await window.locator('.pages iframe').first().waitFor({ state: 'attached', timeout: 30000 })
      await window.getByText('Opening your book…').waitFor({ state: 'hidden', timeout: 30000 })
      if (index === 0) {
        const grip = await window.locator('.sidebar-resizer').boundingBox()
        const before = await window.locator('.sidebar').evaluate((element) => element.getBoundingClientRect().width)
        await window.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2)
        await window.mouse.down()
        await window.mouse.move(grip.x + grip.width / 2 + 80, grip.y + grip.height / 2, { steps: 5 })
        await window.mouse.up()
        const after = await window.locator('.sidebar').evaluate((element) => element.getBoundingClientRect().width)
        if (after < before + 60) throw new Error('Панель змісту не розтягується мишею')
      }
      if (index === 0) await window.locator('.reading-status').getByText(/^\d+% read$/).waitFor({ timeout: 60000 })
      const error = await window.locator('[role=alert]').allTextContents()
      if (error.length) throw new Error(`${name}: ${error.join('; ')}`)
      const frames = window.frames().filter((frame) => frame !== window.mainFrame())
      if (!frames.length || (!(await frames[0].locator('body').innerText()).trim() &&
          !(await frames[0].locator('body img, body svg, body image').count()))) {
        throw new Error(`${name}: сторінка книги не містить тексту чи зображення`)
      }
      if (index === 0) {
        const before = await window.evaluate((path) => localStorage.getItem(`position:${path}`), join(folder, name))
        const linkWindow = app.waitForEvent('window')
        await frames[0].evaluate(() => {
          const anchor = document.createElement('a')
          const target = document.querySelector('[id]')
          anchor.href = target ? `#${encodeURIComponent(target.id)}` : '#'
          anchor.textContent = 'Тестове внутрішнє посилання'
          document.body.appendChild(anchor)
          anchor.click()
        })
        const popup = await linkWindow
        try { await popup.locator('.link-pages iframe').first().waitFor({ state: 'attached', timeout: 10000 }) }
        catch { throw new Error(`Помилка вікна посилання: ${await popup.locator('body').innerText()} URL=${popup.url()}`) }
        if (await popup.locator('[role=alert]').count()) throw new Error('Внутрішнє посилання не відкрилося')
        await popup.close()
        const after = await window.evaluate((path) => localStorage.getItem(`position:${path}`), join(folder, name))
        if (before !== after) throw new Error('Внутрішнє посилання змінило позицію основної книги')
      }
      if (name.startsWith('Gofman_')) {
        const linkWindow = app.waitForEvent('window')
        await frames[0].evaluate(() => {
          const anchor = document.createElement('a')
          anchor.href = 'ch2-410.xhtml#id30'
          document.body.appendChild(anchor)
          anchor.click()
        })
        const popup = await linkWindow
        await popup.locator('.link-pages iframe').first().waitFor({ state: 'attached', timeout: 30000 })
        await popup.waitForTimeout(500)
        if (await popup.locator('[role=alert]').count()) throw new Error('Не відкрилася реальна примітка книги Гофмана')
        await popup.close()
      }
      if (name.includes('Смотреть_и_видеть')) {
        for (const id of ['n_1', 'n_5', 'local_1']) {
          const pending = app.waitForEvent('window')
          await frames[0].locator(`a[href="#${id}"]`).first().evaluate(link => link.click())
          const popup = await pending
          const checkTarget = (resized = false) => popup.waitForFunction(({ id, resized }) => {
            const viewport = document.querySelector('.link-pages .epub-container')
            if (!viewport) return false
            return [...document.querySelectorAll('.link-pages iframe')].some(frame => {
              let target = frame.contentDocument?.getElementById(id) || frame.contentDocument?.getElementsByName(id)[0]
              if (!target) return false
              if (target.matches('span, a')) target = target.firstElementChild || (target.textContent.trim() ? target : target.nextElementSibling) || target
              const offset = frame.getBoundingClientRect().top + target.getBoundingClientRect().top - viewport.getBoundingClientRect().top
              return resized ? Math.abs(offset) < 100 : offset >= -2 && offset < 40
            })
          }, { id, resized }, { timeout: 30000 }).catch(async error => {
            console.error(await popup.evaluate(id => ({
              error: document.querySelector('.error')?.textContent,
              frames: [...document.querySelectorAll('iframe')].map(frame => ({
                target: (frame.contentDocument?.getElementById(id) || frame.contentDocument?.getElementsByName(id)[0])?.outerHTML.slice(0, 500),
                top: (frame.contentDocument?.getElementById(id) || frame.contentDocument?.getElementsByName(id)[0])?.getBoundingClientRect().top,
                frameTop: frame.getBoundingClientRect().top
              })),
              scroll: document.querySelector('.epub-container')?.scrollTop
            }), id))
            throw error
          })
          await checkTarget()
          const handle = await app.browserWindow(popup)
          await handle.evaluate(win => win.setSize(950, 850))
          await popup.waitForTimeout(700)
          await checkTarget(true)
          await handle.evaluate(win => win.setSize(550, 650))
          await popup.waitForTimeout(700)
          await checkTarget(true)
          if (id !== 'local_1') {
          await popup.locator('.epub-container').evaluate(el => { el.scrollTop += 500 })
          await popup.waitForTimeout(500)
          const visibleText = await popup.evaluate(() => {
            const frame = document.querySelector('.link-pages iframe')
            const top = document.querySelector('.epub-container').getBoundingClientRect().top
            return [...frame.contentDocument.querySelectorAll('p, div')].find(p => {
              if (p.querySelector('p, div')) return false
              const offset = frame.getBoundingClientRect().top + p.getBoundingClientRect().top - top
              return offset + p.getBoundingClientRect().height > 0 && offset < 400
            })?.textContent
          })
          if (!visibleText) throw new Error('Не знайдено текст для перевірки позиції після прокручування')
          await handle.evaluate(win => win.setSize(800, 750))
          await popup.waitForTimeout(700)
          await popup.waitForFunction(text => {
            const frame = document.querySelector('.link-pages iframe')
            const p = [...(frame?.contentDocument?.querySelectorAll('p, div') || [])].find(p => p.textContent === text)
            if (!p) return false
            const offset = frame.getBoundingClientRect().top + p.getBoundingClientRect().top - document.querySelector('.epub-container').getBoundingClientRect().top
            return offset + p.getBoundingClientRect().height > 0 && offset < 500
          }, visibleText)
          }
          await popup.close()
        }
      }
      const chapters = window.locator('.toc button')
      if (name.includes('Смотреть_и_видеть')) {
        await window.locator('.reading-settings-panel summary').click()
        await frames[0].locator('body').press('Escape')
        await window.waitForFunction(() => !document.querySelector('.reading-settings-panel').open &&
          document.activeElement === document.querySelector('.reading-settings-panel summary'))
        await window.locator('.reading-settings-panel summary').click()
        await frames[0].locator('body').dispatchEvent('pointerdown')
        await window.waitForFunction(() => !document.querySelector('.reading-settings-panel').open)
        await window.getByRole('button', { name: 'Search', exact: true }).click()
        await window.locator('.reading-settings-panel summary').click()
        await window.locator('.book-search').waitFor({ state: 'detached' })
        await window.keyboard.press('Control+f')
        await window.waitForFunction(() => !document.querySelector('.reading-settings-panel').open)
        await frames[0].locator('body').press('Escape')
        await window.locator('.book-search').waitFor({ state: 'detached' })
        await window.getByRole('button', { name: 'Search', exact: true }).click()
        await frames[0].locator('body').dispatchEvent('pointerdown')
        await window.locator('.book-search').waitFor({ state: 'detached' })
        await window.getByRole('button', { name: 'Close contents', exact: true }).click()
        await window.locator('.toc-panel').waitFor({ state: 'detached' })
        await window.getByRole('button', { name: 'Contents', exact: true }).click()
        await window.locator('.toc button').first().press('Escape')
        await window.locator('.toc-panel').waitFor({ state: 'detached' })
        await window.getByRole('button', { name: 'Contents', exact: true }).click()
        // Ctrl+F must work while focus is inside the EPUB, not only in the shell.
        await frames[0].locator('body').press('Control+f')
        const query = window.getByRole('searchbox', { name: 'Find text' })
        await query.fill('МУЗЕЙ-КОЛЛЕКЦИЯ ФРИКА')
        await query.press('Enter')
        await window.locator('.book-search [role=status]').filter({ hasText: /^\d+ matches$/ }).waitFor({ timeout: 30000 })
        const beforeSearchJump = await window.locator('.pages .epub-container').evaluate(el => el.scrollTop)
        await window.locator('.search-results button').last().click()
        await window.waitForFunction(() => {
          const viewport = document.querySelector('.pages .epub-container')
          return [...document.querySelectorAll('.pages iframe')].some(frame => {
            const selection = frame.contentWindow.getSelection()
            if (selection?.toString().toLowerCase() !== 'музей-коллекция фрика') return false
            const offset = frame.getBoundingClientRect().top + selection.getRangeAt(0).getBoundingClientRect().top - viewport.getBoundingClientRect().top
            return offset >= 0 && offset < 80
          })
        })
        await window.getByRole('button', { name: 'Back to text', exact: false }).click()
        await window.waitForFunction(top => Math.abs(document.querySelector('.pages .epub-container').scrollTop - top) < 5, beforeSearchJump)
        await window.locator('.book-search').waitFor({ state: 'detached' })
        await window.getByRole('button', { name: 'Search', exact: true }).click()
        await query.fill('zzzz_no_such_text_123456789')
        await query.press('Enter')
        await window.getByText('No matches found.', { exact: true }).waitFor()
        if (await window.locator('.search-results button').count()) throw new Error('Пошук залишив старі результати')
        await query.press('Escape')
        await window.locator('.book-search').waitFor({ state: 'detached' })
      }
      const chapterCount = await chapters.count()
      if (name.includes('Смотреть_и_видеть') && chapterCount > 2) {
        await chapters.first().click()
        await window.locator('.pages .epub-container').evaluate(el => { el.scrollTop += 320 })
        await window.waitForTimeout(500)
        const original = await window.locator('.pages .epub-container').evaluate(el => el.scrollTop)
        await chapters.nth(1).click()
        await window.waitForTimeout(500)
        const intermediate = await window.locator('.pages .epub-container').evaluate(el => el.scrollTop)
        await chapters.nth(2).click()
        await window.waitForTimeout(500)
        await window.getByRole('button', { name: 'Back to text', exact: false }).click()
        await window.waitForFunction(top => Math.abs(document.querySelector('.pages .epub-container').scrollTop - top) < 5, intermediate)
        await window.getByRole('button', { name: 'Back to text', exact: false }).click()
        await window.waitForFunction(top => Math.abs(document.querySelector('.pages .epub-container').scrollTop - top) < 5, original)
      }
      // Compare the TOC choice with the actual heading in the book, not just
      // with the footer (which can agree with the TOC while both are wrong).
      for (const heading of ['Теоретическая концепция', 'Сейчас или никогда', 'Введение']) {
        const entry = chapters.filter({ hasText: new RegExp(`^${heading}$`) }).first()
        if (!(await entry.count())) continue
        await entry.click()
        await window.waitForFunction((title) => {
          const top = document.querySelector('.epub-container').getBoundingClientRect().top
          return [...document.querySelectorAll('.pages iframe')].some(frame =>
            [...(frame.contentDocument?.querySelectorAll('h1,h2,h3,h4,h5,h6,p') || [])].some(el => {
              const offset = frame.getBoundingClientRect().top + el.getBoundingClientRect().top - top
              return el.textContent.trim() === title && offset >= -2 && offset < 40
            })
          ) && document.querySelector('.toc button.active span')?.textContent.trim() === title
        }, heading, { timeout: 10000 })
      }
      if (chapterCount) {
        for (const chapterIndex of [Math.min(1, chapterCount - 1), 0]) {
          const chapterTitle = (await chapters.nth(chapterIndex).locator('span').first().innerText()).trim()
          await chapters.nth(chapterIndex).click()
          await window.waitForFunction((title) => {
            const active = document.querySelector('.toc button.active')
            const status = document.querySelector('.reading-status span')
            return active?.querySelector('span')?.textContent?.trim() === title && status?.textContent?.trim() === title
          }, chapterTitle, { timeout: 30000 })
        }
        if (!testedNotes && chapterCount > 1) {
          notesForThisBook = true
          testedNotes = true
          const firstTitle = (await chapters.first().locator('span').first().innerText()).trim()
          const secondTitle = (await chapters.nth(1).locator('span').first().innerText()).trim()
          let note = await openNote()
          await note.locator('#chapter-note').fill('Нотатка до першого розділу')
          const savedImmediately = await note.evaluate(() => Object.entries(localStorage).some(([key, value]) =>
            key.startsWith('["note",') && value === 'Нотатка до першого розділу'))
          if (!savedImmediately) throw new Error('Нотатка не збереглася під час введення')
          await chapters.first().locator('.note-marker').waitFor({ timeout: 10000 })
          await note.locator('#chapter-note').fill('')
          await chapters.first().locator('.note-marker').waitFor({ state: 'detached', timeout: 10000 })
          await note.locator('#chapter-note').fill('Нотатка до першого розділу')
          await chapters.first().locator('.note-marker').waitFor({ timeout: 10000 })
          await note.close()
          const pendingShortcut = app.waitForEvent('window')
          await window.keyboard.press('Control+n')
          const shortcutNote = await pendingShortcut
          await shortcutNote.locator('#chapter-note').waitFor()
          await shortcutNote.close()
          await chapters.nth(1).click()
          await window.waitForFunction((title) => document.querySelector('.reading-status span')?.textContent?.trim() === title, secondTitle)
          note = await openNote()
          await note.locator('#chapter-note').fill('Нотатка до другого розділу')
          await note.close()
          await chapters.first().click()
          await window.waitForFunction((title) => document.querySelector('.reading-status span')?.textContent?.trim() === title, firstTitle)
          note = await openNote()
          if (await note.locator('#chapter-note').inputValue() !== 'Нотатка до першого розділу') throw new Error('Нотатку не збережено після закриття')
          await note.locator('#chapter-note').fill('**Markdown test**')
          await note.getByRole('button', { name: 'Preview Markdown' }).click()
          await note.locator('.markdown-preview strong').getByText('Markdown test').waitFor()
          await note.close()
        }
        if (chapterCount > 1) {
          const initial = await window.locator('.toc button.active span:first-child').first().innerText()
          for (let attempt = 0; attempt < 20; attempt++) {
            await window.locator('.epub-container').evaluate((element) => { element.scrollTop = element.scrollHeight })
            await window.waitForTimeout(300)
            const current = await window.locator('.toc button.active span:first-child').first().innerText()
            if (current !== initial) break
            if (attempt === 19) throw new Error(`${name}: прокручування не змінило активний розділ`)
          }
        }
      }
      if (index === 0) {
        await window.locator('.reader-settings summary').click()
        for (const [theme, rgb] of [['dark', 'rgb(36, 35, 33)'], ['sepia', 'rgb(232, 221, 197)'], ['light', 'rgb(243, 240, 232)']]) {
          await window.locator('.reader-settings select').first().selectOption(theme)
          await window.waitForFunction(expected => {
            const page = document.querySelector('.pages iframe')?.contentDocument
            return ['body', '.reader-header', '.sidebar', '.reading-area'].every(selector =>
              getComputedStyle(document.querySelector(selector)).backgroundColor === expected
            ) && page?.defaultView.getComputedStyle(page.documentElement).backgroundColor === expected
          }, rgb)
        }
        await window.locator('.reader-settings select').first().selectOption('custom')
        await window.getByLabel('Background', { exact: true }).fill('#345678')
        await window.waitForFunction(() => {
          const doc = document.querySelector('.pages iframe')?.contentDocument
          return getComputedStyle(document.body).backgroundColor === 'rgb(52, 86, 120)' &&
            doc?.defaultView.getComputedStyle(doc.documentElement).backgroundColor === 'rgb(52, 86, 120)'
        })
        await window.locator('.reader-settings select').nth(0).selectOption('dark')
        await window.waitForFunction(() => [...document.querySelectorAll('.reader-settings option')].some(option => option.value === 'Arial'))
        await window.locator('.reader-settings select').nth(1).selectOption('Arial')
        await window.waitForFunction(() => {
          const body = document.querySelector('.pages iframe')?.contentDocument?.body
          return body?.style.getPropertyValue('font-family').includes('Arial') &&
            JSON.parse(localStorage.getItem('reading-settings')).font === 'Arial'
        })
        await window.locator('.reader-settings select').nth(1).selectOption('sans')
        await window.getByLabel(/Font size/).fill('140')
        await window.waitForFunction(() => document.querySelector('.reader')?.classList.contains('theme-dark'))
        const iframe = window.frames().find((frame) => frame !== window.mainFrame())
        const applied = await iframe.locator('body').evaluate((body) => ({
          font: body.style.getPropertyValue('font-family'),
          size: body.style.getPropertyValue('font-size'),
          color: body.style.getPropertyValue('color')
        }))
        if (!applied.font.includes('Segoe UI') || applied.size !== '140%' || !applied.color) {
          throw new Error(`Налаштування не застосовано до книги: ${JSON.stringify(applied)}`)
        }
        await window.getByLabel(/Line spacing/).fill('1.8')
        await window.getByLabel(/Paragraph spacing/).fill('1.2')
        await window.getByLabel('Page width', { exact: true }).selectOption('comfortable')
        await window.getByLabel(/Page margins/).fill('32')
        await window.getByLabel('Text alignment', { exact: true }).selectOption('justify')
        await window.waitForFunction(() => {
          const doc = document.querySelector('.pages iframe')?.contentDocument
          if (!doc) return false
          const css = doc.defaultView.getComputedStyle(doc.body)
          return css.maxWidth === '760px' && css.paddingLeft === '32px' && css.textAlign === 'justify' &&
            Math.abs(parseFloat(css.lineHeight) / parseFloat(css.fontSize) - 1.8) < 0.01
        })
        await window.getByLabel('Text alignment', { exact: true }).press('Escape')
        if (await window.locator('.reading-settings-panel').evaluate(panel => panel.open)) throw new Error('Esc не закриває налаштування')
        // Choose the native menu action programmatically; exercise the actual
        // renderer selection, menu handler, CFI annotation and book window.
        await app.evaluate(({ Menu }) => {
          const original = Menu.prototype.popup
          Menu.prototype.popup = function (options) {
            Menu.prototype.popup = original
            this.items.find(item => item.label === 'Highlight').click()
            options.callback()
          }
        })
        const quote = await iframe.evaluate(() => {
          const node = Array.from(document.querySelectorAll('p')).find(p => p.textContent.trim())
          const range = document.createRange()
          range.selectNodeContents(node)
          getSelection().removeAllRanges()
          getSelection().addRange(range)
          node.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
          return range.toString()
        })
        const pending = app.waitForEvent('window')
        await window.getByRole('button', { name: 'Highlights' }).click()
        const highlights = await pending
        await highlights.locator('blockquote').first().waitFor()
        if (await highlights.locator('blockquote').first().textContent() !== quote) throw new Error('Incorrect highlight text')
        await highlights.close()
      }
      await window.locator('.epub-container').evaluate((element) => { element.scrollTop += 500 })
      await window.waitForFunction((path) => Boolean(localStorage.getItem(`position:${path}`)), join(folder, name))
      await window.waitForTimeout(800)
      const position = await window.evaluate((path) => localStorage.getItem(`position:${path}`), join(folder, name))
      console.log(`Відкрито: ${name}`)
      await window.getByRole('button', { name: 'Library', exact: false }).click()
      await window.locator('.book-open').nth(index).click()
      await window.getByText('Opening your book…').waitFor({ state: 'hidden', timeout: 30000 })
      await window.waitForTimeout(800)
      const restored = await window.evaluate((path) => localStorage.getItem(`position:${path}`), join(folder, name))
      if (index === 0) {
        await window.locator('.reader-settings summary').click()
        const savedSettings = [
          await window.locator('.reader-settings select').nth(0).inputValue(),
          await window.locator('.reader-settings select').nth(1).inputValue(),
          await window.getByLabel(/Font size/).inputValue()
        ]
        if (savedSettings.join(',') !== 'dark,sans,140') {
          throw new Error(`Налаштування читання не збереглися: ${savedSettings.join(',')}`)
        }
        const savedLayout = [
          await window.getByLabel(/Line spacing/).inputValue(),
          await window.getByLabel(/Paragraph spacing/).inputValue(),
          await window.getByLabel('Page width', { exact: true }).inputValue(),
          await window.getByLabel(/Page margins/).inputValue(),
          await window.getByLabel('Text alignment', { exact: true }).inputValue()
        ]
        if (savedLayout.join(',') !== '1.8,1.2,comfortable,32,justify') throw new Error(`Не збережено верстку: ${savedLayout}`)
        await window.getByRole('button', { name: 'Reset reading settings' }).click()
        if (await window.getByLabel('Page width', { exact: true }).inputValue() !== 'full') throw new Error('Не скинуто ширину тексту')
      }
      // При відновленні прокрутки видимий початок може зміщуватися в межах розділу.
      if (!restored || restored.split('!')[0] !== position.split('!')[0]) {
        throw new Error(`${name}: позиція не відновилася (${position} → ${restored})`)
      }
      await window.getByRole('button', { name: 'Library', exact: false }).click()
    }
    const savedEntries = await window.evaluate(() => {
      localStorage.setItem('["note",broken', 'Malformed record')
      localStorage.setItem(JSON.stringify(['note', 42, 'invalid']), 'Invalid path')
      localStorage.setItem(JSON.stringify(['note', 'empty.epub', 'chapter']), '   ')
      return Object.keys(localStorage).flatMap(key => {
        try {
          const parts = JSON.parse(key)
          const text = localStorage.getItem(key)
          return Array.isArray(parts) && ['note', 'highlight'].includes(parts[0]) && typeof parts[1] === 'string' &&
            typeof parts[2] === 'string' && text.trim() ? [{ path: parts[1], target: parts[2], kind: parts[0], text }] : []
        } catch { return [] }
      })
    })
    await journalNav.click()
    const journal = window.getByRole('region', { name: 'Notes and highlights', exact: true })
    await window.waitForFunction(count => document.querySelectorAll('.journal-entry').length === count, savedEntries.length)
    if (!savedEntries.some(entry => entry.kind === 'note') || !savedEntries.some(entry => entry.kind === 'highlight')) throw new Error('Немає нотаток і цитат для перевірки')
    const journalSearch = journal.getByRole('searchbox', { name: 'Search notes and highlights' })
    const journalBook = journal.getByRole('combobox', { name: 'Filter notes by book' })
    const journalKind = journal.getByRole('combobox', { name: 'Filter entry type' })
    const quoteEntry = savedEntries.find(entry => entry.kind === 'highlight')
    await journalBook.selectOption(quoteEntry.path)
    await journalKind.selectOption('highlight')
    await journalSearch.fill(quoteEntry.text.slice(0, 35).toUpperCase())
    await journal.locator('blockquote').filter({ hasText: quoteEntry.text }).waitFor()
    if (await journal.locator('.journal-entry').count() !== savedEntries.filter(entry =>
      entry.path === quoteEntry.path && entry.kind === 'highlight' &&
      quoteEntry.text.slice(0, 35).toLowerCase().split(/\s+/).filter(Boolean).every(word => entry.text.toLowerCase().includes(word))).length) throw new Error('Фільтри цитат працюють неправильно')
    const positionBeforeQuote = await window.evaluate(path => localStorage.getItem(`position:${path}`), quoteEntry.path)
    await journal.locator('.journal-entry').filter({ has: window.locator('blockquote').filter({ hasText: quoteEntry.text }) })
      .getByRole('button', { name: 'Open passage', exact: true }).click()
    await window.getByText('Opening your book…').waitFor({ state: 'hidden', timeout: 30000 })
    await window.waitForFunction(text => {
      const viewport = document.querySelector('.pages .epub-container')
      return viewport && [...document.querySelectorAll('.pages iframe')].some(frame => {
        const selection = frame.contentWindow.getSelection()
        if (!selection?.rangeCount || selection.toString().trim() !== text.trim()) return false
        const top = frame.getBoundingClientRect().top + selection.getRangeAt(0).getBoundingClientRect().top - viewport.getBoundingClientRect().top
        return top >= -2 && top < 80
      })
    }, quoteEntry.text).catch(async error => {
      console.error('Quote target:', quoteEntry.target, 'Text:', quoteEntry.text.slice(0, 200))
      console.error(await window.evaluate(() => ({
        errors: [...document.querySelectorAll('.reader [role=alert]')].map(el => el.textContent),
        frames: [...document.querySelectorAll('.pages iframe')].map(frame => {
          const selection = frame.contentWindow.getSelection()
          return { selected: selection?.toString().slice(0, 200), top: selection?.rangeCount ?
            frame.getBoundingClientRect().top + selection.getRangeAt(0).getBoundingClientRect().top -
            document.querySelector('.pages .epub-container').getBoundingClientRect().top : null }
        })
      })))
      throw error
    })
    await window.getByRole('button', { name: 'Back to text', exact: false }).click()
    await window.waitForFunction(({ path, previous }) =>
      localStorage.getItem(`position:${path}`)?.split('!')[0] === previous.split('!')[0],
    { path: quoteEntry.path, previous: positionBeforeQuote })
    await window.getByRole('button', { name: 'Notes & Highlights', exact: false }).click()
    if (await journalBook.inputValue() !== quoteEntry.path || await journalKind.inputValue() !== 'highlight' ||
      await journalSearch.inputValue() !== quoteEntry.text.slice(0, 35).toUpperCase()) throw new Error('Повернення від цитати скинуло фільтри')
    await journal.locator('blockquote').filter({ hasText: quoteEntry.text }).waitFor()
    await journalSearch.fill('zzzz_no_journal_entry_12345')
    await journal.getByRole('heading', { name: 'No entries found' }).waitFor()
    await journal.getByRole('button', { name: 'Clear search and filters' }).click()
    await journalKind.selectOption('note')
    const editPending = app.waitForEvent('window')
    await journal.getByRole('button', { name: 'Edit note', exact: true }).first().click()
    const journalNote = await editPending
    await journalNote.locator('#chapter-note').fill('**Оновлено зі спільного розділу**')
    await journal.locator('.markdown-preview strong').filter({ hasText: 'Оновлено зі спільного розділу' }).waitFor()
    await journalNote.close()
    await journalSearch.fill('ОНОВЛЕНО ЗІ СПІЛЬНОГО')
    if (await journal.locator('.journal-entry').count() !== 1) throw new Error('Пошук нотаток не підтримує кирилицю')
    await window.reload()
    await journalNav.click()
    await journal.locator('.markdown-preview strong').filter({ hasText: 'Оновлено зі спільного розділу' }).waitFor()
    await booksNav.click()
    await app.evaluate(({ dialog }) => { dialog.showMessageBox = async () => ({ response: 1 }) })
    await bookAction('Remove')
    await window.waitForFunction(count => document.querySelectorAll('.book-open').length === count, books.length - 1)
    await journalNav.click()
    await journal.getByText('Book is no longer in the library. Your saved text is kept.').first().waitFor()
    if (await journal.locator('.journal-entry').count() !== savedEntries.length) throw new Error('Видалення книги приховало збережені записи')
    const exportButton = journal.getByRole('button', { name: 'Export Markdown', exact: true })
    const exportPath = join(temp, 'нотатки.md')
    await writeFile(exportPath, 'Existing export', 'utf8')
    await app.evaluate(({ dialog }, path) => {
      dialog.showSaveDialog = async () => ({ canceled: true, filePath: path })
    }, exportPath)
    await exportButton.click()
    await window.waitForFunction(() => !document.querySelector('.notes-collection .primary').disabled)
    if (await readFile(exportPath, 'utf8') !== 'Existing export') throw new Error('Скасування експорту змінило файл')
    await app.evaluate(({ dialog }, path) => {
      dialog.showSaveDialog = async () => ({ canceled: false, filePath: path })
    }, join(temp, 'missing-directory', 'notes.md'))
    await exportButton.click()
    await journal.getByText('Could not export entries. Choose a writable .md file and try again.', { exact: true }).waitFor()
    await journalKind.selectOption('note')
    await journalSearch.fill('ОНОВЛЕНО ЗІ СПІЛЬНОГО')
    await app.evaluate(({ dialog }, path) => {
      dialog.showSaveDialog = async (_owner, options) => {
        if (!options.properties.includes('showOverwriteConfirmation')) throw new Error('Missing overwrite confirmation')
        return { canceled: false, filePath: path }
      }
    }, exportPath)
    await exportButton.click()
    await journal.locator('.export-message').filter({ hasText: 'Exported 1 entries' }).waitFor()
    const filteredExport = await readFile(exportPath, 'utf8')
    if (!filteredExport.startsWith('# Notes & Highlights\n') || !filteredExport.includes('**Оновлено зі спільного розділу**') ||
      filteredExport.includes('### Highlight')) throw new Error('Експорт не враховує фільтри або втратив Markdown')
    await journalKind.selectOption('all')
    await journalSearch.fill('')
    await exportButton.click()
    await journal.locator('.export-message').filter({ hasText: `Exported ${savedEntries.length} entries` }).waitFor()
    const fullExport = await readFile(exportPath, 'utf8')
    if (!fullExport.includes('### Highlight\n\n> ') || !fullExport.includes('Location: epubcfi') ||
      (fullExport.match(/^## /gm) || []).length !== new Set(savedEntries.map(entry => entry.path)).size) throw new Error('Експорт не згрупував книги й цитати')
    if ((await readdir(temp)).some(name => name.endsWith('.tmp'))) throw new Error('Експорт залишив тимчасовий файл')
    if (!testedNotes) throw new Error('Не знайдено книги з двома розділами для перевірки нотаток')
    if (pageErrors.length) throw new Error(`Помилки інтерфейсу: ${pageErrors.join('; ')}`)
  } finally {
    if (app) await app.close()
    await rm(temp, { recursive: true, force: true })
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1 })
