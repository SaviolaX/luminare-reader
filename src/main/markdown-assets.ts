import { readFile, realpath, stat } from 'node:fs/promises'
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path'

const maxBytes = 10 * 1024 * 1024

function imageType(bytes: Buffer): string {
  if (bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return 'image/png'
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg'
  if (/^GIF8[79]a/.test(bytes.toString('ascii', 0, 6))) return 'image/gif'
  if (bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') return 'image/webp'
  if (bytes.toString('ascii', 4, 8) === 'ftyp' && /avif|avis/.test(bytes.toString('ascii', 8, 32))) return 'image/avif'
  if (/^\s*(?:<\?xml[^>]*>\s*)?(?:<!--[\s\S]*?-->\s*)*<svg[\s>]/i.test(bytes.toString('utf8'))) return 'image/svg+xml'
  throw new Error('Unsupported image')
}

export async function readMarkdownImage(bookPath: string, reference: string): Promise<{ bytes: Uint8Array, type: string }> {
  let bytes: Buffer
  if (/^https?:\/\//i.test(reference)) {
    const url = new URL(reference)
    if (url.username || url.password) throw new Error('Invalid image URL')
    // Node fetch has no browser cookies or access to the user's authenticated sessions.
    const response = await fetch(url, { signal: AbortSignal.timeout(10000), credentials: 'omit' })
    if (!response.ok || !response.body) throw new Error('Image unavailable')
    const reader = response.body.getReader()
    const chunks: Uint8Array[] = []
    let size = 0
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        size += value.length
        if (size > maxBytes) throw new Error('Image exceeds 10 MB')
        chunks.push(value)
      }
    } finally { await reader.cancel().catch(() => {}) }
    bytes = Buffer.concat(chunks)
  } else if (/^data:image\/(?:png|jpeg|gif|webp|avif|svg\+xml);base64,/i.test(reference)) {
    bytes = Buffer.from(reference.slice(reference.indexOf(',') + 1), 'base64')
  } else {
    const decoded = decodeURIComponent(reference.split(/[?#]/)[0])
    if (!decoded || /[:\0]/.test(decoded) || isAbsolute(decoded) || /^[\\/]/.test(decoded)) throw new Error('Invalid image path')
    const root = await realpath(dirname(bookPath))
    const file = await realpath(resolve(root, decoded))
    const child = relative(root, file)
    if (child === '..' || child.startsWith(`..${sep}`) || isAbsolute(child)) throw new Error('Image outside document folder')
    const info = await stat(file)
    if (!info.isFile() || info.size > maxBytes) throw new Error('Invalid image file')
    bytes = await readFile(file)
  }
  if (!bytes.length || bytes.length > maxBytes) throw new Error('Image exceeds 10 MB or is empty')
  return { bytes: new Uint8Array(bytes), type: imageType(bytes) }
}
