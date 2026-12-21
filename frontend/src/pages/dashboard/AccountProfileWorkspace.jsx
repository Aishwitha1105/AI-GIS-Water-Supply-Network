import { useEffect, useMemo, useRef, useState } from 'react'
import { LockKeyhole, RefreshCw, UserRound } from 'lucide-react'
import { useAuth } from '../../hooks/useAuth.js'
import { createAccountApi } from '../../api/accountApi.js'
import './AccountProfileWorkspace.css'

const ROLES = {
  admin:'Administrator', municipality_officer:'Municipality Officer',
  field_engineer:'Field Engineer', citizen:'Citizen',
}
function message(error, mutation = false) {
  if (error?.code === 'CURRENT_PASSWORD_INCORRECT') return 'Your current password is incorrect.'
  if (error?.code === 'PASSWORD_UNCHANGED') return 'Choose a new password different from your current password.'
  if (error?.status === 401 || error?.code === 'TOKEN_REVOKED') return 'Your session has changed. Sign in again.'
  if (error?.status === 429) return 'Too many requests. Wait before trying again.'
  if (error?.status === 403) return 'You do not have permission to perform this action.'
  if (error?.status === 400 || error?.code === 'INVALID_ACCOUNT_REQUEST') return 'Check the entered details and the existing registration password requirements.'
  return mutation
    ? 'The update could not be confirmed. Refresh your profile or sign in again before retrying.'
    : 'Unable to retrieve your account information. Please retry.'
}
function useProfileQuery(api, revision) {
  const identity = useMemo(() => ({ api, revision }), [api, revision])
  const [result, setResult] = useState(null)
  useEffect(() => {
    const controller = new AbortController()
    async function load() {
      try {
        const user = await identity.api.getProfile({ signal: controller.signal })
        if (!controller.signal.aborted) setResult({ identity, status:'success', user })
      } catch (error) {
        if (!controller.signal.aborted) setResult({ identity, status:'error', message:message(error) })
      }
    }
    void load()
    return () => controller.abort()
  }, [identity])
  return {
    state: result?.identity === identity ? result : { status:'loading' },
    updateProfile: user => setResult({ identity, status:'success', user }),
  }
}
function ProfileContent({ user, request, logout, onProfileUpdated }) {
  const { user_id, role_code, email } = user
  const api = useMemo(() => createAccountApi(request, { user_id, role_code, email }), [request, user_id, role_code, email])
  const [revision, setRevision] = useState(0)
  const { state, updateProfile } = useProfileQuery(api, revision)
  const [busy, setBusy] = useState(false)
  const [feedback, setFeedback] = useState(null)
  const pending = useRef(null)
  useEffect(() => () => pending.current?.abort(), [])
  function reload() {
    if (pending.current) return
    setFeedback(null)
    setRevision(v => v + 1)
  }
  async function mutate(method, fields) {
    if (pending.current) return
    const controller = new AbortController()
    pending.current = controller
    setBusy(true)
    setFeedback(null)
    try {
      const result = await api[method](fields, { signal: controller.signal })
      if (controller.signal.aborted) return
      if (result.reauthentication_required) {
        // The server has committed the change and invalidated the session.
        await logout()
        return
      }
      if (method === 'updateProfile') {
        updateProfile(result.user)
        onProfileUpdated?.(result.user)
        setFeedback({ error:false, text:result.changed ? 'Your name has been updated.' : 'Your name is already up to date.' })
      }
    } catch (error) {
      if (!controller.signal.aborted) setFeedback({ error:true, text:message(error,true) })
    } finally {
      if (pending.current === controller) pending.current = null
      if (!controller.signal.aborted) setBusy(false)
    }
  }
  function saveNames(event) {
    event.preventDefault()
    if (pending.current) return
    const fields = new FormData(event.currentTarget)
    void mutate('updateProfile', { first_name:String(fields.get('first_name') || ''), last_name:String(fields.get('last_name') || '') || null })
  }
  function changePassword(event) {
    event.preventDefault()
    if (pending.current) return
    const form = event.currentTarget
    const fields = new FormData(form)
    const current = String(fields.get('current_password') || '')
    const next = String(fields.get('new_password') || '')
    const confirm = String(fields.get('confirm_password') || '')
    // Do not store passwords in React state, browser storage or feedback messages.
    form.reset()
    if (next !== confirm) {
      setFeedback({ error:true, text:'The new password and confirmation do not match.' })
      return
    }
    if (next === current) {
      setFeedback({ error:true, text:'Choose a different new password.' })
      return
    }
    if (new TextEncoder().encode(next).length > 72 || new TextEncoder().encode(current).length > 72) {
      setFeedback({ error:true, text:'A password must not exceed 72 UTF-8 bytes.' })
      return
    }
    void mutate('changePassword', { current_password:current, new_password:next })
  }
  const profile = state.status === 'success' ? state.user : null
  return <section className="ap-root" aria-label="My profile and account security">
    <header className="ap-head">
      <div><h2>My profile</h2><p>Manage your personal details and sign-in security.</p></div>
      <button className="ap-secondary" type="button" onClick={reload} disabled={busy || state.status==='loading'}>
        <RefreshCw size={16} aria-hidden="true"/> Refresh
      </button>
    </header>
    {state.status==='loading' && <p className="ap-feedback" role="status">Loading account information…</p>}
    {state.status==='error' && <div className="ap-feedback ap-error" role="alert">
      <p>{state.message}</p><button type="button" className="ap-secondary" onClick={reload}>Retry</button>
    </div>}
    {feedback && <p className={'ap-feedback'+(feedback.error?' ap-error':' ap-success')} role={feedback.error?'alert':'status'}>{feedback.text}</p>}
    {profile && <>
      <section className="ap-card">
        <div className="ap-identity">
          <span className="ap-avatar"><UserRound size={26} aria-hidden="true"/></span>
          <div><h3>{[profile.first_name,profile.last_name].filter(Boolean).join(' ') || 'Your account'}</h3>
            <p>{ROLES[profile.role_code]}</p></div>
          <span className="ap-active">Active</span>
        </div>
        <dl className="ap-details">
          <div><dt>Email address</dt><dd>{profile.email}</dd></div>
          <div><dt>Account role</dt><dd>{ROLES[profile.role_code]}</dd></div>
          <div><dt>Member since</dt><dd>{new Intl.DateTimeFormat(undefined,{dateStyle:'medium'}).format(new Date(profile.created_at))}</dd></div>
        </dl>
        <p className="ap-muted">Your email, role and assigned service area are managed separately.</p>
      </section>
      <section className="ap-card">
        <h3>Personal details</h3>
        <form key={JSON.stringify([profile.first_name,profile.last_name])} onSubmit={saveNames}>
          <fieldset disabled={busy}>
            <div className="ap-fields">
              <label>First name<input name="first_name" required defaultValue={profile.first_name ?? ''} autoComplete="given-name"/></label>
              <label>Last name <span className="ap-muted">(optional)</span><input name="last_name" defaultValue={profile.last_name ?? ''} autoComplete="family-name"/></label>
            </div>
            <button className="ap-primary" type="submit">Save personal details</button>
          </fieldset>
        </form>
      </section>
      <section className="ap-card">
        <h3 className="ap-title"><LockKeyhole size={19} aria-hidden="true"/> Change password</h3>
        <p>Enter your current password and choose a new one that meets the registration password requirements.</p>
        <form onSubmit={changePassword}>
          <fieldset disabled={busy}>
            <label>Current password<input required name="current_password" type="password" autoComplete="current-password"/></label>
            <div className="ap-fields">
              <label>New password<input required name="new_password" type="password" autoComplete="new-password"/></label>
              <label>Confirm new password<input required name="confirm_password" type="password" autoComplete="new-password"/></label>
            </div>
            <div className="ap-notice">Changing your password signs you out of all existing sessions. You will need to sign in again.</div>
            <button type="submit" className="ap-primary">Change password and sign out</button>
          </fieldset>
        </form>
      </section>
      {busy && <p className="ap-feedback" role="status">Saving changes…</p>}
    </>}
  </section>
}
export default function AccountProfileWorkspace({ onProfileUpdated }) {
  const { user, request, logout, isAuthenticated } = useAuth()
  if (!isAuthenticated || !user || !Object.hasOwn(ROLES,user.role_code) ||
      typeof request!=='function' || typeof logout!=='function') return <p role="status">Sign in to manage your account.</p>
  return <ProfileContent key={String(user.user_id)+':'+user.role_code}
    user={user} request={request} logout={logout} onProfileUpdated={onProfileUpdated}/>
}