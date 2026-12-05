import { useState } from 'react'

export function BackupControls({ onRestored }: { onRestored: () => void }) {
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  async function run(restore: boolean) {
    setBusy(true)
    setMessage('')
    setError('')
    try {
      if (restore) {
        if (await window.library.restoreBackup()) onRestored()
        else setMessage('Restore canceled. No data changed.')
      } else {
        const path = await window.library.createBackup()
        setMessage(path ? `Backup saved: ${path}` : 'Backup canceled.')
      }
    } catch {
      setError('Could not complete the backup operation. Close other reader windows and check the file, available disk space and permissions. Only Luminare backup version 1 (up to 128 MB) is supported.')
    } finally { setBusy(false) }
  }
  return <section className="backup-controls" aria-label="Backup and restore" aria-busy={busy}>
    <h3>Backup &amp; restore</h3>
    <p className="muted">Save library paths, notes, highlights, covers and reading settings. EPUB files are not included. Close other reader windows first.</p>
    <button className="back" disabled={busy} onClick={() => void run(false)}>Create backup…</button>
    <button className="back" disabled={busy} onClick={() => void run(true)}>Restore backup…</button>
    <p className="muted">Restore adds missing records and keeps your current data. Book files must remain at their original paths.</p>
    {message && <p className="export-message" role="status">{message}</p>}
    {error && <p className="error" role="alert">{error}</p>}
  </section>
}
