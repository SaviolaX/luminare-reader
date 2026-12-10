import { useEffect, useState } from 'react'

export function AboutControls() {
  const [version, setVersion] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    let active = true
    window.library.appVersion().then(value => {
      if (active) setVersion(value)
    }).catch(() => { if (active) setVersion('unavailable') })
    return () => { active = false }
  }, [])
  async function openDataFolder() {
    setBusy(true)
    setError('')
    try { await window.library.openDataFolder() }
    catch { setError('Could not open the data folder. Please try again.') }
    finally { setBusy(false) }
  }
  return <section className="backup-controls" aria-label="About Luminare Reader">
    <h3>About</h3>
    <p>Luminare Reader · {version ? `Version ${version}` : 'Loading version…'}</p>
    <p className="muted">A local EPUB, Markdown and FB2 reader. The data folder contains your library records and settings; book files stay in their original folders.</p>
    <button className="back" disabled={busy} onClick={() => void openDataFolder()}>Open data folder</button>
    {error && <p className="error" role="alert">{error}</p>}
  </section>
}
