import { useEffect, useId, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Icon } from './panel'
import { readingStatuses, type BookStatus } from './library-status'
import { bookFormat } from '../../shared/book-format'

export type BookMetadata = { title: string, author: string }

export function loadMetadataOverride(path: string): BookMetadata | null {
  try {
    const saved = JSON.parse(localStorage.getItem(`book-metadata:${path}`) || 'null')
    return saved && typeof saved.title === 'string' && saved.title.trim() &&
      typeof saved.author === 'string' ? { title: saved.title, author: saved.author } : null
  } catch { return null }
}

export function BookDetails({ path, metadata, original, cover, status, progress, onSave, onClose }: {
  path: string, metadata: BookMetadata, original: BookMetadata, cover: string | null,
  status: BookStatus, progress: number,
  onSave: (value: BookMetadata | null) => void, onClose: () => void
}): React.JSX.Element {
  const dialog = useRef<HTMLDialogElement>(null)
  const headingId = useId()
  const [title, setTitle] = useState(metadata.title)
  const [author, setAuthor] = useState(metadata.author)
  const [error, setError] = useState('')
  useEffect(() => {
    const previous = document.activeElement
    dialog.current?.showModal()
    return () => {
      dialog.current?.close()
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus()
    }
  }, [])

  function save(value: BookMetadata | null): void {
    try {
      if (value) localStorage.setItem(`book-metadata:${path}`, JSON.stringify(value))
      else localStorage.removeItem(`book-metadata:${path}`)
      onSave(value)
      onClose()
    } catch { setError('Could not save book details. Please try again.') }
  }

  return createPortal(<dialog className="book-details" ref={dialog} aria-labelledby={headingId}
    onCancel={event => { event.preventDefault(); onClose() }}
    onClick={event => { if (event.target === event.currentTarget) {
      const rect = event.currentTarget.getBoundingClientRect()
      if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) onClose()
    } }}>
    <header><h2 id={headingId}>Book details</h2><button className="back" aria-label="Close book details" onClick={onClose}><Icon name="close" /></button></header>
    <form onSubmit={event => { event.preventDefault(); if (title.trim()) save({ title: title.trim(), author: author.trim() }) }}>
      <div className="book-details-summary">
        {cover && <img src={cover} alt="" />}
        <dl>
          <dt>Format</dt><dd>{bookFormat(path)}</dd>
          <dt>Status</dt><dd>{readingStatuses[status.reading]}{status.favorite ? ' · ★ Favorite' : ''}</dd>
          <dt>Progress</dt><dd>{progress}% read</dd>
        </dl>
      </div>
      <label>Title<input autoFocus required maxLength={1000} value={title} onChange={event => setTitle(event.target.value)} /></label>
      <label>Author<input maxLength={1000} value={author} onChange={event => setAuthor(event.target.value)} /></label>
      <p className="muted">Changes apply only to your library. The original book file stays unchanged.</p>
      <details className="book-original-details"><summary>Original metadata and file</summary>
        <dl><dt>Original title</dt><dd>{original.title}</dd><dt>Original author</dt><dd>{original.author || 'Unknown'}</dd>
          <dt>File</dt><dd>{path}</dd></dl>
      </details>
      {error && <p className="error" role="alert">{error}</p>}
      <footer>
        <button type="button" className="back" onClick={() => save(null)}>Restore original</button>
        <div><button type="button" className="back" onClick={onClose}>Cancel</button>
          <button className="primary" type="submit" disabled={!title.trim()}>Save changes</button></div>
      </footer>
    </form>
  </dialog>, document.body)
}
