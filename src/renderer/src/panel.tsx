import { useEffect, useRef, type ReactNode, type RefObject } from 'react'

export function Icon({ name }: { name: 'close' | 'settings' | 'search' | 'contents' | 'notes' | 'highlights' }) {
  const paths = {
    close: 'M6 6l12 12M18 6L6 18',
    settings: 'M4 7h16M4 17h16M8 4v6M16 14v6',
    search: 'M21 21l-6-6M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0',
    contents: 'M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01',
    notes: 'M14 3H5v18h14V10M10 14l2-5 7-7 3 3-7 7-5 2',
    highlights: 'M5 15l9-12 6 5-9 12-6-5M5 15l-2 6 8-1M3 23h18'
  }
  return <svg className="ui-icon" width="18" height="18" viewBox="0 0 24 24" fill="none"
    stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d={paths[name]} />
  </svg>
}

// EPUB documents dispatch these events because iframe input does not bubble.
export function usePanelDismiss(ref: RefObject<HTMLElement | null>, close: (restoreFocus: boolean) => void,
  trigger?: RefObject<HTMLElement | null>) {
  const latest = useRef(close)
  latest.current = close
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented) {
        latest.current(true)
      }
    }
    const pointer = (event: PointerEvent) => {
      const target = event.target as Node
      if (!ref.current?.contains(target) && !trigger?.current?.contains(target)) latest.current(false)
    }
    const bookPointer = () => latest.current(false)
    const bookEscape = () => latest.current(true)
    document.addEventListener('keydown', key)
    document.addEventListener('pointerdown', pointer)
    document.addEventListener('book-pointerdown', bookPointer)
    document.addEventListener('book-escape', bookEscape)
    return () => {
      document.removeEventListener('keydown', key)
      document.removeEventListener('pointerdown', pointer)
      document.removeEventListener('book-pointerdown', bookPointer)
      document.removeEventListener('book-escape', bookEscape)
    }
  }, [ref, trigger])
}

export function SettingsPanel({ className, children, onOpen }: {
  className: string, children: ReactNode, onOpen?: () => void
}) {
  const ref = useRef<HTMLDetailsElement>(null)
  usePanelDismiss(ref, restore => {
    if (!ref.current?.open) return
    ref.current.open = false
    if (restore) ref.current.querySelector('summary')?.focus()
  })
  return <details ref={ref} className={`reader-settings ${className}`} onToggle={event => {
    if (event.currentTarget.open) onOpen?.()
  }}>
    <summary className="back" aria-label="Settings" title="Settings"><Icon name="settings" /> <span>Settings</span></summary>
    {children}
  </details>
}
