import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import Markdown from 'react-markdown'
import ePub, { type NavItem } from 'epubjs'
import { readBookSource } from './book-source'
import { bookFilename, bookFormat } from '../../shared/book-format'
import { loadMetadataOverride } from './book-details'
import { exportMarkdown } from './export-markdown'
import { parsePdfHighlight } from './pdf-highlights'

type Entry = { key: string, kind: 'note' | 'highlight', path: string, target: string, text: string }
type Details = { title: string, chapters: Record<string, string> }
const fallbackTitle = bookFilename
const normalize = (text: string) => text.normalize('NFKC').toLocaleLowerCase().trim()

function readEntries(): Entry[] {
  const entries: Entry[] = []
  for (let index = 0; index < localStorage.length; index++) {
    const key = localStorage.key(index)
    if (!key?.startsWith('[')) continue
    let parts: unknown
    try { parts = JSON.parse(key) } catch { continue }
    if (!Array.isArray(parts) || parts.length !== 3 ||
      (parts[0] !== 'note' && parts[0] !== 'highlight') ||
      typeof parts[1] !== 'string' || typeof parts[2] !== 'string') continue
    const text = localStorage.getItem(key)
    if (text?.trim()) entries.push({ key, kind: parts[0], path: parts[1], target: parts[2], text })
  }
  return entries
}

