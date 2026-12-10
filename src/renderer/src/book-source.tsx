import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import Markdown from 'react-markdown'
import JSZip from 'jszip'
import { bookFilename, bookFormat } from '../../shared/book-format'

const xml = (value: string) => value.replace(/[&<>"']/g, char =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[char]!)

// Adapt Markdown to the existing reading engine in memory. Never write a
// converted file beside the source, and keep all saved records keyed by its path.
export async function readBookSource(path: string): Promise<Uint8Array> {
  const bytes = await window.library.read(path)
  if (bookFormat(path) === 'EPUB') return bytes
  const source = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  if (!source.trim() || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(source)) {
    throw new Error('Expected a non-empty UTF-8 Markdown document')
  }
  const markup = renderToStaticMarkup(<Markdown skipHtml components={{
    // A standalone document has no granted access to sibling files or the web.
    img: ({ alt }) => <span>{alt ? `[Image: ${alt}]` : '[Image]'}</span>,
    a: ({ href, children }) => href?.startsWith('#')
      ? <a href={href}>{children}</a> : <span>{children}</span>
  }}>{source}</Markdown>)
  const doc = new DOMParser().parseFromString(markup, 'text/html')
  const title = doc.querySelector('h1')?.textContent?.trim() || bookFilename(path)
  type Entry = { id: string, label: string, depth: number, children: Entry[] }
  const entries: Entry[] = []
  const stack: Entry[] = []
  const ids = new Set<string>()
  for (const heading of doc.querySelectorAll('h1,h2,h3,h4,h5,h6')) {
    const label = heading.textContent?.trim() || 'Untitled'
    const base = label.toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, '').replace(/\s/g, '-') || 'section'
    let id = base
    for (let suffix = 1; ids.has(id); suffix++) id = `${base}-${suffix}`
    ids.add(id)
    heading.id = id
    const entry: Entry = { id, label, depth: Number(heading.tagName[1]), children: [] }
    while (stack.length && stack.at(-1)!.depth >= entry.depth) stack.pop()
    ;(stack.at(-1)?.children || entries).push(entry)
    stack.push(entry)
  }
  const toc = (items: Entry[]): string => `<ol>${items.map(item =>
    `<li><a href="text.xhtml#${xml(item.id)}">${xml(item.label)}</a>${item.children.length ? toc(item.children) : ''}</li>`).join('')}</ol>`
  const serializer = new XMLSerializer()
  const content = Array.from(doc.body.childNodes, node => serializer.serializeToString(node)).join('')
  const xhtml = (body: string) => `<?xml version="1.0" encoding="utf-8"?>
    <html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops">
    <head><title>${xml(title)}</title><style>pre { white-space: pre-wrap; overflow-wrap: anywhere; } code { font-family: monospace; } blockquote { border-left: 3px solid; padding-left: 1em; } a { text-decoration: underline; }</style></head><body>${body}</body></html>`
  const zip = new JSZip()
  zip.file('mimetype', 'application/epub+zip')
  zip.file('META-INF/container.xml', `<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`)
  zip.file('book.opf', `<?xml version="1.0" encoding="utf-8"?>
    <package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id">
    <metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">markdown-document</dc:identifier><dc:title>${xml(title)}</dc:title><dc:language>und</dc:language><meta property="dcterms:modified">2000-01-01T00:00:00Z</meta></metadata>
    <manifest><item id="text" href="text.xhtml" media-type="application/xhtml+xml"/><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/></manifest>
    <spine><itemref idref="text"/></spine></package>`)
  zip.file('text.xhtml', xhtml(content))
  zip.file('nav.xhtml', xhtml(`<nav epub:type="toc">${entries.length ? toc(entries) : `<ol><li><a href="text.xhtml">${xml(title)}</a></li></ol>`}</nav>`))
  return zip.generateAsync({ type: 'uint8array', compression: 'STORE' })
}
