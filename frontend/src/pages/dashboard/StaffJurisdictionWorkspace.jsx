import { useEffect, useMemo, useRef, useState } from 'react'
import { useAuth } from '../../hooks/useAuth.js'
import { createStaffApi, STAFF_ROLES, APPLICATION_STATES } from '../../api/staffApi.js'
import '../../components/operations/Operations.css'

const ROLE_LABELS = {
  admin: 'Administrator', citizen: 'Citizen',
  municipality_officer: 'Municipality Officer', field_engineer: 'Field Engineer',
}
const PAGE_SIZE = 25
const LOCATION_FIELDS = ['district_name', 'municipality', 'department', 'designation']
const label = value => value ? value[0].toUpperCase() + value.slice(1) : 'Not recorded'
const name = row => [row.first_name, row.last_name].filter(Boolean).join(' ') || 'Name unavailable'
const when = value => value ? new Intl.DateTimeFormat(undefined, {
  dateStyle: 'medium', timeStyle: 'short',
}).format(new Date(value)) : 'Not recorded'
const formValue = (values, key) => String(values.get(key) ?? '').trim()
const locationBody = values => Object.fromEntries(LOCATION_FIELDS.map(key => [key, formValue(values, key)]))

function errorMessage(error, mutation = false) {
  if (error?.status === 401 || error?.code === 'TOKEN_REVOKED') return 'Your session has changed. Sign in again.'
  if (error?.status === 403) return 'This action is not available to your current role.'
  if (error?.code === 'UNKNOWN_DISTRICT') return 'Choose a district from the current Telangana catalogue.'
  if (error?.code === 'STAFF_HANDOVER_REQUIRED') return 'Open duties must be transferred or completed first. Refresh to check available replacements.'
  if (error?.status === 409) return 'The application or staff account has changed, or a pending application already exists. Refresh before continuing.'
  if (error?.status === 429) return 'Request limit reached. Wait before trying again.'
  if (error?.status === 400 || error?.code === 'INVALID_STAFF_REQUEST') return 'Check the selected role, district and required fields.'
  if (error?.status === 404) return 'The staff service or selected record is unavailable. Verify the backend is running with the new routes.'
  return mutation ? 'The update could not be confirmed. Refresh before retrying; the server may have saved it.' :
    'Unable to retrieve staff information. Retry the request.'
}

