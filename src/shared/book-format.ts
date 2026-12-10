export function bookFormat(path: string): 'EPUB' | 'Markdown' {
  return /\.(md|markdown)$/i.test(path) ? 'Markdown' : 'EPUB'
}

export function supportedBook(path: string): boolean {
  return /\.(epub|md|markdown)$/i.test(path)
}

export function bookFilename(path: string): string {
  return path.split(/[\\/]/).pop()?.replace(/\.(epub|md|markdown)$/i, '') || path
}
