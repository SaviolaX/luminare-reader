export const readingStatuses = { unread: 'Not started', reading: 'Reading', finished: 'Finished' } as const
export type BookStatus = { reading: keyof typeof readingStatuses, favorite: boolean }

export function loadBookStatus(path: string): BookStatus {
  try {
    const saved = JSON.parse(localStorage.getItem(`book-status:${path}`) || 'null')
    return {
      reading: saved && Object.hasOwn(readingStatuses, saved.reading) ? saved.reading : 'unread',
      favorite: saved?.favorite === true
    }
  } catch { return { reading: 'unread', favorite: false } }
}

export function saveBookStatus(path: string, status: BookStatus): void {
  localStorage.setItem(`book-status:${path}`, JSON.stringify(status))
}