// Query identity includes the signed-in request, argument values and refresh.
// Aborting previous requests prevents old results from replacing current data.
function useStaffQuery(request, method, args, revision) {
  const [result, setResult] = useState(null)
  const argsKey = JSON.stringify(args)
  const identity = useMemo(() => ({ request, method, argsKey, revision }),
    [request, method, argsKey, revision])

  useEffect(() => {
    const controller = new AbortController()
    let active = true

    async function load() {
      try {
        const api = createStaffApi(identity.request)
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

  return result?.identity === identity ? result : { status: 'loading' }
}

function useStaffMutation(request, onSuccess) {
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
      const result = await createStaffApi(request)[method](...args, { signal: controller.signal })
      if (controller.signal.aborted) return false
      setMessage({ error: false, text: method === 'apply'
        ? 'Application submitted. Your account remains a citizen account until approval.'
        : method === 'review'
          ? 'Application ' + result.application.status + '.'
          : method === 'removeAccess'
            ? 'Staff access removed. Complaints transferred: ' + result.complaints_transferred +
              '. Work orders transferred: ' + result.work_orders_transferred + '.'
            : 'Staff jurisdiction confirmed.' })
      onSuccess()
      return true
    } catch (error) {
      if (!controller.signal.aborted) setMessage({ error: true, text: errorMessage(error, true) })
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
  if (state.status === 'loading') return <p role="status">Loading authorized records…</p>
  if (state.status !== 'error') return null
  return (
    <div className="op-error" role="alert">
      <p>{state.message}</p>
      <button type="button" className="op-button" onClick={retry}>Retry</button>
    </div>
  )
}

function MutationMessage({ mutation }) {
  return (
    <>
      {mutation.busy && <p role="status">Saving changes…</p>}
      {mutation.message && <div className={mutation.message.error ? 'op-error' : 'op-success'}
        role={mutation.message.error ? 'alert' : 'status'}>{mutation.message.text}</div>}
    </>
  )
}

function Status({ status }) {
  const color = {
    pending: 'pending', approved: 'completed', rejected: 'cancelled',
    active: 'completed', inactive: 'cancelled', confirmed: 'completed',
    unassigned: 'pending',
  }[status] ?? ''
  return <span className={'op-status op-status-' + color}>{label(status)}</span>
}

function Details({ values }) {
  return <dl className="op-details">{values.map(([key, value]) => (
    <div key={key}><dt>{key}</dt><dd>{value}</dd></div>
  ))}</dl>
}

function RoleOptions() {
  return STAFF_ROLES.map(role => <option key={role} value={role}>{ROLE_LABELS[role]}</option>)
}

function DistrictOptions({ districts }) {
  return districts.map(district => <option key={district} value={district}>{district}</option>)
}

function LocationFields({ districts, initial = {} }) {
  return (
    <>
      <label className="op-field">
        Service district
        <select name="district_name" required defaultValue={initial.district_name ?? ''}>
          <option value="">Select district</option>
          <DistrictOptions districts={districts} />
        </select>
      </label>
      <label className="op-field">
        Municipality or locality
        <input name="municipality" required maxLength={120} defaultValue={initial.municipality ?? ''} />
      </label>
      <label className="op-field">
        Department or organization
        <input name="department" required maxLength={120} defaultValue={initial.department ?? ''} />
      </label>
      <label className="op-field">
        Designation or specialization
        <input name="designation" required maxLength={120} defaultValue={initial.designation ?? ''} />
      </label>
    </>
  )
}

function ApplicationForm({ districts, userId, run, previous }) {
  async function submit(event) {
    event.preventDefault()
    const values = new FormData(event.currentTarget)
    const body = { requested_role: formValue(values, 'requested_role'), ...locationBody(values) }
    if (!window.confirm('Submit this staff application for administrator review?')) return
    await run('apply', [userId, body])
  }

  return (
    <section className="op-panel">
      <h3>Request a staff account</h3>
      <p>Choose the role you intend to perform and the district you serve. Use only authorized organizational information. Do not enter passwords, government identity numbers or private addresses here.</p>
      <form className="op-form" onSubmit={submit}>
        <div className="op-form-grid">
          <label className="op-field op-wide">
            Requested staff role
            <select name="requested_role" required defaultValue={previous?.requested_role ?? ''}>
              <option value="">Select staff role</option>
              <RoleOptions />
            </select>
          </label>
          <LocationFields districts={districts} initial={previous ?? {}} />
        </div>
        <label className="op-check">
          <input type="checkbox" required />
          I confirm that the information supplied is accurate and understand that approval is subject to administrator verification.
        </label>
        <button className="op-button op-primary" type="submit">Submit staff application</button>
      </form>
    </section>
  )
}

function ApplicationDetails({ row, includeAccount = false }) {
  return (
    <>
      <Details values={[
        ...(includeAccount ? [
          ['Applicant', name(row)], ['Email', row.email], ['Account ID', row.user_id],
          ['Current role', ROLE_LABELS[row.current_role]], ['Account status', row.account_active ? 'Active' : 'Inactive'],
        ] : []),
        ['Application', '#' + row.application_id],
        ['Status', <Status status={row.status} />],
        ['Requested role', ROLE_LABELS[row.requested_role]], ['District', row.district_name],
        ['Municipality / locality', row.municipality], ['Department', row.department],
        ['Designation', row.designation], ['Submitted', when(row.submitted_at)],
        ['Reviewed', when(row.reviewed_at)],
      ]} />
      {row.review_remarks && <div><h4>Review message</h4><p className="op-description">{row.review_remarks}</p></div>}
    </>
  )
}

function PersonalStaffPanel({ request, user }) {
  const [revision, setRevision] = useState(0)
  const refresh = () => setRevision(value => value + 1)
  const userId = String(user.user_id)
  const personal = useStaffQuery(request, 'me', [userId], revision)
  const districts = useStaffQuery(request, 'districts', [], revision)
  const mutation = useStaffMutation(request, refresh)
  const isCitizen = user.role_code === 'citizen'
  const data = personal.status === 'success' ? personal.data : null
  const row = data?.application
  const jurisdiction = data?.jurisdiction

  return (
    <div className="op-workspace">
      <header className="op-heading">
        <div>
          <h2>{isCitizen ? 'Staff application' : 'My service jurisdiction'}</h2>
          <p>{isCitizen ? 'Apply for an authorized staff role and track your request.' :
            'View the district and organization confirmed by the administrator.'}</p>
        </div>
        <button className="op-button" type="button" disabled={mutation.busy} onClick={refresh}>Refresh</button>
      </header>
      <div className="op-notice">Your service district determines your local work responsibilities. Model pipes are separate from service boundaries.</div>
      <MutationMessage mutation={mutation} />
      <fieldset className="op-content" aria-label="Staff profile and application" disabled={mutation.busy}>
        <RequestState state={personal} retry={refresh} />
        {data && (
          <>
            {!isCitizen && (
              <section className="op-panel">
                <h3>Confirmed service district</h3>
                {jurisdiction ? (
                  <Details values={[
                    ['Role', ROLE_LABELS[jurisdiction.role_code]], ['District', jurisdiction.district_name],
                    ['Municipality / locality', jurisdiction.municipality], ['Department', jurisdiction.department],
                    ['Designation', jurisdiction.designation], ['Confirmed', when(jurisdiction.confirmed_at)],
                  ]} />
                ) : <p className="op-notice">No district has been confirmed for your current staff role. Contact the administrator to set your service jurisdiction.</p>}
              </section>
            )}
            <section className="op-panel">
              <h3>{row ? 'Latest staff application' : 'Application status'}</h3>
              {row ? <ApplicationDetails row={row} /> : <p>No staff application has been submitted.</p>}
              {isCitizen && row?.status === 'pending' && <p>Awaiting administrator review. Return here and refresh to check the outcome.</p>}
              {isCitizen && row?.status === 'rejected' && <p>You may correct your information and submit a new application.</p>}
              {isCitizen && row?.status === 'approved' && <p>The previous application was approved, but your current account role is Citizen. If your role has changed since the approval, you may submit a new application.</p>}
            </section>
            {isCitizen && row?.status !== 'pending' && (
              <>
                <RequestState state={districts} retry={refresh} />
                {districts.status === 'success' && districts.data.length > 0 &&
                  <ApplicationForm key={row?.application_id ?? 'new'} districts={districts.data}
                    userId={userId} run={mutation.run} previous={row} />}
                {districts.status === 'success' && districts.data.length === 0 &&
                  <p className="op-notice">No registration districts are configured.</p>}
              </>
            )}
          </>
        )}
      </fieldset>
    </div>
  )
}

function initialFilters(kind) {
  return {
    limit: PAGE_SIZE, offset: 0, district_name: '', role: '',
    ...(kind === 'applications' ? { status: 'pending' } : { assignment: '' }),
  }
}

function StaffFilters({ kind, districts, filters, onChange }) {
  function apply(event) {
    event.preventDefault()
    const values = new FormData(event.currentTarget)
    onChange({
      limit: PAGE_SIZE, offset: 0, district_name: formValue(values, 'district_name'),
      role: formValue(values, 'role'),
      ...(kind === 'applications' ? { status: formValue(values, 'status') } :
        { assignment: formValue(values, 'assignment') }),
    })
  }
  return (
    <form className="op-form" onSubmit={apply}
      key={JSON.stringify([filters.district_name, filters.role, filters.status, filters.assignment])}>
      <div className="op-form-grid">
        <label className="op-field">
          District
          <select name="district_name" defaultValue={filters.district_name}>
            <option value="">All districts</option>
            <DistrictOptions districts={districts} />
          </select>
        </label>
        <label className="op-field">
          Staff role
          <select name="role" defaultValue={filters.role}>
            <option value="">All staff roles</option>
            <RoleOptions />
          </select>
        </label>
        {kind === 'applications' ? (
          <label className="op-field">
            Application status
            <select name="status" defaultValue={filters.status}>
              <option value="">All statuses</option>
              {APPLICATION_STATES.map(status => <option key={status} value={status}>{label(status)}</option>)}
            </select>
          </label>
        ) : (
          <label className="op-field">
            District assignment
            <select name="assignment" defaultValue={filters.assignment}>
              <option value="">All assignments</option>
              <option value="assigned">District assigned</option>
              <option value="unassigned">District unassigned</option>
            </select>
          </label>
        )}
      </div>
      <div className="op-panel-heading">
        <button className="op-button op-primary" type="submit">Apply filters</button>
        <button className="op-button" type="button" onClick={event => {
          event.currentTarget.form.reset()
          onChange({ ...initialFilters(kind), ...(kind === 'applications' ? { status: '' } : {}) })
        }}>Clear filters</button>
      </div>
    </form>
  )
}

function StaffTable({ kind, rows, selected, onSelect }) {
  const applications = kind === 'applications'
  if (!rows.length) return <p>No matching records on this page.</p>
  return (
    <div className="op-table-wrap">
      <table className="op-table">
        <thead><tr>
          <th>{applications ? 'Applicant' : 'Staff member'}</th>
          <th>Role</th><th>District</th><th>Status</th><th>Action</th>
        </tr></thead>
        <tbody>
          {rows.map(row => {
            const recordId = applications ? row.application_id : row.user_id
            return (
              <tr key={recordId} className={selected === recordId ? 'op-selected' : ''}>
                <td><strong>{name(row)}</strong><div>{row.email}</div></td>
                <td>{ROLE_LABELS[applications ? row.requested_role : row.role_code]}</td>
                <td>{row.district_name ?? 'Not assigned'}</td>
                <td>{applications ? <Status status={row.status} /> :
                  <Status status={!row.active ? 'inactive' : row.jurisdiction_confirmed ? 'confirmed' : 'unassigned'} />}</td>
                <td><button className="op-button" type="button" aria-pressed={recordId === selected}
                  aria-label={'View record for ' + row.email}
                  onClick={() => onSelect(recordId)}>View</button></td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}

function ReviewApplication({ row, run }) {
  async function submit(event) {
    event.preventDefault()
    const fields = new FormData(event.currentTarget)
    const decision = formValue(fields, 'decision')
    if (!window.confirm(decision === 'approve'
      ? 'Approve this staff role and service district? The applicant will need to sign in again.'
      : 'Reject this application? The applicant will retain citizen access.')) return
    await run('review', [row.application_id, decision, formValue(fields, 'remarks')])
  }
  const canApprove = row.account_active && row.current_role === 'citizen'
  return (
    <>
      <ApplicationDetails row={row} includeAccount />
      {row.status === 'pending' && (
        <form className="op-action op-form" onSubmit={submit}>
          <h4>Review staff application</h4>
          <p>Verify eligibility and jurisdiction with the organization before approval. Review messages are visible to the applicant.</p>
          {!canApprove && <p className="op-notice">Approval requires an active citizen account. This application can only be rejected in its current state.</p>}
          <label className="op-field">
            Decision
            <select name="decision" required defaultValue="">
              <option value="">Select decision</option>
              {canApprove && <option value="approve">Approve application</option>}
              <option value="reject">Reject application</option>
            </select>
          </label>
          <label className="op-field op-wide">
            Review message
            <textarea name="remarks" required rows={3} maxLength={1000} />
          </label>
          <button className="op-button op-primary" type="submit">Save decision</button>
        </form>
      )}
    </>
  )
}

function RemovalForm({ request, row, run }) {
  const [revision, setRevision] = useState(0)
  const preview = useStaffQuery(request, 'removalPreview', [row.user_id], revision)
  const refresh = () => setRevision(value => value + 1)
  const data = preview.status === 'success' ? preview.data : null
  const total = data ? data.open_complaints.length + data.open_work_orders.length : 0
  const blocked = total > 0 && (!data.replacement_district || !data.replacement_candidates.length)
  async function submit(event) {
    event.preventDefault()
    if (!data || blocked) return
    const values = new FormData(event.currentTarget)
    const reason = formValue(values, 'reason')
    const replacement = total ? formValue(values, 'replacement') : null
    if (total && !data.replacement_candidates.some(item => item.user_id === replacement)) return
    if (!window.confirm('Remove staff access for ' + name(row) +
      '? Their account and history will remain. Any listed open duties will be transferred.')) return
    await run('removeAccess', [row.user_id, reason, replacement])
  }
  return (
    <div className="op-action">
      <RequestState state={preview} retry={refresh} />
      {data && (
        <form className="op-form" onSubmit={submit}>
          <Details values={[
            ['Open complaints', data.open_complaints.length],
            ['Open work orders', data.open_work_orders.length],
            ['Replacement district', data.replacement_district ?? 'Not applicable'],
          ]} />
          {total > 0 && (
            <details>
              <summary>View unfinished duties ({total})</summary>
              <ul>
                {data.open_complaints.map(item => <li key={'c' + item.complaint_id}>
                  Complaint #{item.complaint_id} · {item.district_name ?? 'No district recorded'} · {item.status.replaceAll('_', ' ')}
                </li>)}
                {data.open_work_orders.map(item => <li key={'w' + item.work_order_id}>
                  Work order #{item.work_order_id} · {item.district_name ?? 'No district recorded'} · {item.status.replaceAll('_', ' ')}
                </li>)}
              </ul>
            </details>
          )}
          {blocked ? <p className="op-notice">{data.replacement_district
            ? 'No eligible replacement is available. Confirm another active staff member with the same role and district.'
            : 'Some duties have no district or span different districts. Complete or resolve them before removing staff access.'}</p> : (
            <>
              {total > 0 && (
                <label>Transfer unfinished duties to
                  <select name="replacement" required defaultValue="">
                    <option value="">Choose a replacement</option>
                    {data.replacement_candidates.map(item =>
                      <option key={item.user_id} value={item.user_id}>{name(item)} (#{item.user_id})</option>)}
                  </select>
                </label>
              )}
              <label>Reason for removal
                <textarea name="reason" rows={3} required maxLength={1000} />
              </label>
              <button className="op-button" type="submit">Confirm removal of staff access</button>
            </>
          )}
          <button className="op-button" type="button" onClick={refresh}>Refresh duty list</button>
        </form>
      )}
    </div>
  )
}

function ConfirmJurisdiction({ row, districts, request, run }) {
  const [showRemoval, setShowRemoval] = useState(false)
  async function submit(event) {
    event.preventDefault()
    const body = locationBody(new FormData(event.currentTarget))
    if (!window.confirm('Confirm ' + name(row) + ' for ' + body.district_name + '?')) return
    await run('assignJurisdiction', [row.user_id, body])
  }
  return (
    <>
      <Details values={[
        ['Staff member', name(row)], ['Account ID', row.user_id], ['Email', row.email],
        ['Role', ROLE_LABELS[row.role_code]], ['Account status', <Status status={row.active ? 'active' : 'inactive'} />],
        ['District', row.district_name ?? 'Not assigned'],
        ['Municipality / locality', row.municipality ?? 'Not assigned'],
        ['Department', row.department ?? 'Not recorded'], ['Designation', row.designation ?? 'Not recorded'],
        ['Confirmed', when(row.confirmed_at)],
      ]} />
      {row.active ? (
        <form className="op-action op-form" onSubmit={submit}>
          <h4>{row.district_name ? 'Update service jurisdiction' : 'Confirm service jurisdiction'}</h4>
          <div className="op-form-grid"><LocationFields districts={districts} initial={row} /></div>
          <button className="op-button op-primary" type="submit">Save jurisdiction</button>
        </form>
      ) : <p className="op-notice">An inactive account cannot receive a new jurisdiction. Manage its account status through User Management.</p>}
      <section className="op-action">
        <h4>Remove staff access</h4>
        <p>Return this account to the Citizen role. Existing records and completed work will be kept. Unfinished duties require a suitable replacement.</p>
        <button className="op-button" type="button" aria-expanded={showRemoval}
          onClick={() => setShowRemoval(value => !value)}>{showRemoval ? 'Cancel removal' : 'Prepare staff removal'}</button>
        {showRemoval && <RemovalForm request={request} row={row} run={run} />}
      </section>
    </>
  )
}

function AdminStaffRecords({ request, kind, onBusyChange }) {
  const [filters, setFilters] = useState(() => initialFilters(kind))
  const [selected, setSelected] = useState(null)
  const [revision, setRevision] = useState(0)
  const refresh = () => setRevision(value => value + 1)
  const districts = useStaffQuery(request, 'districts', [], revision)
  const records = useStaffQuery(request, kind, [filters], revision)
  const mutation = useStaffMutation(request, () => {
    setSelected(null)
    refresh()
  })
  const run = async (...args) => {
    onBusyChange(true)
    try { return await mutation.run(...args) } finally { onBusyChange(false) }
  }
  const page = records.status === 'success' ? records.data : null
  const row = page?.rows.find(item =>
    (kind === 'applications' ? item.application_id : item.user_id) === selected)
  const updateFilters = value => {
    setFilters(value)
    setSelected(null)
    refresh()
  }
  return (
    <>
      <MutationMessage mutation={mutation} />
      <fieldset className="op-content" disabled={mutation.busy}>
        <section className="op-panel">
          <div className="op-panel-heading">
            <h3>{kind === 'applications' ? 'Staff applications' : 'District staff directory'}</h3>
            <button className="op-button" type="button" onClick={refresh}>Refresh</button>
          </div>
          <RequestState state={districts} retry={refresh} />
          {districts.status === 'success' &&
            <StaffFilters kind={kind} districts={districts.data} filters={filters} onChange={updateFilters} />}
          <RequestState state={records} retry={refresh} />
          {page && (
            <>
              <p><strong>{page.total.toLocaleString()}</strong> matching records</p>
              <StaffTable kind={kind} rows={page.rows} selected={selected} onSelect={setSelected} />
              <div className="op-pagination">
                <button className="op-button" type="button" disabled={page.offset === 0}
                  onClick={() => updateFilters({ ...filters, offset: Math.max(0, filters.offset - PAGE_SIZE) })}>Previous</button>
                <span>{page.rows.length ? (page.offset + 1) + '–' + (page.offset + page.rows.length) + ' of ' + page.total : 'No records on this page'}</span>
                <button className="op-button" type="button" disabled={page.offset + page.limit >= page.total ||
                  page.offset + page.limit > 100000}
                  onClick={() => updateFilters({ ...filters, offset: filters.offset + PAGE_SIZE })}>Next</button>
              </div>
            </>
          )}
        </section>
        {row && (
          <section className="op-panel" aria-label="Selected staff record">
            <div className="op-panel-heading">
              <h3>{kind === 'applications' ? 'Application details' : 'Staff details'}</h3>
              <button className="op-button" type="button" onClick={() => setSelected(null)}>Close details</button>
            </div>
            {kind === 'applications' ?
              <ReviewApplication key={row.application_id + ':' + revision} row={row} run={run} /> :
              districts.status === 'success' &&
                <ConfirmJurisdiction key={row.user_id + ':' + revision} row={row} districts={districts.data} request={request} run={run} />}
          </section>
        )}
      </fieldset>
    </>
  )
}

function AdminStaffPanel({ request }) {
  const [kind, setKind] = useState('applications')
  const [busy, setBusy] = useState(false)
  return (
    <div className="op-workspace">
      <header><h2>Staff approvals and jurisdictions</h2>
        <p>Review staff applications and organize approved personnel by Telangana service district.</p>
      </header>
      <div className="op-notice">Confirmed districts determine which officers and engineers are eligible for new complaint assignments.</div>
      <div className="op-panel-heading">
        <div className="op-panel-heading" aria-label="Staff workspace sections">
          <button type="button" aria-pressed={kind === 'applications'} disabled={busy}
            className={'op-button' + (kind === 'applications' ? ' op-primary' : '')}
            onClick={() => setKind('applications')}>Applications</button>
          <button type="button" aria-pressed={kind === 'directory'} disabled={busy}
            className={'op-button' + (kind === 'directory' ? ' op-primary' : '')}
            onClick={() => setKind('directory')}>Staff directory</button>
        </div>
      </div>
      <AdminStaffRecords key={kind} request={request} kind={kind} onBusyChange={setBusy} />
    </div>
  )
}

export default function StaffJurisdictionWorkspace() {
  const { user, request, isAuthenticated } = useAuth()
  if (!isAuthenticated || typeof request !== 'function' || !user ||
    !['admin', 'citizen', ...STAFF_ROLES].includes(user.role_code)) {
    return <p role="alert">Staff workspace unavailable.</p>
  }

  const key = String(user.user_id) + ':' + user.role_code
  return user.role_code === 'admin'
    ? <AdminStaffPanel key={key} request={request} />
    : <PersonalStaffPanel key={key} request={request} user={user} />
}