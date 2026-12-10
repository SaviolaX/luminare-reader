import JSZip from 'jszip'
import { bookFilename } from '../../shared/book-format'

const namespace = 'http://www.gribuser.ru/xml/fictionbook/2.0'
const maxDocumentBytes = 64 * 1024 * 1024
const escapeXml = (value: string): string => value.replace(/[&<>"']/g, char =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[char]!)
const children = (element: Element, name: string): Element[] =>
  Array.from(element.children).filter(child => child.localName === name && child.namespaceURI === element.namespaceURI)
const child = (element: Element | undefined, name: string): Element | undefined => element && children(element, name)[0]
const text = (element: Element | undefined): string => element?.textContent?.replace(/\s+/g, ' ').trim() || ''
const href = (element: Element): string => element.getAttributeNS('http://www.w3.org/1999/xlink', 'href') || element.getAttribute('href') || ''

async function unpack(bytes: Uint8Array, path: string): Promise<Uint8Array> {
  if (bytes.byteLength > maxDocumentBytes) throw new Error('FB2 file exceeds 64 MB')
  if (!/\.fb2\.zip$/i.test(path)) return bytes
  const archive = await JSZip.loadAsync(bytes)
  const books = Object.values(archive.files).filter(file => !file.dir && /\.fb2$/i.test(file.name))
  if (books.length !== 1) throw new Error('An FB2 ZIP must contain exactly one FB2 document')
  // Count decompressed bytes as they arrive instead of allocating an unbounded ZIP entry.
  return new Promise((resolve, reject) => {
    const chunks: Uint8Array[] = []
    let size = 0
    // JSZip exposes this streaming API at runtime but omits it from JSZipObject's types.
    const file = books[0] as typeof books[number] & {
      internalStream(type: 'uint8array'): JSZip.JSZipStreamHelper<Uint8Array>
    }
    const stream = file.internalStream('uint8array')
    stream.on('data', chunk => {
      size += chunk.length
      if (size > maxDocumentBytes) {
        stream.pause()
        reject(new Error('Uncompressed FB2 exceeds 64 MB'))
      } else chunks.push(chunk)
    }).on('error', reject).on('end', () => {
      const result = new Uint8Array(size)
      let offset = 0
      for (const chunk of chunks) { result.set(chunk, offset); offset += chunk.length }
      resolve(result)
    }).resume()
  })
}

function decodeXml(bytes: Uint8Array): string {
  let encoding = 'utf-8'
  if ((bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0x3c && bytes[1] === 0)) encoding = 'utf-16le'
  else if ((bytes[0] === 0xfe && bytes[1] === 0xff) || (bytes[0] === 0 && bytes[1] === 0x3c)) encoding = 'utf-16be'
  else {
    const declaration = new TextDecoder('ascii').decode(bytes.subarray(0, 256))
    encoding = /^\s*(?:\uFEFF)?<\?xml\b[^>]*\bencoding\s*=\s*["']([^"']+)["']/i.exec(declaration)?.[1] || encoding
  }
  const source = new TextDecoder(encoding, { fatal: true }).decode(bytes)
  if (/<!DOCTYPE|<!ENTITY/i.test(source)) throw new Error('FB2 document types and entities are not supported')
  return source
}

function image(bytes: Uint8Array): { type: string, extension: string } | undefined {
  if ([137, 80, 78, 71, 13, 10, 26, 10].every((value, index) => bytes[index] === value)) return { type: 'image/png', extension: 'png' }
  if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return { type: 'image/jpeg', extension: 'jpg' }
  const signature = new TextDecoder('ascii').decode(bytes.subarray(0, 12))
  if (/^GIF8[79]a/.test(signature)) return { type: 'image/gif', extension: 'gif' }
  if (signature.startsWith('RIFF') && signature.slice(8) === 'WEBP') return { type: 'image/webp', extension: 'webp' }
  return undefined
}

type TocEntry = { id: string, label: string, children: TocEntry[] }

export async function fb2Source(input: Uint8Array, path: string): Promise<Uint8Array> {
  const source = decodeXml(await unpack(input, path))
  const doc = new DOMParser().parseFromString(source, 'application/xml')
  const root = doc.documentElement
  if (doc.querySelector('parsererror') || root.localName !== 'FictionBook' ||
    (root.namespaceURI && root.namespaceURI !== namespace)) throw new Error('Invalid FictionBook XML')
  const bodies = children(root, 'body')
  if (!bodies.length || !bodies.some(body => text(body) || body.getElementsByTagNameNS(root.namespaceURI, 'image').length)) {
    throw new Error('FB2 has no readable body')
  }
  const info = child(child(root, 'description'), 'title-info')
  const title = text(child(info, 'book-title')) || bookFilename(path)
  const author = (info ? children(info, 'author') : []).map(person =>
    ['first-name', 'middle-name', 'last-name'].map(name => text(child(person, name))).filter(Boolean).join(' ') ||
    text(child(person, 'nickname'))).filter(Boolean).join(', ')
  const language = text(child(info, 'lang')) || 'und'
  const zip = new JSZip()
  const manifest: string[] = []
  const images = new Map<string, string>()
  const coverReference = href(child(child(info, 'coverpage'), 'image') || doc.createElement('image')).replace(/^#/, '')
  let coverId = ''
  for (const [index, binary] of children(root, 'binary').entries()) {
    const id = binary.getAttribute('id')
    if (!id || images.has(id)) continue
    try {
      const base64 = (binary.textContent || '').replace(/\s/g, '')
      if (base64.length > 14 * 1024 * 1024) continue
      const raw = atob(base64)
      if (raw.length > 10 * 1024 * 1024) continue
      const bytes = Uint8Array.from(raw, char => char.charCodeAt(0))
      const format = image(bytes)
      if (!format) continue
      const file = `images/${index}.${format.extension}`
      const itemId = `image-${index}`
      images.set(id, file)
      zip.file(file, bytes)
      if (id === coverReference) coverId = itemId
      manifest.push(`<item id="${itemId}" href="${file}" media-type="${format.type}"${id === coverReference ? ' properties="cover-image"' : ''}/>`)
    } catch { /* A damaged illustration must not hide the book's text. */ }
  }

  // Map source IDs to safe unique XHTML IDs, retaining all internal references.
  const ids = new Map<Element, string>()
  const targets = new Map<string, string>()
  let sequence = 0
  for (const element of Array.from(root.getElementsByTagName('*'))) {
    if (element.namespaceURI !== root.namespaceURI) continue
    if (element.hasAttribute('id') || ['body', 'section'].includes(element.localName)) {
      const id = `fb2-${sequence++}`
      ids.set(element, id)
      const original = element.getAttribute('id')
      if (original && !targets.has(original)) targets.set(original, id)
    }
  }
  let sectionNumber = 0
  const sections = (element: Element): TocEntry[] => children(element, 'section').map(section => ({
    id: ids.get(section)!,
    label: text(child(section, 'title')) || `Section ${++sectionNumber}`,
    children: sections(section)
  }))
  const toc: TocEntry[] = bodies.map((body, index) => ({
    id: ids.get(body)!,
    label: text(child(body, 'title')) || (body.getAttribute('name') === 'notes' ? 'Notes' : body.getAttribute('name')) ||
      (index === 0 ? title : `Part ${index + 1}`),
    children: sections(body)
  }))
  const tags: Record<string, string> = {
    body: 'section', section: 'section', p: 'p', subtitle: 'h6',
    strong: 'strong', emphasis: 'em', strikethrough: 's', sub: 'sub', sup: 'sup',
    code: 'code', cite: 'blockquote', epigraph: 'blockquote', poem: 'div', stanza: 'div',
    v: 'p', 'text-author': 'p', date: 'p', annotation: 'aside',
    table: 'table', tr: 'tr', td: 'td', th: 'th', style: 'span'
  }
  function render(node: Node, depth = 0): string {
    if (node.nodeType === Node.TEXT_NODE) return escapeXml(node.textContent || '')
    if (node.nodeType !== Node.ELEMENT_NODE) return ''
    const element = node as Element
    if (element.namespaceURI !== root.namespaceURI) return ''
    const name = element.localName
    const id = ids.get(element)
    const identity = id ? ` id="${id}"` : ''
    const inner = () => Array.from(element.childNodes, item => render(item, depth + (name === 'section' ? 1 : 0))).join('')
    if (name === 'image') {
      const reference = href(element)
      const file = reference.startsWith('#') ? images.get(reference.slice(1)) : undefined
      const alt = escapeXml(element.getAttribute('alt') || element.getAttribute('title') || 'Illustration')
      return file ? `<img${identity} src="${file}" alt="${alt}"/>` :
        `<span${identity} class="missing-image" title="Image unavailable">[${alt}]</span>`
    }
    if (name === 'a') {
      const reference = href(element).trim()
      let target: string | undefined
      if (reference.startsWith('#')) {
        let original = reference.slice(1)
        try { original = decodeURIComponent(original) } catch { /* Literal IDs. */ }
        const mapped = targets.get(original)
        if (mapped) target = `#${mapped}`
      } else if (/^(https?:\/\/|mailto:)/i.test(reference)) target = reference
      return target ? `<a${identity} href="${escapeXml(target)}"${element.getAttribute('type') === 'note' ? ' epub:type="noteref"' : ''}>${inner()}</a>` :
        `<span${identity}>${inner()}</span>`
    }
    if (name === 'empty-line') return `<div${identity} class="empty-line"><br/></div>`
    if (name === 'title') {
      const level = Math.min(6, depth + 1)
      const lines = Array.from(element.childNodes, item => {
        if (item.nodeType === Node.ELEMENT_NODE && (item as Element).localName === 'p') {
          const line = item as Element
          return `<span${ids.has(line) ? ` id="${ids.get(line)}"` : ''}>${Array.from(line.childNodes, value => render(value, depth)).join('')}</span><br/>`
        }
        return render(item, depth)
      }).join('')
      return `<h${level}${identity}>${lines}</h${level}>`
    }
    const tag = tags[name]
    if (!tag) return ''
    let attributes = identity
    if (['poem', 'stanza', 'v', 'text-author'].includes(name)) attributes += ` class="fb2-${name}"`
    if (name === 'td' || name === 'th') {
      for (const attribute of ['colspan', 'rowspan']) {
        const value = element.getAttribute(attribute) || ''
        if (/^[1-9]\d?$/.test(value)) attributes += ` ${attribute}="${value}"`
      }
      const align = element.getAttribute('align')
      if (align && ['left', 'center', 'right'].includes(align)) attributes += ` style="text-align:${align}"`
    }
    return `<${tag}${attributes}>${inner()}</${tag}>`
  }
  const navigation = (entries: TocEntry[]): string => `<ol>${entries.map(entry =>
    `<li><a href="text.xhtml#${entry.id}">${escapeXml(entry.label)}</a>${entry.children.length ? navigation(entry.children) : ''}</li>`).join('')}</ol>`
  const xhtml = (content: string): string => `<?xml version="1.0" encoding="utf-8"?>
    <html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="${escapeXml(language)}">
    <head><title>${escapeXml(title)}</title><style>
    body { overflow-wrap: anywhere; } img { max-width: 100%; height: auto; }
    h1,h2,h3,h4,h5,h6 { line-height: 1.3; } a { text-decoration: underline; }
    blockquote { margin: 1em 2em; } .fb2-poem { margin: 1em 2em; }
    .fb2-stanza { margin-bottom: 1em; } p.fb2-v { margin-bottom: 0 !important; }
    .fb2-text-author { font-style: italic; } table { border-collapse: collapse; }
    td,th { border: 1px solid; padding: .4em .6em; } .missing-image { font-style: italic; }
    </style></head><body>${content}</body></html>`
  zip.file('mimetype', 'application/epub+zip')
  zip.file('META-INF/container.xml', `<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`)
  zip.file('book.opf', `<?xml version="1.0" encoding="utf-8"?>
    <package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id">
    <metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">fb2-document</dc:identifier>
    <dc:title>${escapeXml(title)}</dc:title><dc:creator>${escapeXml(author)}</dc:creator><dc:language>${escapeXml(language)}</dc:language>
    <meta property="dcterms:modified">2000-01-01T00:00:00Z</meta>${coverId ? `<meta name="cover" content="${coverId}"/>` : ''}</metadata>
    <manifest><item id="text" href="text.xhtml" media-type="application/xhtml+xml"/><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>${manifest.join('')}</manifest>
    <spine><itemref idref="text"/></spine></package>`)
  zip.file('text.xhtml', xhtml(bodies.map(body => render(body)).join('')))
  zip.file('nav.xhtml', xhtml(`<nav epub:type="toc">${navigation(toc)}</nav>`))
  return zip.generateAsync({ type: 'uint8array', compression: 'STORE' })
}
