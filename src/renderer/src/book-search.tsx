import React, { useEffect, useRef, useState } from 'react'
import ePub, { type Book } from 'epubjs'
import { readBookSource } from './book-source'
import { Icon, usePanelDismiss } from './panel'

type Section = ReturnType<Book['section']>
type SearchResult = { cfi: string, excerpt: string, chapter: string }

// Keep DOM ranges intact so matches spanning inline tags can still be opened.
function findMatches(section: Section, query: string, limit: number): SearchResult[] {
  const doc = section.document
  const walker = doc.createTreeWalker(doc.body || doc.documentElement, NodeFilter.SHOW_TEXT)
  const nodes: { node: Text, start: number, end: number }[] = []
  const parts: string[] = []
  let length = 0
  let previousBlock: Element | null = null
  while (walker.nextNode()) {
    const node = walker.currentNode as Text
    if (node.parentElement?.closest('script, style, noscript, [hidden]')) continue
    const block = node.parentElement?.closest('p, div, li, h1, h2, h3, h4, h5, h6, blockquote, td') || null
    if (block !== previousBlock) { parts.push('\n'); length++; previousBlock = block }
    nodes.push({ node, start: length, end: length + node.length })
    parts.push(node.data)
    length += node.length
  }
  const text = parts.join('')
  const pattern = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+'), 'giu')
  const chapter = doc.querySelector('h1, h2, h3')?.textContent?.trim() || `Section ${section.index + 1}`
  const results: SearchResult[] = []
  for (const match of text.matchAll(pattern)) {
    const start = match.index
    const end = start + match[0].length
    const first = nodes.find(item => item.start <= start && item.end > start)
    const last = nodes.find(item => item.start < end && item.end >= end)
    if (!first || !last) continue
    const range = doc.createRange()
    range.setStart(first.node, start - first.start)
    range.setEnd(last.node, end - last.start)
    results.push({
      cfi: section.cfiFromRange(range),
      chapter,
      excerpt: `${start > 60 ? '…' : ''}${text.slice(Math.max(0, start - 60), end + 100).replace(/\s+/g, ' ')}${end + 100 < text.length ? '…' : ''}`
    })
    if (results.length >= limit) break
  }
  return results
}

export function BookSearch({ path, onClose, onNavigate, trigger }: {
  path: string, onClose: (restoreFocus?: boolean) => void, onNavigate: (cfi: string) => Promise<void>,
  trigger: React.RefObject<HTMLButtonElement | null>
}) {
  const panel = useRef<HTMLElement>(null)
  usePanelDismiss(panel, onClose, trigger)
  const [query, setQuery] = useState('')
  const [results, setResults] = useState<SearchResult[]>([])
  const [status, setStatus] = useState('Enter text to search this book.')
  const [busy, setBusy] = useState(false)
  const [active, setActive] = useState('')
  const request = useRef(0)
  useEffect(() => () => { request.current++ }, [])

  async function search(): Promise<void> {
    const text = query.trim()
    if (!text) return
    const version = ++request.current
    const current = () => version === request.current
    setBusy(true)
    setResults([])
    setActive('')
    setStatus('Searching…')
    let book: ReturnType<typeof ePub> | undefined
    try {
      const data = await readBookSource(path, false)
      if (!current()) return
      book = ePub(data.buffer as ArrayBuffer)
      await book.ready
      const sections: Section[] = []
      book.spine.each((section: Section) => sections.push(section))
      const found: SearchResult[] = []
      for (const [index, section] of sections.entries()) {
        if (!current()) return
        await section.load(book.load.bind(book))
        if (!current()) return
        found.push(...findMatches(section, text, 200 - found.length))
        section.unload()
        setResults([...found])
        setStatus(`Searching section ${index + 1} of ${sections.length}…`)
        if (found.length >= 200) break
        await new Promise<void>(resolve => setTimeout(resolve, 0))
      }
      if (current()) setStatus(found.length >= 200 ? 'Showing the first 200 matches. Refine your search.' : found.length ? `${found.length} matches` : 'No matches found.')
    } catch {
      if (current()) setStatus('Could not search the entire book. Try again; any results below are partial.')
    } finally {
      book?.destroy()
      if (current()) setBusy(false)
    }
  }

  return <aside ref={panel} className="book-search" aria-label="Search in book">
    <div className="settings-heading"><h2>Search in book</h2>
      <button className="back settings-close" aria-label="Close search" onClick={() => onClose()}><Icon name="close" /></button>
    </div>
    <form onSubmit={event => { event.preventDefault(); void search() }}>
      <label htmlFor="book-search-query">Find text</label>
      <input id="book-search-query" type="search" autoFocus maxLength={200} value={query} onChange={event => {
        request.current++
        setBusy(false)
        setQuery(event.target.value)
        setResults([])
        setStatus('Press Enter to search.')
      }} />
      <button className="primary" disabled={!query.trim()}>Search</button>
      {busy && <button className="back" type="button" onClick={() => {
        request.current++; setBusy(false); setStatus('Search stopped. Results may be incomplete.')
      }}>Stop</button>}
    </form>
    <p className="muted" role="status">{status}</p>
    <ol className="search-results">
      {results.map(result => <li key={result.cfi}>
        <button aria-current={active === result.cfi ? 'location' : undefined} onClick={() => {
          setActive(result.cfi)
          void onNavigate(result.cfi)
        }}><strong>{result.chapter}</strong><span>{result.excerpt}</span></button>
      </li>)}
    </ol>
  </aside>
}
