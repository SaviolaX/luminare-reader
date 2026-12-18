import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import Markdown from 'react-markdown'
import { HighlightsWindow, highlightKey, readHighlights } from './highlights'
import { BookSearch } from './book-search'
import { Icon, SettingsPanel } from './panel'
import { BackupControls } from './backup-controls'
import { UpdateControls, UpdateProgress } from './update-controls'
import { AboutControls } from './about-controls'
import { BookDetails, loadMetadataOverride } from './book-details'
import { NotesCollection } from './notes-collection'
import { loadBookStatus, saveBookStatus, readingStatuses, type BookStatus } from './library-status'
import ePub, { type Book, type NavItem, type Rendition, type Location, type Contents as EpubContents } from 'epubjs'
import './style.css'
import { readBookSource } from './book-source'
import { PdfReader } from './pdf-reader'
import { pdfMetadata } from './pdf-source'
import { bookFilename, bookFormat } from '../../shared/book-format'

function filename(path: string): string {
  return bookFilename(path)
}

const presets = {
  light: { name: 'Light', group: 'Light', paper: '#f3f0e8', ink: '#302f2c' },
  sepia: { name: 'Sepia', group: 'Light', paper: '#e8ddc5', ink: '#514331' },
  mist: { name: 'Morning Mist', group: 'Light', paper: '#e5edf3', ink: '#233441' },
  sage: { name: 'Sage', group: 'Light', paper: '#e6ecdf', ink: '#2d392b' },
  dark: { name: 'Dark', group: 'Dark', paper: '#242321', ink: '#e5e2da' },
  midnight: { name: 'Midnight', group: 'Dark', paper: '#182333', ink: '#dce6f4' },
  forest: { name: 'Deep Forest', group: 'Dark', paper: '#1c2b26', ink: '#dce9df' },
  plum: { name: 'Plum', group: 'Dark', paper: '#302430', ink: '#efdfeb' }
} as const
type Theme = keyof typeof presets | 'custom'
type Font = string
type CustomTheme = { id: string, name: string, group: 'Light' | 'Dark', paper: string, ink: string }
type ReadingSettings = { theme: Theme, font: Font, size: number, paper: string, ink: string, themes: CustomTheme[], selectedId?: string,
  lineSpacing: number, paragraphSpacing: number, margins: number, pageWidth: 'narrow' | 'comfortable' | 'wide' | 'full', alignment: 'left' | 'justify' }
const defaultSettings: ReadingSettings = { theme: 'light', font: 'serif', size: 100, paper: '#eee8dc', ink: '#332e28', themes: [],
  lineSpacing: 1.6, paragraphSpacing: 0.8, margins: 24, pageWidth: 'full', alignment: 'left' }
function bounded(value: unknown, min: number, max: number, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max ? value : fallback
}
function color(value: unknown, fallback: string): string {
  return typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value) ? value : fallback
}

function loadSettings(): ReadingSettings {
  try {
    const saved = JSON.parse(localStorage.getItem('reading-settings') || '{}') as Partial<ReadingSettings>
    const themes = Array.isArray(saved.themes) ? saved.themes.filter(t =>
      t && typeof t.id === 'string' && t.id.startsWith('user-') && typeof t.name === 'string' && t.name.trim() &&
      (t.group === 'Light' || t.group === 'Dark') && color(t.paper, '') && color(t.ink, '')) : []
    return {
      themes,
      selectedId: themes.find(t => t.id === saved.selectedId)?.id,
      theme: saved.theme && (saved.theme === 'custom' || Object.hasOwn(presets, saved.theme)) ? saved.theme : 'light',
      paper: color(saved.paper, defaultSettings.paper),
      ink: color(saved.ink, defaultSettings.ink),
      font: typeof saved.font === 'string' && saved.font.trim() && saved.font.length <= 256 ? saved.font : 'serif',
      size: typeof saved.size === 'number' && saved.size >= 80 && saved.size <= 180 ? saved.size : 100,
      lineSpacing: bounded(saved.lineSpacing, 1.2, 2.2, defaultSettings.lineSpacing),
      paragraphSpacing: bounded(saved.paragraphSpacing, 0, 2, defaultSettings.paragraphSpacing),
      margins: bounded(saved.margins, 0, 80, defaultSettings.margins),
      pageWidth: saved.pageWidth && ['narrow', 'comfortable', 'wide', 'full'].includes(saved.pageWidth) ? saved.pageWidth : 'full',
      alignment: saved.alignment === 'justify' ? 'justify' : 'left'
    }
  } catch { return defaultSettings }
}

function palette(value: ReadingSettings) {
  if (value.theme !== 'custom') return presets[value.theme]
  return value.themes.find(t => t.id === value.selectedId) ?? value
}

function stylePage(contents: EpubContents, settings: ReadingSettings): void {
  const { paper, ink } = palette(settings)
  const rgb = [1, 3, 5].map(start => parseInt(paper.slice(start, start + 2), 16))
  const dark = rgb[0] * .299 + rgb[1] * .587 + rgb[2] * .114 < 128
  // EPUBs frequently paint individual chapter wrappers as well as the body.
  contents.addStylesheetCss(`html, body { background: ${paper} !important; color: ${ink} !important; }
    :root { --syntax-keyword: ${dark ? '#e3a0ed' : '#9c36b5'}; --syntax-string: ${dark ? '#9ed79a' : '#287b39'};
      --syntax-number: ${dark ? '#f0bb80' : '#b45309'}; --syntax-title: ${dark ? '#96bfff' : '#2464c4'}; }
    body :where(div, section, article, main, p, span, a, blockquote, header, footer, table, td, th, li, pre, h1,h2,h3,h4,h5,h6) {
      background-color: transparent !important; color: ${ink} !important;
    }
    body {
      box-sizing: border-box !important; width: 100% !important;
      max-width: ${{ narrow: '560px', comfortable: '760px', wide: '1040px', full: 'none' }[settings.pageWidth]} !important;
      margin-left: auto !important; margin-right: auto !important;
      padding-left: ${settings.margins}px !important; padding-right: ${settings.margins}px !important;
    }
    body, body :where(p, div, li, blockquote) {
      line-height: ${settings.lineSpacing} !important; text-align: ${settings.alignment} !important;
    }
    body p, body div:not(:has(p, div, section, article, table, ul, ol, h1, h2, h3)) {
      margin-top: 0 !important; margin-bottom: ${settings.paragraphSpacing}em !important;
    }`, 'reader-palette')
}

function applySettings(view: Rendition, value: ReadingSettings): void {
  const colors = palette(value)
  const family = value.font === 'serif' ? 'Georgia, serif' : value.font === 'sans' ? '"Segoe UI", sans-serif'
    : `"${value.font.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/[\r\n\f]/g, ' ')}", serif`
  view.themes.override('font-family', family, true)
  view.themes.override('font-size', `${value.size}%`, true)
  view.themes.override('color', colors.ink, true)
  view.themes.override('background-color', colors.paper, true)
  renderedSections(view).forEach(contents => stylePage(contents, value))
}

function styleShell(settings: ReadingSettings): void {
  const root = document.documentElement
  const { paper, ink } = palette(settings)
  root.style.setProperty('--app', paper)
  root.style.setProperty('--ink', ink)
  if (!new URLSearchParams(window.location.search).has('kind')) {
    void window.library.windowTheme(paper, ink).catch(error => console.error('Could not update the title bar theme', error))
  }
}
styleShell(loadSettings())
window.addEventListener('storage', event => { if (event.key === 'reading-settings') styleShell(loadSettings()) })

