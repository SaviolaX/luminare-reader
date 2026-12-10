import { useEffect, useState } from 'react'
import type { UpdateState } from '../../shared/update-state'

export function UpdateControls() {
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  async function check() {
    setBusy(true)
    setMessage('Checking for updates…')
    try { setMessage(await window.library.checkUpdates()) }
    catch { setMessage('Could not check for updates. Please try again.') }
    finally { setBusy(false) }
  }
  return <section className="backup-controls" aria-label="Application updates" aria-busy={busy}>
    <h3>Application updates</h3>
    <p className="muted">The installed version checks GitHub Releases at startup. One confirmation downloads the update, installs it and restarts the app automatically.</p>
    <button className="back" disabled={busy} onClick={() => void check()}>Check for updates</button>
    {message && <p className="export-message" role="status">{message}</p>}
  </section>
}

export function UpdateProgress() {
  const [state, setState] = useState<UpdateState>({ phase: 'idle', message: '' })
  const [dismissed, setDismissed] = useState(false)
  useEffect(() => {
    let active = true
    let received = false
    const unsubscribe = window.library.onUpdateState(next => {
      received = true
      if (active) { setState(next); setDismissed(false) }
    })
    void window.library.updateState().then(next => {
      if (active && !received) setState(next)
    }).catch(() => {})
    return () => { active = false; unsubscribe() }
  }, [])
  if (dismissed || !['downloading', 'installing', 'error'].includes(state.phase)) return null
  const mb = (bytes: number) => (bytes / 1024 / 1024).toFixed(1)
  return <section className="update-progress" aria-label="Update progress">
    <p role={state.phase === 'error' ? 'alert' : 'status'}>{state.message}</p>
    {state.phase === 'downloading' && <>
      <progress aria-label="Update download" max={100} value={state.percent ?? 0} />
      <p>{Math.floor(state.percent ?? 0)}% · {mb(state.transferred ?? 0)} / {state.total ? `${mb(state.total)} MB` : '… MB'}</p>
    </>}
    {state.phase === 'installing' && <progress aria-label="Installing update" />}
    {state.phase === 'error' && <div>
      <button className="back" onClick={() => void window.library.checkUpdates().catch(() => {
        setState({ phase: 'error', message: 'Could not retry the update. Please try again.' })
      })}>Retry update</button>
      <button className="back" onClick={() => setDismissed(true)}>Dismiss</button>
    </div>}
  </section>
}
