import { getDocument, GlobalWorkerOptions } from 'pdfjs-dist'
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'

GlobalWorkerOptions.workerSrc = workerUrl

export function loadPdf(data: Uint8Array) {
  const assets = new URL('./pdf-assets/', document.baseURI).href
  // Only rendering/text extraction: never run PDF actions, scripts or attachments.
  return getDocument({
    data,
    cMapUrl: `${assets}cmaps/`, cMapPacked: true,
    standardFontDataUrl: `${assets}standard_fonts/`,
    wasmUrl: `${assets}wasm/`
  })
}

export async function pdfMetadata(path: string): Promise<{ title: string, author: string }> {
  const task = loadPdf(await window.library.read(path))
  try {
    const pdf = await task.promise
    const { info } = await pdf.getMetadata()
    const data = info as Record<string, unknown>
    return { title: typeof data.Title === 'string' ? data.Title : '', author: typeof data.Author === 'string' ? data.Author : '' }
  } finally { await task.destroy() }
}