function interceptBookLinks(view: Rendition, path: string, reportError: (message: string) => void): void {
  view.hooks.content.register((contents: EpubContents) => {
    contents.document.addEventListener('pointerdown', () => document.dispatchEvent(new Event('book-pointerdown')))
    contents.document.addEventListener('keydown', (event: KeyboardEvent) => {
      if (event.key === 'Escape') document.dispatchEvent(new Event('book-escape'))
    })
    contents.document.addEventListener('click', (event: MouseEvent) => {
      const node = event.target as Element | null
      if (!node || node.nodeType !== 1) return
      const link = node.closest('a[href]')
      if (!link) return
      const href = link.getAttribute('href')?.trim()
      if (!href) return
      event.preventDefault()
      event.stopImmediatePropagation()
      if (bookFormat(path) !== 'EPUB' && /^(https?:|mailto:)/i.test(href)) {
        void window.library.openExternalLink(href).catch(() => reportError('Could not open this link in your browser.'))
        return
      }
      if (/^[a-z][a-z\d+.-]*:/i.test(href) || href.startsWith('//')) {
        reportError('External links are not supported yet.')
        return
      }
      try {
        const section = view.book.spine.get(contents.sectionIndex)
        if (!section) throw new Error('Розділ не знайдено')
        const resolved = new URL(href, `https://epub.invalid/${section.href.replace(/^\//, '')}`)
        const target = `${resolved.pathname.replace(/^\//, '')}${resolved.hash}`
        void window.library.openWindow('link', path, target, '').catch(() => reportError('Could not open this link.'))
      } catch {
        reportError('Could not resolve this link.')
      }
    }, true)
  })
}

