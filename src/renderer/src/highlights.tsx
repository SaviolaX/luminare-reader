import React, { useEffect, useState } from 'react'

export type Highlight = { cfi: string, text: string }
export const highlightKey = (path: string, cfi: string): string => JSON.stringify(['highlight', path, cfi])

export function readHighlights(path: string): Highlight[] {
  const items: Highlight[] = []
  const prefix = JSON.stringify(['highlight', path]).slice(0, -1) + ','
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i)
    if (!key?.startsWith(prefix)) continue
    const [, , cfi] = JSON.parse(key)
    const text = localStorage.getItem(key)
    if (text && typeof cfi === 'string') items.push({ cfi, text })
  }
  return items
}

export function HighlightsWindow({ path, title }: { path: string, title: string }): React.JSX.Element {
  const [items, setItems] = useState<Highlight[]>([])
  const [error, setError] = useState('')
  useEffect(() => {
    function refresh(): void {
      try { setItems(readHighlights(path)) }
      catch { setError('Could not read saved highlights.') }
    }
    refresh()
    window.addEventListener('storage', refresh)
    return () => window.removeEventListener('storage', refresh)
  }, [path])
  return <main className="note-window">
    <p className="eyebrow">BOOK HIGHLIGHTS</p><h1>{title}</h1>
    {!items.length && <p className="muted">Select text in the book, then right-click and choose Highlight.</p>}
    {items.map(item => <blockquote key={item.cfi}>{item.text}</blockquote>)}
    {error && <p role="alert">{error}</p>}
  </main>
}
