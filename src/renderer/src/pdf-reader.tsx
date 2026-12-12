import { useEffect, useRef, useState } from 'react'
import { type PDFDocumentProxy } from 'pdfjs-dist'
import { PdfPages, type PdfPosition } from './pdf-pages'
import { loadPdf } from './pdf-source'
import { bookFilename } from '../../shared/book-format'
import { loadMetadataOverride } from './book-details'
import { Icon } from './panel'
import { highlightKey } from './highlights'
import { capturePdfHighlight, parsePdfHighlight, readPdfHighlights, type PdfHighlight } from './pdf-highlights'
import './pdf-reader.css'

type Position = PdfPosition
type Outline = { title: string, dest: string | unknown[] | null, items: Outline[] }
function savedPosition(path: string): Position {
  try {
    const value = JSON.parse(localStorage.getItem(`position:${path}`) || 'null')
    if (value?.format === 'pdf' && Number.isInteger(value.page) && value.page > 0) {
      return { page: value.page, continuous: value.continuous === true, theme: value.theme === 'dark' ? 'dark' : 'light',
        zoom: ['fit', '0.5', '0.75', '1', '1.25', '1.5', '2'].includes(value.zoom) ? value.zoom : 'fit',
        top: Number.isFinite(value.top) ? Math.max(0, Math.min(1, value.top)) : 0,
        left: Number.isFinite(value.left) ? Math.max(0, Math.min(1, value.left)) : 0 }
    }
  } catch { /* Old or malformed positions do not prevent opening. */ }
  return { page: 1, zoom: 'fit', top: 0, left: 0 }
}

