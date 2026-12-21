import { useEffect, useMemo, useRef, useState } from 'react'
import { useAuth } from '../../hooks/useAuth.js'
import {
  ACCOUNT_ROLES,
  STAFF_ROLES,
  MANAGEABLE_ROLES,
  createAdminApi,
} from '../../api/adminApi.js'
import '../../components/operations/Operations.css'

const ROLE_LABELS = Object.freeze({
  admin: 'Administrator',
  municipality_officer: 'Municipality Officer',
  field_engineer: 'Field Engineer',
  citizen: 'Citizen',
})
const PAGE_SIZE = 20
const INITIAL_FILTERS = Object.freeze({ page: 1, limit: PAGE_SIZE, search: '', role: '', active: '' })
const fullName = user => [user.first_name, user.last_name].filter(Boolean).join(' ') || 'Not provided'
const dateLabel = value => new Intl.DateTimeFormat(undefined, {
  dateStyle: 'medium', timeStyle: 'short',
}).format(new Date(value))

function errorMessage(error, mutation = false) {
  if (error?.status === 401 || error?.code === 'TOKEN_REVOKED') return 'Your session is no longer valid. Sign in again.'
  if (error?.code === 'ADMIN_ACCOUNT_PROTECTED') return 'Administrator accounts cannot be modified here.'
  if (error?.status === 403) return 'You do not have permission to perform this operation.'
  if (error?.status === 404) return 'This account is no longer available.'
  if (error?.status === 409) return 'An account with this email already exists, or the update conflicts with an existing record.'
  if (error?.status === 429) return 'Request limit reached. Wait before trying again.'
  if (error?.status === 400 || error?.code === 'INVALID_ADMIN_REQUEST') {
    return 'Check the account details, selected role and password requirements.'
  }
  return mutation
    ? 'The server update could not be confirmed. Refresh the account list before retrying; the change may have been saved.'
    : 'Unable to retrieve account information. Retry the request.'
}

function useAdminQuery(request, method, args, revision, enabled = true) {
  const [result, setResult] = useState(null)
  const argsKey = JSON.stringify(args)
  const identity = useMemo(() => ({
    request, method, argsKey, revision, enabled,
  }), [request, method, argsKey, revision, enabled])

  useEffect(() => {
    if (!identity.enabled) return
    const controller = new AbortController()
    let active = true

    async function load() {
      try {
        const api = createAdminApi(identity.request)
        const data = await api[identity.method](...JSON.parse(identity.argsKey), { signal: controller.signal })
        if (active && !controller.signal.aborted) setResult({ identity, status: 'success', data })
      } catch (error) {
        if (active && !controller.signal.aborted) {
          setResult({ identity, status: 'error', message: errorMessage(error) })
        }
      }
    }

    void load()
    return () => {
      active = false
      controller.abort()
    }
  }, [identity])

  if (!enabled) return { status: 'idle' }
  return result?.identity === identity ? result : { status: 'loading' }
}

function useAdminMutation(request, onResult) {
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState(null)
  const pending = useRef(null)

  useEffect(() => () => pending.current?.abort(), [])

  async function run(method, args) {
    if (pending.current) return false
    const controller = new AbortController()
    pending.current = controller
    setBusy(true)
    setMessage(null)
    try {
      const result = await createAdminApi(request)[method](...args, { signal: controller.signal })
      if (controller.signal.aborted) return false
      const user = method === 'createStaff' ? result : result.user
      setMessage({
        error: false,
        text: method === 'createStaff' ? 'Staff account created.' :
          result.changed ? 'Account updated. Existing sessions are invalidated when permissions or activation change.' :
            'The account already has the requested setting.',
      })
      onResult(user)
      return true
    } catch (error) {
      if (!controller.signal.aborted) {
        setMessage({ error: true, text: errorMessage(error, true) })
        onResult(null)
      }
      return false
    } finally {
      if (pending.current === controller) {
        pending.current = null
        if (!controller.signal.aborted) setBusy(false)
      }
    }
  }

  return { busy, message, run }
}

function RequestState({ state, retry }) {
  if (state.status === 'loading') return <p role="status">Loading accounts…</p>
  if (state.status !== 'error') return null
  return (
    <div className="op-error" role="alert">
      <p>{state.message}</p>
      <button className="op-button" type="button" onClick={retry}>Retry</button>
    </div>
  )
}

function RoleOptions({ roles }) {
  return roles.map(role => <option key={role} value={role}>{ROLE_LABELS[role]}</option>)
}

function AccountStatus({ active }) {
  return <span className={'op-status ' + (active ? 'op-status-completed' : 'op-status-cancelled')}>
    {active ? 'Active' : 'Inactive'}
  </span>
}