export function NotesCollection({ books, metadata, active, onOpenHighlight }: {
  books: string[], metadata: Record<string, { title: string, author: string }>,
  active: boolean, onOpenHighlight: (path: string, cfi: string) => void
}): React.JSX.Element {
  const [entries, setEntries] = useState<Entry[]>([])
  const [details, setDetails] = useState<Record<string, Details>>({})
  const [error, setError] = useState('')
  const [query, setQuery] = useState('')
  const [bookFilter, setBookFilter] = useState('')
  const [kind, setKind] = useState('all')
  const [exporting, setExporting] = useState(false)
  const [exportMessage, setExportMessage] = useState('')
  const content = useRef<HTMLElement>(null)
  const scrollTop = useRef(0)
  useLayoutEffect(() => {
    if (active && content.current) content.current.scrollTop = scrollTop.current
  }, [active])
  useEffect(() => {
    function refresh(): void {
      try { setEntries(readEntries()); setError('') }
      catch { setError('Could not read saved notes and highlights. Please try reopening this section.') }
    }
    refresh()
    window.addEventListener('storage', refresh)
    window.addEventListener('focus', refresh)
    return () => { window.removeEventListener('storage', refresh); window.removeEventListener('focus', refresh) }
  }, [active])
  const paths = [...new Set(entries.map(entry => entry.path))]
  const pathsKey = JSON.stringify(paths.filter(path => books.includes(path)).sort())
  useEffect(() => {
    let cancelled = false
    // Read only books represented here, one at a time, and release each EPUB.
    async function load(): Promise<void> {
      for (const path of JSON.parse(pathsKey) as string[]) {
        if (cancelled) break
        if (bookFormat(path) === 'PDF') continue
        let book: ReturnType<typeof ePub> | undefined
        try {
          const data = await readBookSource(path, false)
          if (cancelled) break
          book = ePub(data.buffer as ArrayBuffer)
          await book.ready
          const info = await book.loaded.metadata
          const navigation = await book.loaded.navigation
          const chapters: Record<string, string> = Object.create(null)
          function visit(items: NavItem[]): void {
            for (const item of items) {
              chapters[item.href] = item.label.trim()
              if (item.subitems) visit(item.subitems)
            }
          }
          visit(navigation.toc)
          if (!cancelled) setDetails(current => ({ ...current, [path]: { title: info.title || fallbackTitle(path), chapters } }))
        } catch { /* Saved text remains readable when its EPUB is unavailable. */ }
        finally { book?.destroy() }
      }
    }
    void load()
    return () => { cancelled = true }
  }, [pathsKey])
  const titleFor = (path: string) => loadMetadataOverride(path)?.title || metadata[path]?.title || details[path]?.title || fallbackTitle(path)
  const chapterFor = (entry: Entry) => {
    if (bookFormat(entry.path) === 'PDF') {
      if (/^pdf:page:\d+$/.test(entry.target)) return `Page ${entry.target.split(':').at(-1)}`
      const anchor = parsePdfHighlight(entry.target)
      if (anchor) return `Page ${anchor[0].page}`
    }
    return details[entry.path]?.chapters[entry.target] || entry.target
  }
  const words = normalize(query).split(/\s+/).filter(Boolean)
  const visible = entries.filter(entry => (!bookFilter || entry.path === bookFilter) &&
    (kind === 'all' || entry.kind === kind) &&
    words.every(word => normalize(`${entry.text} ${titleFor(entry.path)} ${entry.kind === 'note' ? chapterFor(entry) : ''}`).includes(word)))
    .sort((a, b) => titleFor(a.path).localeCompare(titleFor(b.path), 'uk') || a.path.localeCompare(b.path) || a.key.localeCompare(b.key))

  async function saveExport(): Promise<void> {
    if (exporting || !visible.length) return
    setExporting(true)
    setExportMessage('')
    try {
      const markdown = exportMarkdown(visible.map(entry => ({ ...entry, bookTitle: titleFor(entry.path), chapter: chapterFor(entry) })))
      const path = await window.library.exportNotes(markdown)
      if (path) setExportMessage(`Exported ${visible.length} entries to ${path}`)
    } catch {
      setExportMessage('Could not export entries. Choose a writable .md file and try again.')
    } finally { setExporting(false) }
  }

  return <section className="content notes-collection" ref={content} aria-label="Notes and highlights">
    <div className="section-heading"><div><p className="eyebrow">YOUR READING JOURNAL</p><h1>Notes &amp; Highlights</h1>
      <p className="subtitle">Thoughts and passages from all your books.</p></div>
      <button className="primary" disabled={!visible.length || exporting || !!error} title="Export current search and filter results"
        onClick={() => void saveExport()}>{exporting ? 'Exporting…' : 'Export Markdown'}</button></div>
    <div className="library-toolbar">
      <div className="library-search"><input type="search" aria-label="Search notes and highlights"
        placeholder="Search text, book or chapter…" value={query} onChange={event => setQuery(event.target.value)}
        onKeyDown={event => { if (event.key === 'Escape') setQuery('') }} />
        {query && <button className="back" aria-label="Clear notes search" onClick={() => setQuery('')}>✕</button>}
      </div>
      <label className="library-sort">Book<select aria-label="Filter notes by book" value={bookFilter} onChange={event => setBookFilter(event.target.value)}>
        <option value="">All books</option>
        {paths.sort((a, b) => titleFor(a).localeCompare(titleFor(b), 'uk')).map(path =>
          <option key={path} value={path}>{titleFor(path)}{books.includes(path) ? '' : ' (not in library)'}</option>)}
      </select></label>
      <label className="library-sort">Type<select aria-label="Filter entry type" value={kind} onChange={event => setKind(event.target.value)}>
        <option value="all">Notes &amp; highlights</option><option value="note">Notes</option><option value="highlight">Highlights</option>
      </select></label>
    </div>
    {error && <p className="error" role="alert">{error}</p>}
    {exportMessage && <p className="export-message" role="status">{exportMessage}</p>}
    <p className="subtitle" role="status">{visible.length} of {entries.length} entries</p>
    {!entries.length && !error ? <div className="empty"><h2>Your reading journal starts here</h2>
      <p>Add a chapter note or highlight a passage while reading.</p></div> :
      !visible.length && !error ? <div className="empty"><h2>No entries found</h2>
        <button className="back" onClick={() => { setQuery(''); setBookFilter(''); setKind('all') }}>Clear search and filters</button></div> : null}
    <div className="journal-entries">{visible.map(entry => <article className="journal-entry" key={entry.key}>
      <header><div><p className="eyebrow">{entry.kind === 'note' ? 'NOTE' : 'HIGHLIGHT'}</p>
        <h2 title={entry.path}>{titleFor(entry.path)}</h2>
         {(entry.kind === 'note' || bookFormat(entry.path) === 'PDF') && <p className="journal-chapter">{chapterFor(entry)}</p>}</div>
        {entry.kind === 'note' && books.includes(entry.path) && <button className="back" onClick={() => {
          void window.library.openWindow('note', entry.path, entry.target, chapterFor(entry)).catch(() => setError('Could not open this note.'))
        }}>Edit note</button>}
        {entry.kind === 'highlight' && <button className="back" disabled={!books.includes(entry.path)}
          title={books.includes(entry.path) ? 'Open the highlighted passage' : 'Import this book again to open the passage'}
          onClick={() => {
            scrollTop.current = content.current?.scrollTop || 0
            onOpenHighlight(entry.path, entry.target)
          }}>Open passage</button>}
      </header>
      {!books.includes(entry.path) && <p className="muted">Book is no longer in the library. Your saved text is kept.</p>}
      {entry.kind === 'note' ? <div className="markdown-preview"><Markdown skipHtml disallowedElements={['img', 'a']} unwrapDisallowed>{entry.text}</Markdown></div>
        : <blockquote>{entry.text}</blockquote>}
    </article>)}</div>
  </section>
}