export function PdfReader({ path, onBack, initialHighlight, backLabel = 'Library' }: {
  path: string, onBack: () => void, initialHighlight?: string, backLabel?: string
}): React.JSX.Element {
  const [initial] = useState(() => {
    const saved = savedPosition(path)
    const anchor = initialHighlight && parsePdfHighlight(initialHighlight)?.[0]
    return anchor ? { ...saved, continuous: true, page: anchor.page, top: Math.max(0, anchor.rects[0][1] - .05), left: 0 } : saved
  })
  const [pdf, setPdf] = useState<PDFDocumentProxy | null>(null)
  const [page, setPage] = useState(initial.page)
  const [zoom, setZoom] = useState(initial.zoom)
  const [theme, setTheme] = useState(initial.theme || 'light')
  const [width, setWidth] = useState(600)
  const [outline, setOutline] = useState<Outline[]>([])
  const [contents, setContents] = useState(false)
  const [error, setError] = useState('')
  const [storageError, setStorageError] = useState('')
  const [loading, setLoading] = useState(true)
  const [retry, setRetry] = useState(0)
  const [passwordNeeded, setPasswordNeeded] = useState(false)
  const [password, setPassword] = useState('')
  const passwordCallback = useRef<((value: string) => void) | null>(null)
  const [searchOpen, setSearchOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [results, setResults] = useState<{ page: number, text: string }[]>([])
  const [searching, setSearching] = useState(false)
  const searchRun = useRef(0)
  const scroll = useRef<HTMLDivElement>(null)
  const position = useRef(initial)
  const pendingPassage = useRef(initialHighlight ? parsePdfHighlight(initialHighlight)?.[0] : null)
  const [highlights, setHighlights] = useState<PdfHighlight[]>([])
  useEffect(() => {
    function refresh(): void {
      try { setHighlights(readPdfHighlights(path)) }
      catch { setError('Could not read saved PDF highlights.') }
    }
    refresh()
    window.addEventListener('storage', refresh)
    return () => window.removeEventListener('storage', refresh)
  }, [path])

  async function selectionMenu(event: React.MouseEvent): Promise<void> {
    event.preventDefault()
    try {
      const selected = scroll.current && capturePdfHighlight(scroll.current)
      if (!selected) return
      const action = await window.library.readingMenu(selected.text)
      if (action === 'highlight') {
        localStorage.setItem(highlightKey(path, selected.target), selected.text)
        setHighlights(readPdfHighlights(path))
        window.getSelection()?.removeAllRanges()
      } else if (action === 'note') {
        await window.library.openWindow('note', path, `pdf:page:${selected.page}`, `Page ${selected.page}`)
      }
    } catch (error) {
      setError(error instanceof Error && error.message.startsWith('Selection is too large')
        ? error.message : 'Could not save this highlight or open the selection menu. Please try again.')
    }
  }

  function save(): void {
    if (!pdf) return
    try {
      localStorage.setItem(`position:${path}`, JSON.stringify({ format: 'pdf', ...position.current }))
      localStorage.setItem(`progress:${path}`, String(Math.round(position.current.page / pdf.numPages * 100)))
      setStorageError('')
    } catch { setStorageError('Could not save your reading position.') }
  }
  function navigate(next: number): void {
    if (!pdf || !Number.isInteger(next) || next < 1 || next > pdf.numPages) return
    const slot = scroll.current?.querySelector<HTMLElement>(`.pdf-page[data-page="${next}"]`)
    if (!slot) return
    position.current = { ...position.current, page: next, top: 0, left: 0 }
    scroll.current!.scrollTop = slot.offsetTop + 20
    scroll.current!.scrollLeft = 0
    setPage(next)
    save()
  }

  useEffect(() => {
    let cancelled = false
    let task: ReturnType<typeof loadPdf> | undefined
    setLoading(true)
    setError('')
    async function open(): Promise<void> {
      try {
        const bytes = await window.library.read(path)
        if (cancelled) return
        task = loadPdf(bytes)
        task.onPassword = (callback: (password: string) => void) => {
          if (!cancelled) { passwordCallback.current = callback; setPasswordNeeded(true); setLoading(false) }
        }
        const doc = await task.promise
        if (cancelled) return
        const current = Math.min(position.current.page, doc.numPages)
        position.current.page = current
        setPage(current)
        setPdf(doc)
        void doc.getOutline().then(items => { if (!cancelled) setOutline((items || []) as Outline[]) }).catch(() => {})
      } catch {
        if (!cancelled) { setError('Could not open this PDF. Check that the file is available and is a valid PDF (up to 256 MB).'); setLoading(false) }
      }
    }
    void open()
    return () => { cancelled = true; searchRun.current++; passwordCallback.current = null; void task?.destroy() }
  }, [path, retry])

  useEffect(() => {
    const node = scroll.current!
    const observer = new ResizeObserver(() => setWidth(Math.max(100, node.clientWidth - 40)))
    observer.observe(node)
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    const keydown = (event: KeyboardEvent): void => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'f') {
        event.preventDefault(); setSearchOpen(true)
      }
      if (event.key === 'Escape') { setSearchOpen(false); setContents(false) }
    }
    window.addEventListener('keydown', keydown)
    return () => window.removeEventListener('keydown', keydown)
  }, [])

  async function search(): Promise<void> {
    const run = ++searchRun.current
    const needle = query.trim().normalize('NFKC').toLocaleLowerCase()
    setResults([])
    if (!pdf || !needle) { setSearching(false); return }
    setSearching(true)
    try {
      const found: { page: number, text: string }[] = []
      for (let number = 1; number <= pdf.numPages; number++) {
        const source = await pdf.getPage(number)
        const content = await source.getTextContent()
        if (run !== searchRun.current) return
        const text = content.items.map(item => 'str' in item ? item.str : '').join(' ')
        const index = text.normalize('NFKC').toLocaleLowerCase().indexOf(needle)
        if (index >= 0) found.push({ page: number, text: text.slice(Math.max(0, index - 50), index + needle.length + 100) })
        if (found.length >= 200) break
      }
      setResults(found)
    } catch { if (run === searchRun.current) setError('Could not search this PDF.') }
    finally { if (run === searchRun.current) setSearching(false) }
  }
  async function destination(dest: Outline['dest']): Promise<void> {
    if (!pdf || !dest) return
    try {
      const target = typeof dest === 'string' ? await pdf.getDestination(dest) : dest
      if (!target) return
      const ref = target[0]
      const index = typeof ref === 'number' ? ref : await pdf.getPageIndex(ref as { num: number, gen: number })
      navigate(index + 1)
    } catch { setError('This table of contents entry is unavailable.') }
  }
  function tree(items: Outline[]): React.JSX.Element {
    return <ul className="toc">{items.map((item, index) => <li key={index}>
      <button disabled={!item.dest} onClick={() => void destination(item.dest)}>{item.title}</button>
      {item.items.length > 0 && tree(item.items)}
    </li>)}</ul>
  }

  return <main className={`reader pdf-reader pdf-theme-${theme}`}>
    <header className="reader-header">
      <button className="back" onClick={onBack}>← {backLabel}</button>
      <strong>{loadMetadataOverride(path)?.title || bookFilename(path)}</strong>
      <div className="reader-actions">
        <button className="back" aria-expanded={contents} aria-pressed={contents} onClick={() => setContents(!contents)}><Icon name="contents" /> Contents</button>
        <button className="back" aria-pressed={searchOpen} onClick={() => setSearchOpen(!searchOpen)}><Icon name="search" /> Search</button>
        <button className="back" onClick={() => void window.library.openWindow('highlights', path, 'highlights', bookFilename(path))
          .catch(() => setError('Could not open highlights.'))}><Icon name="highlights" /> Highlights</button>
        <button className="back" disabled={!pdf} onClick={() => void window.library.openWindow('note', path, `pdf:page:${page}`, `Page ${page}`)
          .catch(() => setError('Could not open the page note.'))}><Icon name="notes" /> Page note</button>
      </div>
    </header>
    <div className="pdf-toolbar">
      <button className="back" disabled={!pdf || page <= 1} onClick={() => navigate(page - 1)}>Previous page</button>
      <label>Page <input aria-label="Page number" type="number" min="1" max={pdf?.numPages || 1} value={page}
        onChange={event => navigate(Number(event.target.value))} /></label>
      <span>of {pdf?.numPages || '…'}</span>
      <button className="back" disabled={!pdf || page >= pdf.numPages} onClick={() => navigate(page + 1)}>Next page</button>
      <select aria-label="PDF zoom" value={zoom} onChange={event => setZoom(event.target.value)}>
        <option value="fit">Fit width</option>
        {['0.5', '0.75', '1', '1.25', '1.5', '2'].map(value => <option key={value} value={value}>{Number(value) * 100}%</option>)}
      </select>
      <select aria-label="PDF theme" value={theme} onChange={event => {
        const value = event.target.value as 'light' | 'dark'
        setTheme(value)
        position.current.theme = value
        save()
      }}>
        <option value="light">Original colors</option>
        <option value="dark">Night mode</option>
      </select>
    </div>
    {passwordNeeded && <form className="pdf-toolbar" onSubmit={event => {
      event.preventDefault(); passwordCallback.current?.(password); setPassword(''); setPasswordNeeded(false); setLoading(true)
    }}><label>Password required <input aria-label="PDF password" type="password" value={password} onChange={event => setPassword(event.target.value)} autoFocus /></label>
       <button className="primary" type="submit">Unlock PDF</button></form>}
    {error && <p className="error" role="alert">{error} {!pdf && <button className="back" onClick={() => setRetry(retry + 1)}>Retry</button>}</p>}
    {storageError && <p className="error" role="alert">{storageError}</p>}
    {searchOpen && <section className="book-search pdf-search" aria-label="Search in book">
      <div className="settings-heading"><h2>Search in book</h2>
        <button className="back settings-close" type="button" aria-label="Close search" onClick={() => {
          searchRun.current++; setSearching(false); setSearchOpen(false)
        }}><Icon name="close" /></button>
      </div>
      <form onSubmit={event => { event.preventDefault(); void search() }}>
        <label htmlFor="pdf-search-query">Find text</label>
        <input id="pdf-search-query" type="search" value={query} onChange={event => setQuery(event.target.value)} autoFocus />
        <button className="primary" type="submit" disabled={!pdf}>Find</button>
      </form>
      <p className="muted" role="status">{searching ? 'Searching…' : `${results.length} matching pages (up to 200). Scans without text cannot be searched.`}</p>
      <div className="search-results pdf-search-results">{results.map(result => <button key={result.page} onClick={() => navigate(result.page)}>
        <strong>Page {result.page}:</strong> <span>{result.text}</span>
      </button>)}</div>
    </section>}
    <div className="reader-layout">
      {contents && <aside className="sidebar">
        <div className="settings-heading"><p className="eyebrow">TABLE OF CONTENTS</p>
          <button className="back settings-close" aria-label="Close contents" onClick={() => setContents(false)}><Icon name="close" /></button>
        </div>
        <div className="toc-panel">{outline.length ? tree(outline) : <p className="muted">No table of contents.</p>}</div>
      </aside>}
      <div className="pdf-scroll" ref={scroll} onContextMenu={event => void selectionMenu(event)}>
        {loading && <p className="pdf-loading" role="status">Opening your book…</p>}
        {pdf && <PdfPages pdf={pdf} zoom={zoom} width={width} scroll={scroll} position={position} highlights={highlights}
          onChange={() => { setPage(position.current.page); save() }} onLoading={value => {
            setLoading(value)
            const passage = pendingPassage.current
            const slot = passage && scroll.current?.querySelector<HTMLElement>(`.pdf-page[data-page="${passage.page}"][data-rendered="true"]`)
            if (!value && passage && slot) {
              // Wide zoomed pages also need horizontal positioning at the quote.
              scroll.current!.scrollLeft = Math.max(0, slot.offsetLeft + passage.rects[0][0] * slot.clientWidth - 24)
              pendingPassage.current = null
            }
          }} onError={setError} />}
      </div>
    </div>
  </main>
}