function CreateStaff({ run }) {
  async function submit(event) {
    event.preventDefault()
    const form = event.currentTarget
    const fields = new FormData(form)
    const body = {
      first_name: String(fields.get('first_name') ?? ''),
      last_name: String(fields.get('last_name') ?? '') || null,
      email: String(fields.get('email') ?? ''),
      password: String(fields.get('password') ?? ''),
      role_code: String(fields.get('role_code') ?? ''),
    }
    if (!window.confirm('Create a staff account for ' + body.email.trim() + '?')) return
    // Do not keep the password in React state, logs or the visible form after submission.
    form.elements.namedItem('password').value = ''
    const saved = await run('createStaff', [body])
    if (saved && form.isConnected) form.reset()
  }
  return (
    <section className="op-panel" aria-label="Create staff account">
      <h3>Create staff account</h3>
      <p>Create an account for a municipality officer or field engineer. Citizens use public registration.</p>
      <form className="op-form" onSubmit={submit} autoComplete="off">
        <div className="op-form-grid">
          <label className="op-field">
            First name
            <input name="first_name" required autoComplete="off" />
          </label>
          <label className="op-field">
            Last name (optional)
            <input name="last_name" autoComplete="off" />
          </label>
          <label className="op-field">
            Email address
            <input name="email" type="email" required maxLength={254} autoComplete="off" />
          </label>
          <label className="op-field">
            Staff role
            <select name="role_code" required defaultValue="">
              <option value="">Choose a role</option>
              <RoleOptions roles={STAFF_ROLES} />
            </select>
          </label>
          <label className="op-field op-wide">
            Initial password
            <input name="password" type="password" required autoComplete="new-password" />
          </label>
        </div>
        <p>Use a strong, unique password that meets the registration password policy. Share it privately with the intended staff member.</p>
        <button type="submit" className="op-button op-primary">Create staff account</button>
      </form>
    </section>
  )
}

function AccountDetails({ account, actorId, run, onClose }) {
  const protectedAccount = account.role_code === 'admin' || account.user_id === actorId

  async function submitRole(event) {
    event.preventDefault()
    const role = String(new FormData(event.currentTarget).get('role_code'))
    if (protectedAccount) return
    if (role !== account.role_code && !window.confirm('Change the role of ' + account.email + ' to ' + ROLE_LABELS[role] + '? Existing sessions will be revoked.')) return
    await run('changeRole', [account.user_id, role])
  }

  function changeStatus() {
    if (protectedAccount) return
    const next = !account.active
    if (!window.confirm((next ? 'Activate ' : 'Deactivate ') + account.email +
      '? ' + (next ? 'The account can sign in again.' : 'The account will lose access and existing sessions will be revoked.'))) return
    void run('changeStatus', [account.user_id, next])
  }

  return (
    <section className="op-panel" aria-label="Selected account details">
      <div className="op-panel-heading">
        <h3>Account details</h3>
        <button type="button" className="op-button" onClick={onClose}>Close details</button>
      </div>
      <dl className="op-details">
        <div><dt>Account ID</dt><dd>{account.user_id}</dd></div>
        <div><dt>Name</dt><dd>{fullName(account)}</dd></div>
        <div><dt>Email</dt><dd>{account.email}</dd></div>
        <div><dt>Role</dt><dd>{ROLE_LABELS[account.role_code]}</dd></div>
        <div><dt>Status</dt><dd><AccountStatus active={account.active} /></dd></div>
        <div><dt>Created</dt><dd>{dateLabel(account.created_at)}</dd></div>
      </dl>
      {protectedAccount ? (
        <div className="op-notice">Administrator accounts are protected from role and activation changes.</div>
      ) : (
        <>
          <form className="op-action op-form" onSubmit={submitRole}>
            <h4>Change role</h4>
            <label className="op-field">
              Account role
              <select name="role_code" defaultValue={account.role_code} required>
                <RoleOptions roles={MANAGEABLE_ROLES} />
              </select>
            </label>
            <button className="op-button op-primary" type="submit">Update role</button>
          </form>
          <div className="op-action">
            <h4>{account.active ? 'Deactivate account' : 'Activate account'}</h4>
            <p>{account.active
              ? 'Deactivation prevents sign-in and revokes current sessions. It does not delete the account or its history.'
              : 'Activation allows the account to sign in again. Previously revoked sessions stay invalid.'}</p>
            <div>
              <button className="op-button" type="button" onClick={changeStatus}>
                {account.active ? 'Deactivate account' : 'Activate account'}
              </button>
            </div>
          </div>
        </>
      )}
    </section>
  )
}

