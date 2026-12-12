import { useEffect, useRef, type RefObject } from 'react'
import { TextLayer, type PDFDocumentProxy, type RenderTask } from 'pdfjs-dist'
import { paintPdfHighlights, type PdfHighlight } from './pdf-highlights'

export type PdfPosition = {
  page: number, zoom: string, top: number, left: number,
  continuous?: boolean, theme?: 'light' | 'dark'
}

// Reserve each page's exact size, but keep canvas/text only near the viewport.
export function PdfPages({ pdf, zoom, width, scroll, position, highlights, onChange, onLoading, onError }: {
  pdf: PDFDocumentProxy, zoom: string, width: number,
  scroll: RefObject<HTMLDivElement | null>, position: RefObject<PdfPosition>,
  highlights: PdfHighlight[],
  onChange: () => void, onLoading: (loading: boolean) => void, onError: (message: string) => void
}) {
  const surface = useRef<HTMLDivElement>(null)
  const callbacks = useRef({ onChange, onLoading, onError })
  callbacks.current = { onChange, onLoading, onError }
  const savedHighlights = useRef(highlights)
  savedHighlights.current = highlights
  useEffect(() => {
    surface.current?.querySelectorAll<HTMLElement>('.pdf-page[data-rendered="true"]')
      .forEach(slot => paintPdfHighlights(slot, highlights))
  }, [highlights])
  useEffect(() => {
    const root = scroll.current!
    const host = surface.current!
    let cancelled = false
    let observer: IntersectionObserver | undefined
    let active = false
    const offsets: number[] = []
    const heights: number[] = []
    const cleanups = new Map<number, () => void>()
    const anchor = { ...position.current }
    callbacks.current.onLoading(true)
    host.replaceChildren()

    function changed(): void {
      if (!active) return
      const top = Math.max(0, root.scrollTop - 20)
      let index = 0
      while (index + 1 < offsets.length && offsets[index + 1] <= top + 1) index++
      position.current = { ...position.current, page: index + 1, zoom, continuous: true,
        top: Math.max(0, Math.min(1, (top - offsets[index]) / heights[index])),
        left: root.scrollLeft / Math.max(1, root.scrollWidth - root.clientWidth) }
      callbacks.current.onChange()
    }
    function scrolled(): void {
      changed()
    }
    async function build(): Promise<void> {
      try {
        const sizes: { width: number, height: number, scale: number }[] = []
        let total = 0
        for (let number = 1; number <= pdf.numPages; number++) {
          const source = await pdf.getPage(number)
          if (cancelled) return
          const base = source.getViewport({ scale: 1 })
          const scale = zoom === 'fit' ? width / base.width : Number(zoom)
          const viewport = source.getViewport({ scale })
          offsets.push(total)
          heights.push(viewport.height)
          sizes.push({ width: viewport.width, height: viewport.height, scale })
          total += viewport.height + 20
        }
        const fullWidth = Math.max(width, ...sizes.map(size => size.width))
        host.style.width = `${fullWidth}px`
        host.style.height = `${total}px`
        const slots = sizes.map((size, index) => {
          const slot = document.createElement('div')
          slot.className = 'pdf-page'
          slot.dataset.page = String(index + 1)
          slot.setAttribute('aria-label', `Page ${index + 1}`)
          slot.style.cssText = `width:${size.width}px;height:${size.height}px;top:${offsets[index]}px;left:${(fullWidth - size.width) / 2}px`
          slot.style.setProperty('--scale-factor', String(size.scale))
          slot.style.setProperty('--total-scale-factor', String(size.scale))
          host.append(slot)
          return slot
        })
        const index = Math.min(anchor.page, sizes.length) - 1
        // Old positions measured the scrollable part of a single page.
        const fraction = anchor.continuous ? anchor.top
          : anchor.top * Math.max(0, heights[index] + 40 - root.clientHeight) / heights[index]
        root.scrollTop = offsets[index] + 20 + fraction * heights[index]
        root.scrollLeft = anchor.left * Math.max(0, root.scrollWidth - root.clientWidth)
        active = true
        changed()
        observer = new IntersectionObserver(entries => {
          for (const entry of entries) {
            const slot = entry.target as HTMLDivElement
            const number = Number(slot.dataset.page)
            if (!entry.isIntersecting) {
              cleanups.get(number)?.()
              cleanups.delete(number)
              continue
            }
            if (cleanups.has(number)) continue
            let stopped = false
            let render: RenderTask | undefined
            let text: TextLayer | undefined
            cleanups.set(number, () => {
              stopped = true
              render?.cancel()
              text?.cancel()
              slot.replaceChildren()
              delete slot.dataset.rendered
            })
            void (async () => {
              try {
                const source = await pdf.getPage(number)
                if (cancelled || stopped) return
                const viewport = source.getViewport({ scale: sizes[number - 1].scale })
                const ratio = Math.min(devicePixelRatio || 1, 2, Math.sqrt(16_000_000 / (viewport.width * viewport.height)))
                const canvas = document.createElement('canvas')
                canvas.width = Math.max(1, Math.floor(viewport.width * ratio))
                canvas.height = Math.max(1, Math.floor(viewport.height * ratio))
                canvas.style.width = `${viewport.width}px`
                canvas.style.height = `${viewport.height}px`
                canvas.setAttribute('aria-label', `Page ${number}`)
                const layer = document.createElement('div')
                layer.className = 'textLayer'
                slot.append(canvas, layer)
                render = source.render({ canvas, viewport, transform: [ratio, 0, 0, ratio, 0, 0] })
                await render.promise
                if (cancelled || stopped) return
                text = new TextLayer({ textContentSource: source.streamTextContent(), container: layer, viewport })
                await text.render()
                if (cancelled || stopped) return
                slot.dataset.rendered = 'true'
                paintPdfHighlights(slot, savedHighlights.current)
                callbacks.current.onLoading(false)
              } catch {
                if (!cancelled && !stopped) {
                  callbacks.current.onError(`Could not display PDF page ${number}. Reopen the book to retry.`)
                  callbacks.current.onLoading(false)
                }
              }
            })()
          }
        }, { root, rootMargin: '600px 0px' })
        slots.forEach(slot => observer!.observe(slot))
      } catch {
        if (!cancelled) {
          callbacks.current.onError('Could not prepare PDF pages. Reopen the book to retry.')
          callbacks.current.onLoading(false)
        }
      }
    }
    root.addEventListener('scroll', scrolled)
    void build()
    return () => {
      cancelled = true
      root.removeEventListener('scroll', scrolled)
      observer?.disconnect()
      cleanups.forEach(cleanup => cleanup())
    }
  }, [pdf, zoom, width, scroll, position])
  return <div className="pdf-pages" ref={surface} />
}