function ThemeFields({ settings, change }: { settings: ReadingSettings, change: (next: ReadingSettings) => void }) {
  const [name, setName] = useState('')
  const [group, setGroup] = useState<CustomTheme['group']>('Light')
  const trimmed = name.trim()
  const duplicate = [...Object.values(presets), ...settings.themes].some(t => t.group === group && t.name.toLowerCase() === trimmed.toLowerCase())
  return <><label>Theme
    <select value={settings.selectedId ?? settings.theme} onChange={event => {
      const id = event.target.value
      const selected = settings.themes.find(t => t.id === id)
      change({ ...settings, theme: selected ? 'custom' : id as Theme, selectedId: selected?.id })
    }}>
      {['Light', 'Dark'].map(group => <optgroup key={group} label={`${group} themes`}>
        {Object.entries(presets).filter(([, preset]) => preset.group === group).map(([id, preset]) =>
          <option key={id} value={id}>{preset.name}</option>)}
        {settings.themes.filter(t => t.group === group).map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
      </optgroup>)}
      <option value="custom">Create custom theme…</option>
    </select>
  </label>
    {settings.theme === 'custom' && !settings.selectedId && <>
      <label>Theme name<input type="text" maxLength={80} value={name} onChange={e => setName(e.target.value)} /></label>
      <label>Category<select value={group} onChange={e => setGroup(e.target.value as CustomTheme['group'])}>
        <option>Light</option><option>Dark</option>
      </select></label>
      {(['paper', 'ink'] as const).map(key =>
      <label className="color-setting" key={key}>{key === 'paper' ? 'Background' : 'Reading text'}
        <input type="color" value={settings[key]} onChange={event => change({ ...settings, [key]: event.target.value })} />
      </label>)}
      {duplicate && <p className="muted">This category already has a theme with that name.</p>}
      <button className="primary" disabled={!trimmed || duplicate} onClick={() => {
        const theme: CustomTheme = { id: `user-${crypto.randomUUID()}`, name: trimmed, group, paper: settings.paper, ink: settings.ink }
        change({ ...settings, themes: [...settings.themes, theme], selectedId: theme.id })
        setName('')
      }}>Save theme</button>
    </>}</>
}

function SettingsCloseButton() {
  return <button type="button" className="back settings-close" aria-label="Close settings" title="Close settings" onClick={event => {
    const panel = event.currentTarget.closest('details')
    if (!panel) return
    panel.open = false
    panel.querySelector('summary')?.focus()
  }}><Icon name="close" /></button>
}

function FontOptions({ selected }: { selected: string }) {
  const [fonts, setFonts] = useState<string[]>([])
  const [status, setStatus] = useState('Loading system fonts…')
  useEffect(() => {
    let cancelled = false
    window.library.fonts().then(names => {
      if (!cancelled) { setFonts(names); setStatus('') }
    }).catch(() => { if (!cancelled) setStatus('System fonts unavailable') })
    return () => { cancelled = true }
  }, [])
  return <>
    <option value="serif">Serif</option><option value="sans">Sans serif</option>
    {selected !== 'serif' && selected !== 'sans' && !fonts.includes(selected) && <option value={selected}>{selected}</option>}
    {status && <option disabled>{status}</option>}
    <optgroup label="Windows fonts">
      {fonts.map(font => <option key={font} value={font}>{font}</option>)}
    </optgroup>
  </>
}

function LibrarySettings({ onRestored }: { onRestored: () => void }) {
  const [settings, setSettings] = useState(loadSettings)
  const [error, setError] = useState('')
  return <SettingsPanel className="library-settings">
    <div className="settings-menu"><SettingsCloseButton /><ThemeFields settings={settings} change={next => {
      setSettings(next)
      styleShell(next)
      try { localStorage.setItem('reading-settings', JSON.stringify(next)); setError('') }
      catch { setError('Could not save settings.') }
    }} />{error && <p role="alert">{error}</p>}<BackupControls onRestored={onRestored} /><UpdateControls /><AboutControls /></div>
  </SettingsPanel>
}

const librarySorts = { added: 'Import order', title: 'Title (A–Z)', author: 'Author (A–Z)', recent: 'Last opened', progress: 'Progress (highest first)' } as const
type LibrarySort = keyof typeof librarySorts
function savedNumber(key: string): number {
  try {
    const value = Number(localStorage.getItem(key))
    return Number.isFinite(value) && value >= 0 ? value : 0
  } catch { return 0 }
}

function App({ onRestored }: { onRestored: () => void }): React.JSX.Element {
  const [books, setBooks] = useState<string[]>([])
  const [selected, setSelected] = useState<string | null>(null)
  const [initialHighlight, setInitialHighlight] = useState<string | undefined>()
  const [section, setSection] = useState<'books' | 'notes'>('books')
  const libraryContent = useRef<HTMLElement>(null)
  const libraryScrollTop = useRef(0)
  useLayoutEffect(() => {
    if (!selected && section === 'books' && libraryContent.current) libraryContent.current.scrollTop = libraryScrollTop.current
  }, [selected, section])
  const [error, setError] = useState('')
  const [query, setQuery] = useState('')
  const [statuses, setStatuses] = useState<Record<string, BookStatus>>({})
  const [statusFilter, setStatusFilter] = useState('all')
  const [favoritesOnly, setFavoritesOnly] = useState(false)
  const [libraryView, setLibraryView] = useState<'cards' | 'list'>(() => {
    try { return localStorage.getItem('library-view') === 'list' ? 'list' : 'cards' }
    catch { return 'cards' }
  })
  const statusFor = (path: string) => statuses[path] || loadBookStatus(path)
  function updateStatus(path: string, next: BookStatus): void {
    try {
      saveBookStatus(path, next)
      setStatuses(current => ({ ...current, [path]: next }))
      setError('')
    } catch { setError('Could not save the book status. Please try again.') }
  }
  const [sort, setSort] = useState<LibrarySort>(() => {
    try {
      const saved = localStorage.getItem('library-sort') || ''
      return Object.hasOwn(librarySorts, saved) ? saved as LibrarySort : 'added'
    } catch { return 'added' }
  })
  const [metadata, setMetadata] = useState<Record<string, { title: string, author: string }>>({})
  const reportMetadata = useCallback((path: string, title: string, author: string) => {
    setMetadata(current => current[path]?.title === title && current[path]?.author === author
      ? current : { ...current, [path]: { title, author } })
  }, [])
  const normalize = (value: string) => value.normalize('NFKC').toLocaleLowerCase().replace(/\s+/g, ' ').trim()
  const words = normalize(query).split(' ').filter(Boolean)
  const matches = (path: string) => {
    const item = metadata[path]
    const text = normalize(`${item?.title || filename(path)} ${item?.author || ''}`)
    const status = statusFor(path)
    return words.every(word => text.includes(word)) &&
      (statusFilter === 'all' || status.reading === statusFilter) &&
      (!favoritesOnly || status.favorite)
  }
  const visibleCount = books.filter(matches).length
  const pendingMetadata = books.some(path => !metadata[path])
  const collator = new Intl.Collator('uk', { sensitivity: 'base', numeric: true })
  const readingData = new Map(books.map(path => [path, {
    recent: savedNumber(`last-opened:${path}`), progress: Math.min(100, savedNumber(`progress:${path}`))
  }]))
  const sortedBooks = [...books].sort((a, b) => {
    if (sort === 'title') return collator.compare(metadata[a]?.title || filename(a), metadata[b]?.title || filename(b))
    if (sort === 'author') {
      const first = metadata[a]?.author || ''
      const second = metadata[b]?.author || ''
      if (!first || !second) return first ? -1 : second ? 1 : 0
      return collator.compare(first, second) || collator.compare(metadata[a]?.title || filename(a), metadata[b]?.title || filename(b))
    }
    if (sort === 'recent' || sort === 'progress') return readingData.get(b)![sort] - readingData.get(a)![sort]
    return 0
  })
  const continuingBooks = books.filter(path => statusFor(path).reading === 'reading')
    .sort((a, b) => readingData.get(b)!.recent - readingData.get(a)!.recent).slice(0, 2)

  function openBook(path: string, highlight?: string): void {
    if (section === 'books') libraryScrollTop.current = libraryContent.current?.scrollTop || 0
    try { localStorage.setItem(`last-opened:${path}`, String(Date.now())) }
    catch { setError('Could not save the last opened date.') }
    setInitialHighlight(highlight)
    setSelected(path)
  }

  useEffect(() => {
    window.library.list().then(setBooks).catch(() => setError('Could not load your library.'))
  }, [])

  async function addBooks(): Promise<void> {
    try {
      setError('')
      setBooks(await window.library.add())
    } catch {
      setError('Could not import books. Please try again.')
    }
  }

  return (
    <>
    {selected && (bookFormat(selected) === 'PDF'
      ? <PdfReader key={selected} path={selected} initialHighlight={initialHighlight}
        backLabel={section === 'notes' ? 'Notes & Highlights' : 'Library'} onBack={() => setSelected(null)} />
      : <Reader key={selected} path={selected} initialHighlight={initialHighlight}
        backLabel={section === 'notes' ? 'Notes & Highlights' : 'Library'} onBack={() => setSelected(null)} />)}
    <main className="app library-shell" hidden={!!selected}>
      <aside className="library-sidebar">
        <div className="brand"><span className="brand-mark">✦</span><span>LUMINARE<small>READER</small></span></div>
        <p className="nav-label">LIBRARY</p>
        <button className={`library-nav${section === 'books' && statusFilter === 'all' && !favoritesOnly ? ' nav-selected' : ''}`} aria-label="All Books"
          onClick={() => { setSection('books'); setStatusFilter('all'); setFavoritesOnly(false); setQuery('') }}>
          <Icon name="contents" /><span className="nav-text">All Books</span><span className="nav-count">{books.length}</span></button>
        <button className={`library-nav${section === 'books' && statusFilter === 'reading' && !favoritesOnly ? ' nav-selected' : ''}`}
          aria-label="Reading" onClick={() => { setSection('books'); setStatusFilter('reading'); setFavoritesOnly(false); setQuery('') }}>
          <span aria-hidden="true">▤</span><span className="nav-text">Reading</span></button>
        <button className={`library-nav${section === 'books' && favoritesOnly ? ' nav-selected' : ''}`}
          aria-label="Favorites" onClick={() => { setSection('books'); setStatusFilter('all'); setFavoritesOnly(true); setQuery('') }}>
          <span aria-hidden="true">☆</span><span className="nav-text">Favorites</span></button>
        <div className="library-nav-divider" />
        <button className={`library-nav${section === 'notes' ? ' nav-selected' : ''}`} aria-label="Notes and highlights"
          aria-current={section === 'notes' ? 'page' : undefined} onClick={() => {
            if (section === 'books') libraryScrollTop.current = libraryContent.current?.scrollTop || 0
            setSection('notes')
          }}><Icon name="notes" /><span className="nav-text">Notes &amp; Highlights</span></button>
        {!selected && <LibrarySettings onRestored={onRestored} />}
      </aside>
      <div className="library-main">
        <section className="content library-content" ref={libraryContent} hidden={section !== 'books'}>
            <header className="library-actions">
            <h1>Library</h1>
            <div className="library-search">
            <label className="sr-only" htmlFor="library-search">Search your library</label>
            <input id="library-search" type="search" placeholder="Search by title or author…" value={query}
              onChange={event => setQuery(event.target.value)} onKeyDown={event => {
                if (event.key === 'Escape') setQuery('')
              }} />
            {query && <button className="back" aria-label="Clear library search" onClick={() => {
              setQuery('')
              document.getElementById('library-search')?.focus()
            }}><Icon name="close" /></button>}
          </div>
            <button className="primary" onClick={() => void addBooks()}>＋ Import books</button>
            </header>
          {continuingBooks.length > 0 && <section className="continue-reading" aria-labelledby="continue-heading">
            <h2 id="continue-heading">Continue reading</h2>
            <div className="continue-grid">{continuingBooks.map(path =>
              <BookCard key={path} path={path} hidden={false} onMetadata={reportMetadata}
                cachedMetadata={metadata[path]} progress={readingData.get(path)!.progress}
                status={statusFor(path)} onStatusChange={next => updateStatus(path, next)}
                onOpen={() => openBook(path)} onRemoved={() => setBooks(current => current.filter(book => book !== path))} />
            )}</div>
          </section>}
          {books.length > 0 && <div className="library-toolbar library-controls">
            <div className="collection-title"><h2>{words.length ? 'Search results' : 'All books'}</h2>
              <span role="status">{words.length || statusFilter !== 'all' || favoritesOnly ? `${visibleCount} of ${books.length} books` : `${books.length} ${books.length === 1 ? 'book' : 'books'}`}{pendingMetadata ? ' · Loading…' : ''}</span>
            </div>
            <label className="library-sort library-sort-order">Sort by
              <select aria-label="Sort books" value={sort} onChange={event => {
                const next = event.target.value as LibrarySort
                setSort(next)
                try { localStorage.setItem('library-sort', next) }
                catch { setError('Could not save the sort order.') }
              }}>
                {Object.entries(librarySorts).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </select>
            </label>
            <label className="library-sort library-status-filter">Status
              <select aria-label="Filter by reading status" value={statusFilter} onChange={event => setStatusFilter(event.target.value)}>
                <option value="all">All statuses</option>
                {Object.entries(readingStatuses).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </select>
            </label>
            <label className="library-favorites"><input type="checkbox" checked={favoritesOnly}
              onChange={event => setFavoritesOnly(event.target.checked)} /><span aria-hidden="true">☆</span> Favorites only</label>
            <div className="library-view-toggle" role="group" aria-label="Library view">
              {(['cards', 'list'] as const).map(value => <button key={value}
                aria-label={value === 'cards' ? 'Cards' : 'List'} title={value === 'cards' ? 'Cards' : 'List'}
                aria-pressed={libraryView === value} onClick={() => {
                  setLibraryView(value)
                  try { localStorage.setItem('library-view', value) }
                  catch { setError('Could not save the library view.') }
                }}>
                <svg aria-hidden="true" viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.5">
                  {value === 'cards' ? <><rect x="2" y="2" width="6" height="6" rx="1" /><rect x="12" y="2" width="6" height="6" rx="1" /><rect x="2" y="12" width="6" height="6" rx="1" /><rect x="12" y="12" width="6" height="6" rx="1" /></>
                    : <><path d="M7 4h11M7 10h11M7 16h11M2 4h2M2 10h2M2 16h2" /></>}
                </svg>
              </button>)}
            </div>
          </div>}
        {error && <p className="error" role="alert">{error}</p>}
        {books.length === 0 ? (
          <div className="empty">
            <div className="book-icon" aria-hidden="true">▤</div>
            <h2>Your library starts here</h2>
            <p>Import an EPUB, Markdown, FB2 or PDF book to start reading.</p>
            <button className="primary" onClick={() => void addBooks()}>＋ Import Books</button>
          </div>
        ) : (
          <>
            <div className={`book-grid${libraryView === 'list' ? ' book-list' : ''}`}>{sortedBooks.map((path) =>
                <BookCard key={path} path={path} hidden={!matches(path)} onMetadata={reportMetadata}
                  cachedMetadata={metadata[path]} progress={readingData.get(path)!.progress}
                  status={statusFor(path)} onStatusChange={next => updateStatus(path, next)}
                 onOpen={() => openBook(path)} onRemoved={() => setBooks(current => current.filter(book => book !== path))} />
            )}</div>
            {visibleCount === 0 && !pendingMetadata && <div className="empty">
              <h2>No books found</h2><p>Try another title, author or filter.</p>
              <button className="back" onClick={() => { setQuery(''); setStatusFilter('all'); setFavoritesOnly(false) }}>Clear search and filters</button>
            </div>}</>
        )}
        </section>
        {section === 'notes' && <NotesCollection books={books} metadata={metadata} active={!selected} onOpenHighlight={openBook} />}
        <footer className="library-status"><span><span className="offline-dot" /> Local library</span><span>EPUB · Markdown · FB2 · PDF</span></footer>
      </div>
    </main>
    </>
  )
}

function BookCard({ path, hidden, onMetadata, onOpen, onRemoved, status, onStatusChange, cachedMetadata, progress }: {
  path: string, hidden: boolean, onMetadata: (path: string, title: string, author: string) => void,
  onOpen: () => void, onRemoved: () => void
  status: BookStatus, onStatusChange: (next: BookStatus) => void
  cachedMetadata?: { title: string, author: string }, progress: number
}): React.JSX.Element {
  const [cover, setCover] = useState<string | null>(null)
  const [originalTitle, setTitle] = useState(filename(path))
  const [originalAuthor, setAuthor] = useState('')
  const [override, setOverride] = useState(() => loadMetadataOverride(path))
  const [detailsOpen, setDetailsOpen] = useState(false)
  const [metadataReady, setMetadataReady] = useState(false)
  // Reuse resolved text while EPUB reloads so list rows keep their height on return.
  const title = override?.title ?? (!metadataReady ? cachedMetadata?.title : undefined) ?? originalTitle
  const author = override?.author ?? (!metadataReady ? cachedMetadata?.author : undefined) ?? originalAuthor
  useEffect(() => {
    if (metadataReady) onMetadata(path, title, author)
  }, [path, title, author, metadataReady, onMetadata])
  const [error, setError] = useState('')
  const manualCover = useRef(false)
  useEffect(() => {
    let cancelled = false
    let book: Book | undefined
    let finished = false
    let metadataLoaded = false
    async function load(): Promise<void> {
      try {
        const custom = await window.library.getCover(path).catch(() => null)
        if (custom && !cancelled && !manualCover.current) setCover(custom)
        if (bookFormat(path) === 'PDF') {
          const metadata = await pdfMetadata(path)
          if (!cancelled) {
            setTitle(metadata.title || filename(path))
            setAuthor(metadata.author)
            setMetadataReady(true)
          }
          return
        }
        const data = await readBookSource(path, false)
        if (cancelled) return
        book = ePub(data.buffer as ArrayBuffer)
        await book.ready
        const metadata = await book.loaded.metadata
        if (!cancelled) {
          setTitle(metadata.title || filename(path))
          setAuthor(metadata.creator || '')
          setMetadataReady(true)
          metadataLoaded = true
        }
        if (!custom) {
          const url = await book.coverUrl()
          if (url && !cancelled) {
            const blob = await (await fetch(url)).blob()
            const reader = new FileReader()
            reader.onload = () => { if (!cancelled && !manualCover.current && typeof reader.result === 'string') setCover(reader.result) }
            reader.readAsDataURL(blob)
          }
        }
      } catch {
        if (!cancelled && !metadataLoaded) setMetadataReady(true)
      }
      finally {
        finished = true
        if (cancelled) book?.destroy()
      }
    }
    void load()
    return () => { cancelled = true; if (finished) book?.destroy() }
  }, [path, onMetadata])

  async function chooseCover(): Promise<void> {
    try {
      setError('')
      const selected = await window.library.chooseCover(path)
      if (selected) { manualCover.current = true; setCover(selected) }
    } catch {
      setError('Could not save the cover. Choose a PNG, JPG or WebP under 10 MB.')
    }
  }

  async function showMenu(): Promise<void> {
    try {
      const action = await window.library.bookMenu(path, !!cover, status.reading, status.favorite)
      if (action === 'unread' || action === 'reading' || action === 'finished') onStatusChange({ ...status, reading: action })
      if (action === 'favorite') onStatusChange({ ...status, favorite: !status.favorite })
      if (action === 'open') onOpen()
      if (action === 'details') setDetailsOpen(true)
      if (action === 'cover') await chooseCover()
      if (action === 'removed') onRemoved()
    } catch { setError('Could not complete the library action.') }
  }

  return <article className="book-card" data-reading-status={status.reading} hidden={hidden} onContextMenu={event => { event.preventDefault(); void showMenu() }}>
    {status.favorite && <span className="book-favorite-badge" role="img" aria-label="Favorite" title="Favorite">★</span>}
    <button className="book-menu-trigger" aria-label={`Book actions: ${title}`} aria-haspopup="menu"
      title="Book actions" onClick={() => void showMenu()}><span aria-hidden="true">⋯</span></button>
    <button className="book-open" onClick={onOpen} aria-label={`Open: ${title}`}>
      <span className="book-cover">{cover ? <img src={cover} alt="" /> : <span className="cover-placeholder" aria-hidden="true"><span>✦</span>{title}</span>}</span>
      <strong title={title}>{title}</strong><span className="book-format">{author || 'Unknown author'}</span>
    </button>
    <span className="book-file-format">{bookFormat(path)}</span>
    <span className={`book-reading-label status-${status.reading}`}>{readingStatuses[status.reading]}<span>{Math.round(progress)}%</span></span>
    <progress className="book-progress" value={progress} max={100} aria-label="Reading progress" title={`${Math.round(progress)}% read`} />
    {error && <p className="error" role="alert">{error}</p>}
    {detailsOpen && <BookDetails path={path} metadata={{ title, author }}
      original={{ title: originalTitle, author: originalAuthor }} cover={cover} status={status} progress={progress}
      onSave={setOverride} onClose={() => setDetailsOpen(false)} />}
  </article>
}

function Contents({ items, onSelect, active, noted }: { items: NavItem[], onSelect: (href: string) => void, active: string, noted: Set<string> }): React.JSX.Element {
  return <ul className="toc">{items.map((item, index) =>
    <li key={`${item.href}-${index}`}>
      <button className={active === item.href ? 'active' : ''} aria-current={active === item.href ? 'location' : undefined} onClick={() => onSelect(item.href)}>
        <span>{item.label.trim() || 'Untitled'}</span>
        {noted.has(item.href) && <span className="note-marker" title="Has a note" aria-label="Has a note">●</span>}
      </button>
      {!!item.subitems?.length && <Contents items={item.subitems} onSelect={onSelect} active={active} noted={noted} />}
    </li>
  )}</ul>
}

function renderedSections(view: Rendition): EpubContents[] {
  // epub.js types declare one Contents; its continuous manager returns an array.
  const contents = view.getContents()
  return Array.isArray(contents) ? contents : [contents]
}

function textBoundaryRange(source: Range): Range {
  const range = source.cloneRange()
  // CFI offsets are character offsets; DOM element offsets count child nodes.
  if (range.startContainer.nodeType === Node.TEXT_NODE && range.endContainer.nodeType === Node.TEXT_NODE) return range
  const doc = range.startContainer.ownerDocument
  if (!doc) return range
  const walker = doc.createTreeWalker(range.commonAncestorContainer, NodeFilter.SHOW_TEXT)
  const nodes: Text[] = []
  let node: Node | null
  while ((node = walker.nextNode())) {
    if (node.textContent?.length && source.intersectsNode(node)) nodes.push(node as Text)
  }
  if (nodes.length) {
    if (range.startContainer.nodeType !== Node.TEXT_NODE) range.setStart(nodes[0], 0)
    if (range.endContainer.nodeType !== Node.TEXT_NODE) range.setEnd(nodes[nodes.length - 1], nodes[nodes.length - 1].length)
  }
  return range
}

function headingTarget(doc: Document, href: string): Element | null {
  const fragment = href.split('#')[1]
  if (!fragment) return doc.body
  let id = fragment
  try { id = decodeURIComponent(fragment) } catch { /* Literal percent in an EPUB ID. */ }
  const anchor = doc.getElementById(id) || doc.getElementsByName(id)[0]
  if (!anchor) return null
  // EPUBs can mark the heading with an empty span before it, or wrap the
  // entire chapter in an inline anchor. Use the visible heading in both cases.
  if (anchor.matches('span, a')) return anchor.firstElementChild || (anchor.textContent?.trim() ? anchor : anchor.nextElementSibling) || anchor
  return anchor
}

function Reader({ path, onBack, initialHighlight, backLabel = 'Library' }: {
  path: string, onBack: () => void, initialHighlight?: string, backLabel?: string
}): React.JSX.Element {
  const element = useRef<HTMLDivElement>(null)
  const contentsPanel = useRef<HTMLDivElement>(null)
  const contentsButton = useRef<HTMLButtonElement>(null)
  const rendition = useRef<Rendition | null>(null)
  const layout = useRef<HTMLDivElement>(null)
  const openNoteRef = useRef<() => void>(() => {})
  const openSearchRef = useRef<() => void>(() => {})
  const [searchOpen, setSearchOpen] = useState(false)
  const searchButton = useRef<HTMLButtonElement>(null)
  const [toc, setToc] = useState<NavItem[]>([])
  const [title, setTitle] = useState(filename(path))
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)
  const [active, setActive] = useState('')
  const [chapter, setChapter] = useState('')
  const [percent, setPercent] = useState<number | null>(null)
  useEffect(() => {
    if (percent !== null) {
      try { localStorage.setItem(`progress:${path}`, String(percent)) } catch { /* Position is saved independently. */ }
    }
  }, [path, percent])
  const [settings, setSettings] = useState(loadSettings)
  const settingsRef = useRef(settings)
  const [storageError, setStorageError] = useState('')
  const [noted, setNoted] = useState<Set<string>>(() => new Set())
  const [sidebarWidth, setSidebarWidth] = useState(265)
  const [tocOpen, setTocOpen] = useState(true)
  openSearchRef.current = () => {
    const panel = document.querySelector<HTMLDetailsElement>('.reading-settings-panel')
    if (panel) panel.open = false
    setSearchOpen(true)
    requestAnimationFrame(() => document.getElementById('book-search-query')?.focus())
  }

  openNoteRef.current = () => {
    if (!active) {
      setError('Select a chapter in the table of contents first.')
      return
    }
    void window.library.openWindow('note', path, active, chapter).catch(() => setError('Could not open this note.'))
  }

  useEffect(() => {
    function onKey(event: KeyboardEvent): void {
      if (event.ctrlKey && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'f') {
        event.preventDefault()
        openSearchRef.current()
      }
      if (event.ctrlKey && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'n') {
        event.preventDefault()
        openNoteRef.current()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  function resizeSidebar(width: number): void {
    const available = layout.current?.clientWidth ?? window.innerWidth
    setSidebarWidth(Math.max(180, Math.min(width, Math.max(180, available - 320))))
  }

  useEffect(() => {
    function refreshNotes(): void {
      try {
        const found = new Set<string>()
        for (let i = 0; i < localStorage.length; i++) {
          const key = localStorage.key(i)
          if (!key) continue
          try {
            const parts: unknown = JSON.parse(key)
            if (Array.isArray(parts) && parts.length === 3 && parts[0] === 'note' && parts[1] === path &&
                typeof parts[2] === 'string' && localStorage.getItem(key)?.trim()) found.add(parts[2])
          } catch { /* Інший ключ локального сховища. */ }
        }
        setNoted(found)
      } catch {
        setStorageError('Could not check saved notes.')
      }
    }
    refreshNotes()
    window.addEventListener('storage', refreshNotes)
    window.addEventListener('focus', refreshNotes)
    return () => {
      window.removeEventListener('storage', refreshNotes)
      window.removeEventListener('focus', refreshNotes)
    }
  }, [path])

  useEffect(() => {
    contentsPanel.current?.querySelector<HTMLElement>('.toc button.active')?.scrollIntoView({ block: 'nearest' })
  }, [active, toc])

  function changeSettings(next: ReadingSettings): void {
    settingsRef.current = next
    setSettings(next)
    styleShell(next)
    if (rendition.current) applySettings(rendition.current, next)
    try {
      localStorage.setItem('reading-settings', JSON.stringify(next))
      setStorageError('')
    } catch {
      setStorageError('Could not save reading settings on this computer.')
    }
  }

  useEffect(() => {
    let book: Book | undefined
    let cancelled = false
    let finished = false
    let indexBook: Book | undefined
    let lastLocation: Location | null = null
    let sectionCount = 0
    let progressIndexed = false
    const chapters = new Map<number, NavItem[]>()
    function syncChapter(): void {
      const view = rendition.current
      const viewport = element.current?.querySelector('.epub-container')
      if (!view || !viewport || cancelled) return
      const readingLine = viewport.getBoundingClientRect().top + 12
      let match: NavItem | undefined
      for (const contents of renderedSections(view)) {
        const frame = contents.document.defaultView?.frameElement
        if (!frame) continue
        const bounds = frame.getBoundingClientRect()
        if (bounds.height <= 0 || bounds.bottom <= readingLine || bounds.top > readingLine + 1) continue
        for (const [index, items] of chapters) {
          if (index < contents.sectionIndex) match = items.at(-1)
          if (index !== contents.sectionIndex) continue
          for (const item of items) {
            const target = headingTarget(contents.document, item.href)
            if (target && bounds.top + target.getBoundingClientRect().top <= readingLine) match = item
          }
          break
        }
        break
      }
      setActive(match?.href || '')
      setChapter(match?.label.trim() || '')
    }
    function update(location: Location): void {
      if (!book || cancelled || !location.start?.cfi) return
      lastLocation = location
      syncChapter()
      if (progressIndexed && indexBook?.locations.length()) {
        setPercent(Math.round(indexBook.locations.percentageFromCfi(location.start.cfi) * 100))
      } else if (sectionCount) {
        const page = location.start.displayed
        const fraction = page?.total ? (page.page - 1) / page.total : 0
        setPercent(Math.round(100 * (location.start.index + fraction) / sectionCount))
      }
      try { localStorage.setItem(`position:${path}`, location.start.cfi) } catch { /* сховище недоступне */ }
    }
    async function open(): Promise<void> {
      try {
        const data = await readBookSource(path)
        if (cancelled || !element.current) return
        book = ePub(data.buffer as ArrayBuffer)
        await book.ready
        if (cancelled || !element.current) return
        const metadata = await book.loaded.metadata
        setTitle(loadMetadataOverride(path)?.title || metadata.title || filename(path))
        const tree = book.navigation?.toc || []
        book.spine.each(() => { sectionCount++ })
        setToc(tree)
        const entries: NavItem[] = []
        const flatten = (items: NavItem[]): void => items.forEach((item) => { entries.push(item); flatten(item.subitems || []) })
        flatten(tree)
        for (const item of entries) {
          const section = book.section(item.href)
          if (!section) continue
          const items = chapters.get(section.index) || []
          items.push(item)
          chapters.set(section.index, items)
        }
        const view = book.renderTo(element.current, {
          width: '100%', height: '100%', flow: 'scrolled-doc', manager: 'continuous',
          allowScriptedContent: false
        })
        rendition.current = view
        applySettings(view, settingsRef.current)
        interceptBookLinks(view, path, setError)
        const mark = (cfi: string): void => view.annotations.highlight(cfi, {}, undefined, 'reader-highlight', { fill: '#efb83e', 'fill-opacity': '0.42' })
        try { readHighlights(path).forEach(item => mark(item.cfi)) }
        catch { setStorageError('Could not restore all highlights.') }
        view.hooks.content.register((contents: EpubContents) => {
          stylePage(contents, settingsRef.current)
          contents.document.addEventListener('contextmenu', async event => {
            event.preventDefault()
            try {
              const selection = contents.window.getSelection()
              const text = selection?.toString() || ''
              const cfi = text.trim() && selection?.rangeCount ? contents.cfiFromRange(textBoundaryRange(selection.getRangeAt(0))) : ''
              const action = await window.library.readingMenu(text)
              if (cancelled) return
              if (action === 'note') openNoteRef.current()
              if (action === 'highlight' && cfi) {
                const key = highlightKey(path, cfi)
                if (localStorage.getItem(key) === null) mark(cfi)
                localStorage.setItem(key, text)
              }
            } catch { setError('Could not complete the reading action.') }
          })
          contents.document.addEventListener('keydown', (event: KeyboardEvent) => {
            if (event.ctrlKey && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'f') {
              event.preventDefault()
              openSearchRef.current()
            }
            if (event.ctrlKey && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'n') {
              event.preventDefault()
              openNoteRef.current()
            }
          })
        })
        view.on('relocated', update)
        let position: string | null = null
        try { position = localStorage.getItem(`position:${path}`) } catch { /* відкрити початок */ }
        try { await view.display(position || undefined) }
        catch { await view.display() }
        if (!cancelled && initialHighlight) await navigateSearch(initialHighlight, 'Could not open this highlight. The saved passage may no longer match this book.')
        if (!cancelled) setLoading(false)
        if (cancelled) return
        indexBook = ePub(data.buffer as ArrayBuffer)
        await indexBook.ready
        if (cancelled) return
        if (lastLocation) update(lastLocation)
        try {
          await indexBook.locations.generate(1600)
          progressIndexed = true
          if (!cancelled && lastLocation) update(lastLocation)
        } catch { /* Книга залишається доступною без підрахунку прогресу. */ }
      } catch {
        if (!cancelled) {
          setError('Could not open this book. Check that the file exists and is a valid EPUB, UTF-8 Markdown, FB2 or FB2 ZIP containing one book.')
          setLoading(false)
        }
      } finally {
        finished = true
        if (cancelled) { book?.destroy(); indexBook?.destroy() }
      }
    }
    void open()
    return () => {
      cancelled = true
      rendition.current = null
      if (finished) { book?.destroy(); indexBook?.destroy() }
    }
  }, [path, initialHighlight])

  const navigation = useRef(0)
  const [returnPositions, setReturnPositions] = useState<{ cfi: string, offset: number }[]>([])
  const [returning, setReturning] = useState(false)
  useEffect(() => { setReturnPositions([]) }, [path])

  async function capturePosition(view: Rendition): Promise<{ cfi: string, offset: number } | null> {
    try {
      // epub.js returns a Location here; its declaration describes one endpoint instead.
      const location = await view.currentLocation() as unknown as Location
      const cfi = location?.start?.cfi
      if (!cfi) return null
      const range = view.getRange(cfi)
      const frame = range.startContainer.ownerDocument?.defaultView?.frameElement
      const viewport = element.current?.querySelector('.epub-container')
      if (!frame || !viewport) return null
      return { cfi, offset: frame.getBoundingClientRect().top + range.getBoundingClientRect().top - viewport.getBoundingClientRect().top }
    } catch { return null }
  }

  function rememberPosition(position: { cfi: string, offset: number } | null): void {
    if (!position) return
    setReturnPositions(history => {
      const last = history.at(-1)
      if (last?.cfi === position.cfi && Math.abs(last.offset - position.offset) < 2) return history
      return [...history.slice(-29), position]
    })
  }

  async function returnToText(): Promise<void> {
    const view = rendition.current
    const position = returnPositions.at(-1)
    if (!view || !position || returning) return
    const request = ++navigation.current
    setReturning(true)
    try {
      await view.display(position.cfi)
      await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
      if (request !== navigation.current || view !== rendition.current) return
      const range = view.getRange(position.cfi)
      const frame = range.startContainer.ownerDocument?.defaultView?.frameElement
      const viewport = element.current?.querySelector('.epub-container')
      if (!frame || !viewport) throw new Error('Missing previous position')
      renderedSections(view).forEach(contents => contents.window.getSelection()?.removeAllRanges())
      viewport.scrollTop += frame.getBoundingClientRect().top + range.getBoundingClientRect().top - viewport.getBoundingClientRect().top - position.offset
      view.reportLocation()
      setReturnPositions(history => history.slice(0, -1))
      setSearchOpen(false)
    } catch {
      if (request === navigation.current && view === rendition.current) setError('Could not return to the previous reading position. Try again.')
    } finally {
      setReturning(false)
    }
  }

  async function navigateSearch(cfi: string, failureMessage = 'Could not open this search result.'): Promise<void> {
    const view = rendition.current
    if (!view) return
    const request = ++navigation.current
    try {
      const previous = await capturePosition(view)
      if (request !== navigation.current || view !== rendition.current) return
      await view.display(cfi)
      await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
      if (request !== navigation.current || view !== rendition.current) return
      const range = view.getRange(cfi)
      const doc = range.startContainer.ownerDocument
      const frame = doc?.defaultView?.frameElement
      const viewport = element.current?.querySelector('.epub-container')
      if (!frame || !viewport) throw new Error('Missing search result')
      viewport.scrollTop += frame.getBoundingClientRect().top + range.getBoundingClientRect().top - viewport.getBoundingClientRect().top - 24
      const selection = doc?.defaultView?.getSelection()
      selection?.removeAllRanges()
      selection?.addRange(range)
      view.reportLocation()
      rememberPosition(previous)
    } catch {
      if (request === navigation.current && view === rendition.current) setError(failureMessage)
    }
  }
  async function navigate(href: string): Promise<void> {
    const view = rendition.current
    if (!view) return
    const request = ++navigation.current
    try {
      const previous = await capturePosition(view)
      if (request !== navigation.current || view !== rendition.current) return
      await view.display(href)
      if (request !== navigation.current || view !== rendition.current) return
      const section = view.book.section(href)
      const contents = renderedSections(view).find(item => item.sectionIndex === section.index)
      const frame = contents?.document.defaultView?.frameElement
      const viewport = element.current?.querySelector('.epub-container')
      const target = contents && headingTarget(contents.document, href)
      if (!target || !frame || !viewport) throw new Error('Missing heading')
      viewport.scrollTop += frame.getBoundingClientRect().top + target.getBoundingClientRect().top - viewport.getBoundingClientRect().top - 4
      await view.reportLocation()
      rememberPosition(previous)
    } catch {
      if (request === navigation.current && view === rendition.current) setError('Could not open this chapter.')
    }
  }

  return <main className={`reader theme-${settings.theme}`}>
    <header className="reader-header">
      <button className="back" onClick={onBack}>← <span>{backLabel}</span></button>
      <strong>{title}</strong>
      <div className="reader-actions">
        <button className="back" ref={contentsButton} onClick={() => setTocOpen(!tocOpen)} aria-expanded={tocOpen}><Icon name="contents" /> <span>Contents</span></button>
        <button className="back" ref={searchButton} title="Ctrl+F" aria-expanded={searchOpen} onClick={() => {
          if (searchOpen) setSearchOpen(false)
          else openSearchRef.current()
        }}><Icon name="search" /> Search</button>
        <button className="back" onClick={() => void window.library.openWindow('highlights', path, 'all', title).catch(() => setError('Could not open highlights.'))}><Icon name="highlights" /> Highlights</button>
        <button className="back" onClick={() => openNoteRef.current()} title="Ctrl+N"><Icon name="notes" /> Notes <kbd>Ctrl+N</kbd></button>
        <SettingsPanel className="reading-settings-panel" onOpen={() => setSearchOpen(false)}>
          <div className="settings-menu">
            <div className="settings-heading"><h2>Reading settings</h2><SettingsCloseButton /></div>
            <ThemeFields settings={settings} change={changeSettings} />
            <label>Font family
              <select value={settings.font} onChange={(event) => changeSettings({ ...settingsRef.current, font: event.target.value as Font })}>
                <FontOptions selected={settings.font} />
              </select>
            </label>
            <label>Font size: {settings.size}%
              <input type="range" min="80" max="180" step="10" value={settings.size} onChange={(event) => changeSettings({ ...settingsRef.current, size: Number(event.target.value) })} />
            </label>
            <label>Line spacing: {settings.lineSpacing.toFixed(1)}
              <input type="range" min="1.2" max="2.2" step="0.1" value={settings.lineSpacing}
                onChange={event => changeSettings({ ...settingsRef.current, lineSpacing: Number(event.target.value) })} />
            </label>
            <label>Paragraph spacing: {settings.paragraphSpacing.toFixed(1)} em
              <input type="range" min="0" max="2" step="0.1" value={settings.paragraphSpacing}
                onChange={event => changeSettings({ ...settingsRef.current, paragraphSpacing: Number(event.target.value) })} />
            </label>
            <h3>Layout</h3>
            <label>Page width
              <select aria-label="Page width" value={settings.pageWidth} onChange={event => changeSettings({ ...settingsRef.current, pageWidth: event.target.value as ReadingSettings['pageWidth'] })}>
                <option value="narrow">Narrow</option><option value="comfortable">Comfortable</option>
                <option value="wide">Wide</option><option value="full">Full width</option>
              </select>
            </label>
            <label>Page margins: {settings.margins} px
              <input type="range" min="0" max="80" step="4" value={settings.margins}
                onChange={event => changeSettings({ ...settingsRef.current, margins: Number(event.target.value) })} />
            </label>
            <label>Text alignment
              <select aria-label="Text alignment" value={settings.alignment} onChange={event => changeSettings({ ...settingsRef.current, alignment: event.target.value as ReadingSettings['alignment'] })}>
                <option value="left">Left</option><option value="justify">Justified</option>
              </select>
            </label>
            <p className="muted">Changes apply immediately to the book and are saved automatically.</p>
            <button className="back" onClick={() => changeSettings({ ...defaultSettings, themes: settingsRef.current.themes })}>Reset reading settings</button>
          </div>
        </SettingsPanel>
      </div>
    </header>
    {searchOpen && <BookSearch path={path} trigger={searchButton} onNavigate={navigateSearch} onClose={(restore = true) => {
      setSearchOpen(false)
      if (restore) searchButton.current?.focus()
    }} />}
    <div className="reader-layout" ref={layout}>
      {tocOpen && <aside className="sidebar" style={{ width: sidebarWidth }} onKeyDown={event => {
        if (event.key === 'Escape') {
          event.preventDefault()
          setTocOpen(false)
          contentsButton.current?.focus()
        }
      }}>
        <div className="settings-heading"><p className="eyebrow">TABLE OF CONTENTS</p>
          <button className="back settings-close" aria-label="Close contents" onClick={() => {
            setTocOpen(false)
            contentsButton.current?.focus()
          }}><Icon name="close" /></button></div>
        <div className="toc-panel" ref={contentsPanel}>
          {toc.length ? <Contents items={toc} onSelect={navigate} active={active} noted={noted} /> : <p className="muted">Table of contents unavailable or loading.</p>}
        </div>
      </aside>}
      {tocOpen && <div className="sidebar-resizer" role="separator" aria-label="Resize table of contents" aria-orientation="vertical"
        aria-valuemin={180} aria-valuemax={Math.max(180, (layout.current?.clientWidth ?? 800) - 320)} aria-valuenow={sidebarWidth}
        tabIndex={0}
        onPointerDown={(event) => { if (event.button === 0) event.currentTarget.setPointerCapture(event.pointerId) }}
        onPointerMove={(event) => {
          if (event.currentTarget.hasPointerCapture(event.pointerId)) resizeSidebar(event.clientX - (layout.current?.getBoundingClientRect().left ?? 0))
        }}
        onKeyDown={(event) => {
          if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
            event.preventDefault()
            resizeSidebar(sidebarWidth + (event.key === 'ArrowLeft' ? -20 : 20))
          }
        }} />}
      <section className="reading-area" style={{ background: palette(settings).paper, color: palette(settings).ink }}>
        {error && <p className="error" role="alert">{error}</p>}
        {storageError && <p className="error" role="alert">{storageError}</p>}
        {loading && <p className="muted">Opening your book…</p>}
        <div className="pages" ref={element} />
        <div className="reading-status"><span>{chapter || 'Reading'}</span>
          {returnPositions.length > 0 && <button className="back return-to-text" disabled={returning} onClick={() => void returnToText()}
            title="Return to the position before the last chapter or search jump">← Back to text</button>}
          <span>{percent === null ? 'Calculating progress…' : `${percent}% read`}</span></div>
      </section>
    </div>
  </main>
}

function NoteWindow({ path, target, title }: { path: string, target: string, title: string }): React.JSX.Element {
  const key = JSON.stringify(['note', path, target])
  const [initial] = useState(() => {
    try { return { text: localStorage.getItem(key) || '', failed: false } }
    catch { return { text: '', failed: true } }
  })
  const [text, setText] = useState(initial.text)
  const [error, setError] = useState(initial.failed ? 'Could not read this note. Editing is disabled to protect saved data.' : '')
  const latest = useRef(text)
  const editor = useRef<HTMLTextAreaElement>(null)
  const [preview, setPreview] = useState(false)
  const failed = useRef(false)

  function save(value: string): boolean {
    try {
      localStorage.setItem(key, value)
      failed.current = false
      setError('')
      return true
    } catch {
      failed.current = true
      setError('Could not save this note. Copy your text before closing this window.')
      return false
    }
  }

  useEffect(() => {
    const beforeClose = (event: BeforeUnloadEvent): void => {
      if (initial.failed) return
      try { localStorage.setItem(key, latest.current); failed.current = false }
      catch { failed.current = true }
      if (failed.current) { event.preventDefault(); event.returnValue = '' }
    }
    window.addEventListener('beforeunload', beforeClose)
    return () => window.removeEventListener('beforeunload', beforeClose)
  }, [key, initial.failed])

  return <main className="note-window">
    <p className="eyebrow">CHAPTER NOTE</p>
    <h1>{title || 'Note'}</h1>
    <label htmlFor="chapter-note" className="muted">Changes are saved automatically.</label>
    <div className="note-tools">
      <button className="back" aria-pressed={preview} onClick={() => setPreview(!preview)}>{preview ? 'Edit Markdown' : 'Preview Markdown'}</button>
      {!preview && [['Bold', '**', '**'], ['Italic', '*', '*'], ['Heading', '## ', ''], ['Bullet', '- ', '']].map(([label, before, after]) =>
        <button key={label} disabled={initial.failed} className="back" onClick={() => {
          const field = editor.current
          if (!field) return
          const { selectionStart: start, selectionEnd: end } = field
          const prefix = !after && start && text[start - 1] !== '\n' ? '\n' + before : before
          const value = text.slice(0, start) + prefix + text.slice(start, end) + after + text.slice(end)
          latest.current = value
          setText(value)
          save(value)
          requestAnimationFrame(() => { field.focus(); field.setSelectionRange(start + prefix.length, end + prefix.length) })
        }}>{label}</button>)}
    </div>
    {preview ? <article className="markdown-preview"><Markdown skipHtml disallowedElements={['img', 'a']} unwrapDisallowed>{text}</Markdown></article> :
    <textarea ref={editor} id="chapter-note" value={text} disabled={initial.failed} onChange={(event) => {
      latest.current = event.target.value
      setText(event.target.value)
      save(event.target.value)
    }} placeholder="Write your thoughts about this chapter…" autoFocus />}
    {error && <p className="error" role="alert">{error}</p>}
  </main>
}

function LinkWindow({ path, target }: { path: string, target: string }): React.JSX.Element {
  const element = useRef<HTMLDivElement>(null)
  const [error, setError] = useState('')
  useEffect(() => {
    let book: Book | undefined
    let cancelled = false
    let finished = false
    async function open(): Promise<void> {
      try {
        const data = await readBookSource(path)
        if (cancelled || !element.current) return
        book = ePub(data.buffer as ArrayBuffer)
        await book.ready
        if (cancelled || !element.current) return
        const view = book.renderTo(element.current, { width: '100%', height: '100%', flow: 'scrolled-doc', manager: 'continuous', allowScriptedContent: false })
        applySettings(view, loadSettings())
        view.hooks.content.register(async (contents: EpubContents) => {
          stylePage(contents, loadSettings())
          // Resolve anchors only after images and fonts have established the page layout.
          await Promise.all([
            contents.document.fonts.ready,
            ...Array.from(contents.document.images, image => image.decode().catch(() => {}))
          ])
        })
        interceptBookLinks(view, path, setError)
        let lastCfi = ''
        let lastOffset = 0
        let restoring = false
        let resizeVersion = 0
        view.on('relocated', (location: Location) => {
          if (restoring || !location.start?.cfi) return
          try {
            const range = view.getRange(location.start.cfi)
            const frame = range.startContainer.ownerDocument?.defaultView?.frameElement
            const viewport = element.current?.querySelector('.epub-container')
            if (!frame || !viewport) return
            lastCfi = location.start.cfi
            lastOffset = frame.getBoundingClientRect().top + range.getBoundingClientRect().top - viewport.getBoundingClientRect().top
          } catch { /* Keep the last position while a section is being replaced. */ }
        })
        view.on('resized', () => { restoring = !!lastCfi; resizeVersion++ })
        view.on('displayed', async () => {
          if (!restoring || !lastCfi) return
          const version = resizeVersion
          await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
          if (cancelled || version !== resizeVersion) return
          try {
            const range = view.getRange(lastCfi)
            const frame = range.startContainer.ownerDocument?.defaultView?.frameElement
            const viewport = element.current?.querySelector('.epub-container')
            if (!frame || !viewport) return
            viewport.scrollTop += frame.getBoundingClientRect().top + range.getBoundingClientRect().top - viewport.getBoundingClientRect().top - lastOffset
            view.reportLocation()
          } catch {
            if (!cancelled) setError('Could not restore the reading position.')
          } finally {
            restoring = false
          }
        })
        await view.display(target)
        await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
        if (cancelled) return
        const section = book.section(target)
        const contents = renderedSections(view).find(item => item.sectionIndex === section.index)
        const frame = contents?.document.defaultView?.frameElement
        const viewport = element.current?.querySelector('.epub-container')
        const destination = contents && headingTarget(contents.document, target)
        if (!destination || !frame || !viewport) throw new Error('Missing link destination')
        viewport.scrollTop += frame.getBoundingClientRect().top + destination.getBoundingClientRect().top - viewport.getBoundingClientRect().top - 4
        await view.reportLocation()
      } catch {
        if (!cancelled) setError('Could not open this link in the book.')
      } finally {
        finished = true
        if (cancelled) book?.destroy()
      }
    }
    void open()
    return () => { cancelled = true; if (finished) book?.destroy() }
  }, [path, target])
  return <main className="link-window">
    <header><strong>Book link</strong></header>
    {error && <p className="error" role="alert">{error}</p>}
    <div className="link-pages" ref={element} />
  </main>
}

function LibraryApp() {
  const [version, setVersion] = useState(0)
  const [menuError, setMenuError] = useState('')
  return <><header className="window-titlebar">
    <span className="window-brand"><span aria-hidden="true">✦</span> Luminare Reader</span>
    <button type="button" aria-label="Application menu" aria-haspopup="menu" title="Application menu"
      onClick={() => { setMenuError(''); void window.library.windowMenu().catch(() => setMenuError('Could not open the application menu.')) }}>⋯</button>
    {menuError && <span role="alert">{menuError}</span>}
  </header><App key={version} onRestored={() => {
    styleShell(loadSettings())
    setVersion(value => value + 1)
  }} /><UpdateProgress /></>
}

const params = new URLSearchParams(window.location.search)
const kind = params.get('kind')
if (!kind) document.body.classList.add('custom-window')
const path = params.get('path') || ''
const target = params.get('target') || ''
const component = kind === 'note' ? <NoteWindow path={path} target={target} title={params.get('title') || ''} />
  : kind === 'link' ? <LinkWindow path={path} target={target} />
  : kind === 'highlights' ? <HighlightsWindow path={path} title={params.get('title') || filename(path)} /> : <LibraryApp />
createRoot(document.getElementById('root')!).render(component)
