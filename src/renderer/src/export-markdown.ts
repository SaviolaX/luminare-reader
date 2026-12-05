type ExportEntry = {
  kind: 'note' | 'highlight', path: string, target: string, text: string,
  bookTitle: string, chapter: string
}

function literal(text: string): string {
  return text.replace(/\\/g, '\\\\').replace(/([`*_{}\[\]()#+.!|<>~-])/g, '\\$1')
}

export function exportMarkdown(entries: ExportEntry[]): string {
  const groups = new Map<string, ExportEntry[]>()
  for (const entry of entries) {
    const group = groups.get(entry.path) || []
    group.push(entry)
    groups.set(entry.path, group)
  }
  const sections = ['# Notes & Highlights']
  for (const [path, group] of groups) {
    sections.push(`## ${literal(group[0].bookTitle.replace(/\s+/g, ' '))}\n\nFile: ${literal(path)}`)
    for (const entry of group) {
      if (entry.kind === 'note') {
        sections.push(`### Note — ${literal(entry.chapter.replace(/\s+/g, ' '))}\n\n${entry.text.trim()}`)
      } else {
        const quote = entry.text.replace(/\r\n?/g, '\n').split('\n').map(line => `> ${literal(line)}`).join('\n')
        sections.push(`### Highlight\n\n${quote}\n\nLocation: ${literal(entry.target)}`)
      }
    }
  }
  return sections.join('\n\n') + '\n'
}