function AccountList({ state, filters, setFilters, selected, onSelect, refresh }) {
  function applyFilters(event) {
    event.preventDefault()
    const data = new FormData(event.currentTarget)
    setFilters({
      page: 1, limit: PAGE_SIZE,
      search: String(data.get('search') ?? '').trim(),
      role: String(data.get('role') ?? ''),
      active: String(data.get('active') ?? ''),
    })
    refresh()
  }

  const data = state.status === 'success' ? state.data : null

  return (
    <section className="op-panel" aria-label="User accounts">
      <div className="op-panel-heading">
        <h3>User accounts</h3>
        <button className="op-button" onClick={refresh} type="button">Refresh</button>
      </div>

      <form className="op-form" onSubmit={applyFilters}
        key={JSON.stringify([filters.search, filters.role, filters.active])}>
        <div className="op-form-grid">
          <label className="op-field op-wide">
            Search by email
            <input name="search" type="search" maxLength={254}
              defaultValue={filters.search} placeholder="Enter part of an email address" />
          </label>
          <label className="op-field">
            Role
            <select name="role" defaultValue={filters.role}>
              <option value="">All roles</option>
              <RoleOptions roles={ACCOUNT_ROLES} />
            </select>
          </label>
          <label className="op-field">
            Account status
            <select name="active" defaultValue={filters.active}>
              <option value="">All statuses</option>
              <option value="true">Active</option>
              <option value="false">Inactive</option>
            </select>
          </label>
        </div>
        <div className="op-panel-heading">
          <button className="op-button op-primary" type="submit">Apply filters</button>
          <button className="op-button" type="button" onClick={event => {
            event.currentTarget.form.reset()
            setFilters({ ...INITIAL_FILTERS })
            refresh()
          }}>Clear filters</button>
        </div>
      </form>

      <RequestState state={state} retry={refresh} />
      {data && (
        <>
          <p><strong>{data.pagination.total.toLocaleString()}</strong> matching accounts</p>
          {data.users.length === 0 ? (
            <p>No accounts found on this page. Change filters or return to the first page.</p>
          ) : (
            <div className="op-table-wrap" tabIndex={0} role="region" aria-label="Account list">
              <table className="op-table">
                <thead><tr><th>Name</th><th>Email</th><th>Role</th><th>Status</th><th>Details</th></tr></thead>
                <tbody>
                  {data.users.map(user => (
                    <tr key={user.user_id} className={selected === user.user_id ? 'op-selected' : ''}>
                      <td>{fullName(user)}</td>
                      <td>{user.email}</td>
                      <td>{ROLE_LABELS[user.role_code]}</td>
                      <td><AccountStatus active={user.active} /></td>
                      <td><button type="button" className="op-button" aria-label={'View account ' + user.email}
                        aria-pressed={selected === user.user_id} onClick={() => onSelect(user.user_id)}>View</button></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <div className="op-pagination">
            <span>{data.pagination.total_pages === 0
              ? 'No pages' : 'Page ' + data.pagination.page + ' of ' + data.pagination.total_pages}</span>
            <button type="button" className="op-button" disabled={!data.pagination.has_previous}
              onClick={() => setFilters(current => ({ ...current, page: 1 }))}>First</button>
            <button type="button" className="op-button" disabled={!data.pagination.has_previous}
              onClick={() => setFilters(current => ({ ...current, page: current.page - 1 }))}>Previous</button>
            <button type="button" className="op-button"
              disabled={!data.pagination.has_next || filters.page >= 100000}
              onClick={() => setFilters(current => ({ ...current, page: current.page + 1 }))}>Next</button>
          </div>
        </>
      )}
    </section>
  )
}

function AdminUserPanel({ request, actorId }) {
  const [filters, setFilters] = useState(INITIAL_FILTERS)
  const [selected, setSelected] = useState(null)
  const [revision, setRevision] = useState(0)
  const list = useAdminQuery(request, 'listUsers', [filters], revision)
  const detail = useAdminQuery(request, 'getUser', [selected], revision, selected !== null)
  const refresh = () => setRevision(value => value + 1)

  const mutation = useAdminMutation(request, account => {
    if (account) setSelected(account.user_id)
    refresh()
  })

  return (
    <div className="op-workspace">
      <header>
        <h2>User management</h2>
        <p>Manage authorized staff and citizen accounts through the administrator service.</p>
      </header>
      {mutation.message && (
        <div className={mutation.message.error ? 'op-error' : 'op-success'}
          role={mutation.message.error ? 'alert' : 'status'}>{mutation.message.text}</div>
      )}
      {mutation.busy && <p role="status">Saving account changes…</p>}
      <fieldset className="op-content" disabled={mutation.busy} aria-label="Account management controls">
        <CreateStaff run={mutation.run} />
        <AccountList state={list} filters={filters} setFilters={setFilters}
          selected={selected} onSelect={setSelected} refresh={refresh} />
        {selected && (
          <div aria-live="polite">
            <RequestState state={detail} retry={refresh} />
            {detail.status === 'success' && (
              <AccountDetails key={selected + ':' + revision} account={detail.data} actorId={actorId}
                run={mutation.run} onClose={() => setSelected(null)} />
            )}
          </div>
        )}
      </fieldset>
    </div>
  )
}

export default function AdminUsersWorkspace() {
  const { user, request, isAuthenticated } = useAuth()
  if (!isAuthenticated || user?.role_code !== 'admin') {
    return <p role="alert">Administrator access is required.</p>
  }
  return <AdminUserPanel key={String(user.user_id)} actorId={String(user.user_id)} request={request} />
}
