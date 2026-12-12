import { readHighlights } from './highlights'

type Rect = [number, number, number, number]
export type PdfAnchor = { page: number, rects: Rect[] }[]
export type PdfHighlight = { target: string, text: string, pages: PdfAnchor }
const prefix = 'pdf:highlight:'

export function parsePdfHighlight(target: string): PdfAnchor | null {
  if (!target.startsWith(prefix) || target.length > 60000) return null
  try {
    const value = JSON.parse(target.slice(prefix.length))
    if (value.v !== 1 || !Array.isArray(value.pages) || !value.pages.length || value.pages.length > 20) return null
    if (!value.pages.every((entry: { page: number, rects: Rect[] }) =>
      entry && Number.isInteger(entry.page) && entry.page > 0 &&
      Array.isArray(entry.rects) && entry.rects.length > 0 && entry.rects.length <= 500 &&
      entry.rects.every(rect => Array.isArray(rect) && rect.length === 4 &&
        rect.every(n => typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= 1) &&
        rect[2] > 0 && rect[3] > 0 && rect[0] + rect[2] <= 1.00001 && rect[1] + rect[3] <= 1.00001))) return null
    return value.pages
  } catch { return null }
}

export function readPdfHighlights(path: string): PdfHighlight[] {
  return readHighlights(path).flatMap(item => {
    const pages = parsePdfHighlight(item.cfi)
    return pages ? [{ target: item.cfi, text: item.text, pages }] : []
  })
}

export function capturePdfHighlight(root: HTMLElement): { target: string, text: string, page: number } | null {
  const selection = window.getSelection()
  if (!selection?.rangeCount || selection.isCollapsed) return null
  const range = selection.getRangeAt(0)
  if (!root.contains(range.startContainer) || !root.contains(range.endContainer)) return null
  const pages: PdfAnchor = []
  const fragments: string[] = []
  for (const slot of root.querySelectorAll<HTMLElement>('.pdf-page[data-rendered="true"]')) {
    const layer = slot.querySelector('.textLayer')
    if (!layer || !range.intersectsNode(layer)) continue
    const bounds = slot.getBoundingClientRect()
    const rects: Rect[] = []
    const walker = document.createTreeWalker(layer, NodeFilter.SHOW_TEXT)
    let node: Node | null
    while ((node = walker.nextNode())) {
      if (!node.textContent?.trim() || !range.intersectsNode(node)) continue
      const part = document.createRange()
      part.selectNodeContents(node)
      if (node === range.startContainer) part.setStart(node, range.startOffset)
      if (node === range.endContainer) part.setEnd(node, range.endOffset)
      if (part.collapsed) continue
      fragments.push(part.toString())
      for (const rect of part.getClientRects()) {
        const x = Math.max(0, (rect.left - bounds.left) / bounds.width)
        const y = Math.max(0, (rect.top - bounds.top) / bounds.height)
        const w = Math.min(1 - x, rect.width / bounds.width)
        const h = Math.min(1 - y, rect.height / bounds.height)
        if (w <= 0 || h <= 0) continue
        const normalized = [x, y, w, h].map(n => Math.round(n * 1e6) / 1e6) as Rect
        if (!rects.some(previous => previous.every((n, i) => n === normalized[i]))) rects.push(normalized)
      }
    }
    if (rects.length) pages.push({ page: Number(slot.dataset.page), rects })
  }
  const text = fragments.join(' ').trim()
  const target = prefix + JSON.stringify({ v: 1, pages })
  if (!text || !pages.length) return null
  if (!parsePdfHighlight(target)) throw new Error('Selection is too large. Highlight a shorter passage.')
  return { target, text, page: pages[0].page }
}

export function paintPdfHighlights(slot: HTMLElement, items: PdfHighlight[]): void {
  slot.querySelector('.pdf-highlight-layer')?.remove()
  const overlay = document.createElement('div')
  overlay.className = 'pdf-highlight-layer'
  overlay.setAttribute('aria-hidden', 'true')
  for (const item of items) {
    for (const entry of item.pages.filter(entry => entry.page === Number(slot.dataset.page))) {
      for (const [x, y, width, height] of entry.rects) {
        const mark = document.createElement('div')
        mark.className = 'pdf-highlight'
        mark.style.cssText = `left:${x * 100}%;top:${y * 100}%;width:${width * 100}%;height:${height * 100}%`
        overlay.append(mark)
      }
    }
  }
  slot.append(overlay)
}
