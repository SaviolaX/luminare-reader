export function bookFormat(path: string): 'EPUB' | 'Markdown' | 'FB2' {
  return /\.fb2(?:\.zip)?$/i.test(path) ? 'FB2' : /\.(md|markdown)$/i.test(path) ? 'Markdown' : 'EPUB'
}

export function supportedBook(path: string): boolean {
  return /\.(epub|md|markdown|fb2(?:\.zip)?)$/i.test(path)
}

export function bookFilename(path: string): string {
  return path.split(/[\\/]/).pop()?.replace(/\.(epub|md|markdown|fb2(?:\.zip)?)$/i, '') || path
}
