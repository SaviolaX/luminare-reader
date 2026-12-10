import { useState } from 'react'

export function UpdateControls() {
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  async function check() {
    setBusy(true)
    setMessage('Checking for updates… If you accept an update, please wait for the download to finish.')
    try { setMessage(await window.library.checkUpdates()) }
    catch { setMessage('Could not check for updates. Please try again.') }
    finally { setBusy(false) }
  }
  return <section className="backup-controls" aria-label="Application updates" aria-busy={busy}>
    <h3>Application updates</h3>
    <p className="muted">The installed version checks GitHub Releases at startup. Download and installation require your confirmation.</p>
    <button className="back" disabled={busy} onClick={() => void check()}>Check for updates</button>
    {message && <p className="export-message" role="status">{message}</p>}
  </section>
}
