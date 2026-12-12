export function bookFormat(path: string): 'EPUB' | 'Markdown' | 'FB2' | 'PDF' {
  return /\.pdf$/i.test(path) ? 'PDF' : /\.fb2(?:\.zip)?$/i.test(path) ? 'FB2' : /\.(md|markdown)$/i.test(path) ? 'Markdown' : 'EPUB'
}

export function supportedBook(path: string): boolean {
  return /\.(epub|md|markdown|fb2(?:\.zip)?|pdf)$/i.test(path)
}

export function bookFilename(path: string): string {
  return path.split(/[\\/]/).pop()?.replace(/\.(epub|md|markdown|fb2(?:\.zip)?|pdf)$/i, '') || path
}
