import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import Markdown, { defaultUrlTransform } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import remarkFrontmatter from 'remark-frontmatter'
import rehypeRaw from 'rehype-raw'
import rehypeSanitize, { defaultSchema } from 'rehype-sanitize'
import rehypeHighlight from 'rehype-highlight'
import { parseDocument } from 'yaml'
import DOMPurify from 'dompurify'
import JSZip from 'jszip'
import { bookFilename, bookFormat } from '../../shared/book-format'
import { fb2Source } from './fb2-source'

const xml = (value: string) => value.replace(/[&<>"']/g, char =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[char]!)
const markdownSchema = {
  ...defaultSchema,
  protocols: { ...defaultSchema.protocols, src: ['http', 'https', 'data'] }
}

// Adapt Markdown to the existing reading engine in memory. Never write a
// converted file beside the source, and keep all saved records keyed by its path.
export async function readBookSource(path: string, loadImages = true): Promise<Uint8Array> {
  if (bookFormat(path) === 'PDF') throw new Error('PDF requires the PDF reader')
  const bytes = await window.library.read(path)
  if (bookFormat(path) === 'EPUB') return bytes
  if (bookFormat(path) === 'FB2') return fb2Source(bytes, path)
  const source = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  if (!source.trim() || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(source)) {
    throw new Error('Expected a non-empty UTF-8 Markdown document')
  }
  let metadata: { title?: string, author?: string } = {}
  const frontmatter = /^---\r?\n([\s\S]*?)\r?\n(?:---|\.\.\.)(?:\r?\n|$)/.exec(source)
  if (frontmatter) {
    try {
      const yaml = parseDocument(frontmatter[1])
      if (!yaml.errors.length) {
        const value = yaml.toJS({ maxAliasCount: 50 })
        if (value && typeof value === 'object') metadata = {
          title: typeof value.title === 'string' ? value.title.trim() : undefined,
          author: typeof value.author === 'string' ? value.author.trim()
            : Array.isArray(value.author) ? value.author.filter((item: unknown) => typeof item === 'string').join(', ') : undefined
        }
      }
    } catch { /* Invalid metadata must not prevent reading the document. */ }
  }
  const markup = renderToStaticMarkup(<Markdown
    remarkPlugins={[remarkGfm, remarkFrontmatter]}
    rehypePlugins={[rehypeRaw, [rehypeSanitize, markdownSchema], [rehypeHighlight, { detect: false }]]}
    urlTransform={(url, key) => key === 'src' ? url : defaultUrlTransform(url)}
    components={{
    // Delay image loading until each resource has been validated and packaged.
    img: ({ src, alt, title, width, height }) =>
      <img data-reader-src={src} alt={alt || ''} title={title} width={width} height={height} />,
    source: () => null
  }}>{source}</Markdown>)
  const doc = new DOMParser().parseFromString(markup, 'text/html')
  const title = metadata.title || doc.querySelector('h1')?.textContent?.trim() || bookFilename(path)
  type Entry = { id: string, label: string, depth: number, children: Entry[] }
  const entries: Entry[] = []
  const stack: Entry[] = []
  const ids = new Set<string>()
  for (const heading of doc.querySelectorAll('h1,h2,h3,h4,h5,h6')) {
    const label = heading.textContent?.trim() || 'Untitled'
    const base = heading.id || label.toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, '').replace(/\s/g, '-') || 'section'
    let id = base
    for (let suffix = 1; ids.has(id); suffix++) id = `${base}-${suffix}`
    ids.add(id)
    heading.id = id
    const entry: Entry = { id, label, depth: Number(heading.tagName[1]), children: [] }
    while (stack.length && stack.at(-1)!.depth >= entry.depth) stack.pop()
    const siblings = stack.at(-1)?.children || entries
    siblings.push(entry)
    stack.push(entry)
  }
  const toc = (items: Entry[]): string => `<ol>${items.map(item =>
    `<li><a href="text.xhtml#${xml(item.id)}">${xml(item.label)}</a>${item.children.length ? toc(item.children) : ''}</li>`).join('')}</ol>`
  for (const anchor of doc.querySelectorAll('a[href^="#"]')) {
    const href = anchor.getAttribute('href')!
    let id = href.slice(1)
    try { id = decodeURIComponent(id) } catch { /* Keep literal IDs. */ }
    if (!doc.getElementById(id) && doc.getElementById(`user-content-${id}`)) {
      anchor.setAttribute('href', `#user-content-${id}`)
    }
  }
  // Preserve GFM column alignment even when the reader uses justified text.
  for (const cell of doc.querySelectorAll('th[align],td[align]')) {
    const align = cell.getAttribute('align')
    if (align && ['left', 'center', 'right'].includes(align)) cell.setAttribute('style', `text-align:${align}`)
  }
  for (const table of Array.from(doc.querySelectorAll('table'))) {
    const wrapper = doc.createElement('div')
    wrapper.className = 'markdown-table'
    wrapper.tabIndex = 0
    wrapper.setAttribute('role', 'region')
    wrapper.setAttribute('aria-label', 'Table')
    table.replaceWith(wrapper)
    wrapper.append(table)
  }
  const zip = new JSZip()
  const assets: string[] = []
  const images = Array.from(doc.querySelectorAll('img'))
  const resources = new Map<string, Promise<{ bytes: Uint8Array, type: string }>>()
  // Bound parallel work and total embedded bytes for image-heavy documents.
  let totalBytes = 0
  for (let start = 0; start < images.length; start += 4) {
    await Promise.all(images.slice(start, start + 4).map(async (image, offset) => {
      const index = start + offset
      const reference = image.getAttribute('data-reader-src') || ''
      image.removeAttribute('data-reader-src')
      let name = `images/${index}`
      image.setAttribute('src', name)
      if (!loadImages) return
      let asset: { bytes: Uint8Array, type: string }
      try {
        if (totalBytes >= 64 * 1024 * 1024) throw new Error('Document image budget exceeded')
        if (!resources.has(reference)) resources.set(reference, window.library.markdownImage(path, reference))
        asset = await resources.get(reference)!
        if (asset.type === 'image/svg+xml') {
          const clean = DOMPurify.sanitize(new TextDecoder().decode(asset.bytes), {
            USE_PROFILES: { svg: true, svgFilters: true },
            FORBID_TAGS: ['style', 'foreignObject', 'image', 'use', 'animate', 'animateMotion', 'animateTransform', 'set'],
            FORBID_ATTR: ['href', 'xlink:href', 'style']
          })
          const svg = new DOMParser().parseFromString(clean, 'image/svg+xml')
          if (svg.querySelector('parsererror') || svg.documentElement.localName !== 'svg') throw new Error('Invalid SVG')
          asset = { bytes: new TextEncoder().encode(clean), type: 'image/svg+xml' }
        }
        totalBytes += asset.bytes.byteLength
        if (totalBytes > 64 * 1024 * 1024) throw new Error('Document image budget exceeded')
      } catch {
        image.setAttribute('title', `Image unavailable: ${image.getAttribute('alt') || reference}`)
        const label = xml((image.getAttribute('alt') || 'Image unavailable').slice(0, 100))
        asset = { type: 'image/svg+xml', bytes: new TextEncoder().encode(
          `<svg xmlns="http://www.w3.org/2000/svg" width="480" height="48" viewBox="0 0 480 48"><rect width="480" height="48" fill="#e5e5e5"/><text x="12" y="30" font-size="16" fill="#333">[${label}]</text></svg>`) }
      }
      name += `.${asset.type === 'image/svg+xml' ? 'svg' : asset.type.slice('image/'.length)}`
      image.setAttribute('src', name)
      zip.file(name, asset.bytes)
      assets[index] = `<item id="image-${index}" href="${name}" media-type="${asset.type}"/>`
    }))
  }
  const serializer = new XMLSerializer()
  const content = Array.from(doc.body.childNodes, node => serializer.serializeToString(node)).join('')
  const xhtml = (body: string) => `<?xml version="1.0" encoding="utf-8"?>
    <html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops">
    <head><title>${xml(title)}</title><style>
    body { overflow-wrap: anywhere; }
    pre { white-space: pre; overflow-x: auto; padding: 1em; border: 1px solid; border-radius: 6px; }
    code { font-family: Consolas, monospace; font-size: .9em; }
    blockquote { border-left: 3px solid; margin-left: 0; padding-left: 1em; opacity: .85; }
    a { text-decoration: underline; }
    img { max-width: 100%; height: auto; object-fit: contain; }
    .markdown-table { overflow-x: auto; margin: 1em 0; }
    table { border-collapse: collapse; min-width: 50%; }
    th, td { border: 1px solid; padding: .5em .8em; }
    th { font-weight: bold; }
    .contains-task-list { list-style: none; padding-left: 1.5em; }
    input[type=checkbox] { margin-right: .5em; }
    details { border: 1px solid; padding: .5em; margin: .8em 0; }
    summary { cursor: pointer; font-weight: bold; }
    hr { border: 0; border-top: 1px solid; margin: 1.5em 0; }
    .hljs-keyword, .hljs-selector-tag, .hljs-literal { color: var(--syntax-keyword, #9c36b5) !important; font-weight: bold; }
    .hljs-string, .hljs-attr { color: var(--syntax-string, #287b39) !important; }
    .hljs-number, .hljs-built_in { color: var(--syntax-number, #b45309) !important; }
    .hljs-comment { font-style: italic; opacity: .7; }
    .hljs-title { color: var(--syntax-title, #2464c4) !important; }
    </style></head><body>${body}</body></html>`
  zip.file('mimetype', 'application/epub+zip')
  zip.file('META-INF/container.xml', `<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`)
  zip.file('book.opf', `<?xml version="1.0" encoding="utf-8"?>
    <package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id">
    <metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">markdown-document</dc:identifier><dc:title>${xml(title)}</dc:title><dc:creator>${xml(metadata.author || '')}</dc:creator><dc:language>und</dc:language><meta property="dcterms:modified">2000-01-01T00:00:00Z</meta></metadata>
    <manifest><item id="text" href="text.xhtml" media-type="application/xhtml+xml"/><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>${assets.join('')}</manifest>
    <spine><itemref idref="text"/></spine></package>`)
  zip.file('text.xhtml', xhtml(content))
  zip.file('nav.xhtml', xhtml(`<nav epub:type="toc">${entries.length ? toc(entries) : `<ol><li><a href="text.xhtml">${xml(title)}</a></li></ol>`}</nav>`))
  return zip.generateAsync({ type: 'uint8array', compression: 'STORE' })
}
