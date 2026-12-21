import { useEffect, useMemo, useRef, useState } from 'react'
import { useAuth } from '../../hooks/useAuth.js'
import {
  createOperationsApi, COMPLAINT_STATES, WORK_STATES, PRIORITIES,
  CATEGORIES, WORK_TYPES, CONDITIONS,
} from '../../api/operationsApi.js'
import '../../components/intelligence/Intelligence.css'
import '../../components/operations/Operations.css'
import { ComplaintLocationPicker, ComplaintPhotos } from './ComplaintEvidenceWorkspace.jsx'

const REVIEWERS = ['admin', 'municipality_officer']
const STAFF = [...REVIEWERS, 'field_engineer']
const PAGE_SIZE = 25
const LABELS = {
  no_water: 'No water', low_pressure: 'Low pressure', water_quality: 'Water quality',
  irregular_supply: 'Irregular supply', visible_leakage: 'Visible leakage',
  other: 'Other', under_review: 'Under review', in_progress: 'In progress',
}
const readable = value => LABELS[value] ?? (typeof value === 'string'
  ? value.replaceAll('_', ' ').replace(/^./, ch => ch.toUpperCase()) : 'Unavailable')
const timeLabel = value => value ? new Intl.DateTimeFormat(undefined, {
  dateStyle: 'medium', timeStyle: 'short',
}).format(new Date(value)) : 'Not recorded'
const option = value => ({ value, label: readable(value) })
const staffLabel = row => [row.first_name, row.last_name].filter(Boolean).join(' ') || 'Staff #' + row.user_id
const string = (form, name) => String(form.get(name) ?? '').trim()

function errorMessage(error, mutation = false) {
  const status = error?.status
  if (status === 401 || error?.code === 'TOKEN_REVOKED') return 'Your session is no longer valid. Sign in again.'
  if (error?.code === 'OFFICER_NOT_ASSIGNED') return 'The administrator must assign this complaint to you before you can review it.'
  if (error?.code === 'LOCATION_OUTSIDE_DISTRICT') return 'Select a location inside the chosen service district or clear the map point.'
  if (error?.code === 'DISTRICT_BOUNDARY_UNAVAILABLE') return 'No stored boundary is available. Clear the map point and submit again.'
  if (status === 403) return 'Your account does not have permission for this action.'
  if (error?.code === 'INVALID_OPERATIONS_REQUEST' && typeof error?.message === 'string' && /district/i.test(error.message)) {
    return 'Check the service district and select a staff member eligible for that district.'
  }
  if (status === 404) return 'Record not found or no longer accessible. Refresh the list.'
  if (status === 409) return 'The record changed or the action is not permitted in its current state. Refresh before continuing.'
  if (status === 429) return 'Request limit reached. Wait before trying again.'
  if (status === 400 || error?.code === 'INVALID_OPERATIONS_REQUEST') return 'Check the supplied fields and selected records.'
  if (mutation) return 'Could not confirm the update. Refresh the record before retrying; the server may have saved it.'
  return 'Unable to load operations data. Refresh to retry.'
}

// A query result is only displayed for its exact request, session and page key.
function useOperationsQuery(request, session, method, args, revision, enabled = true) {
  const [result, setResult] = useState(null)
  const argsKey = JSON.stringify(args)
  const identity = useMemo(() => ({
    request, session, method, argsKey, revision, enabled,
  }), [request, session, method, argsKey, revision, enabled])

  useEffect(() => {
    if (!identity.enabled) return
    const controller = new AbortController()
    let active = true

    async function load() {
      try {
        const api = createOperationsApi(identity.request)
        const data = await api[identity.method](...JSON.parse(identity.argsKey), { signal: controller.signal })
        if (active && !controller.signal.aborted) setResult({ identity, status: 'success', data })
      } catch (error) {
        if (active && !controller.signal.aborted) {
          setResult({ identity, status: 'error', error: errorMessage(error) })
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

function useOperationsMutation(request, onSuccess) {
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState(null)
  const controllerRef = useRef(null)
  useEffect(() => () => controllerRef.current?.abort(), [])

  async function run(action, id, buildBody) {
    if (controllerRef.current) return false
    const controller = new AbortController()
    controllerRef.current = controller
    setBusy(true)
    setMessage(null)
    try {
      const body = buildBody()
      const api = createOperationsApi(request)
      const data = await api.mutate(action, id, body, { signal: controller.signal })
      if (controller.signal.aborted) return false
      setMessage({ error: false, text: 'Update saved.' })
      onSuccess(action, data)
      return true
    } catch (error) {
      if (!controller.signal.aborted) setMessage({ error: true, text: errorMessage(error, true) })
      return false
    } finally {
      if (controllerRef.current === controller) {
        controllerRef.current = null
        if (!controller.signal.aborted) setBusy(false)
      }
    }
  }
  return { busy, message, run }
}

function RequestState({ state, onRefresh }) {
  if (state.status === 'loading') return <p role="status">Loading records…</p>
  if (state.status === 'error') return (
    <div className="op-error" role="alert">
      <p>{state.error}</p>
      <button type="button" className="op-button" onClick={onRefresh}>Retry</button>
    </div>
  )
  return null
}

function Status({ value }) {
  return <span className={'op-status op-status-' + value}>{readable(value)}</span>
}

function SelectField({ label, name, options, placeholder = 'Select an option', required = true, value, onChange, defaultValue }) {
  return (
    <label className="op-field">
      <span>{label}</span>
      <select name={name} required={required}
        {...(value === undefined ? { defaultValue: defaultValue ?? '' } : {
          value, onChange: event => onChange(event.target.value),
        })}>
        {placeholder !== null && <option value="">{placeholder}</option>}
        {options.map(item => <option value={item.value} key={item.value}>{item.label}</option>)}
      </select>
    </label>
  )
}
function TextField({ label, name, maximum, required = true, multiline = false, defaultValue, placeholder }) {
  const Input = multiline ? 'textarea' : 'input'
  return (
    <label className={'op-field' + (multiline ? ' op-wide' : '')}>
      <span>{label}</span>
      <Input name={name} required={required} maxLength={maximum}
        defaultValue={defaultValue} placeholder={placeholder} {...(multiline ? { rows: 3 } : {})} />
    </label>
  )
}
function ActionForm({ action, id = null, run, body, children, button, reset = false, disabled = false }) {
  async function submit(event) {
    event.preventDefault()
    if (disabled) return
    const element = event.currentTarget
    const values = new FormData(element)
    if (await run(action, id, () => body(values))) {
      if (reset && element.isConnected) element.reset()
    }
  }
  return (
    <form className="op-form" onSubmit={submit}>
      <div className="op-form-grid">{children}</div>
      <button className="op-button op-primary" type="submit" disabled={disabled}>{button}</button>
    </form>
  )
}

function CitizenForm({ catalogue, run, request }) {
  const [network, setNetwork] = useState(catalogue.networks[0]?.network_id ?? '')
  const [zone, setZone] = useState('')
  const [node, setNode] = useState('')
  const [district, setDistrict] = useState('')
  const networks = catalogue.networks.map(row => ({ value: row.network_id, label: row.network_id }))
  const zones = catalogue.zones.filter(row => row.network_id === network)
  const nodes = catalogue.nodes.filter(row => row.network_id === network && row.zone_id === zone)
  if (!networks.length) return <p>No demonstration network is available for complaint submission.</p>
  return (
    <section className="op-panel">
      <h3>Submit a complaint</h3>
      <p>Choose your service district and locality so the right staff can review your request.</p>
      <p>The model supply zone is for the demonstration; it is not a verified municipal service boundary. Do not include private addresses or contact details.</p>
      <p>You can attach photographs after the complaint is saved.</p>
      <ActionForm action="submitComplaint" run={run} button="Submit complaint" reset
        body={form => ({
          district_name: district, municipality: string(form, 'municipality'),
          network_id: network, zone_id: zone, node_id: node || null,
          category: string(form, 'category'), description: string(form, 'description'),
          latitude: string(form, 'latitude') === '' ? null : Number(string(form, 'latitude')),
          longitude: string(form, 'longitude') === '' ? null : Number(string(form, 'longitude')),
        })}>
        <SelectField label="Service district" options={catalogue.districts.map(row => ({ value: row.district_name, label: row.district_name }))}
          value={district} onChange={setDistrict} />
        <TextField label="Municipality / locality" name="municipality" maximum={120} placeholder="Enter your locality or municipality" />
        <ComplaintLocationPicker key={district} request={request} district={district} />
        <SelectField label="Model network" options={networks} value={network}
          onChange={value => { setNetwork(value); setZone(''); setNode('') }} />
        <SelectField label="Supply zone" options={zones.map(row => ({ value: row.zone_id, label: 'Zone ' + row.zone_id }))}
          value={zone} onChange={value => { setZone(value); setNode('') }} />
        <SelectField label="Model node (optional)" options={nodes.map(row => ({ value: row.node_id, label: row.node_id }))}
          required={false} placeholder="No node selected" value={node} onChange={setNode} />
        <SelectField label="Complaint category" name="category" options={CATEGORIES.map(option)} />
        <TextField label="Describe the issue" name="description" maximum={2000} multiline
          placeholder="Describe the demonstration water-service issue." />
      </ActionForm>
    </section>
  )
}

function WorkForm({ catalogue, run, complaint = null, role }) {
  const [network, setNetwork] = useState(complaint?.network_id ?? catalogue.networks[0]?.network_id ?? '')
  const [pipe, setPipe] = useState('')
  const [selectedDistrict, setSelectedDistrict] = useState(catalogue.service_district ?? '')
  const [engineer, setEngineer] = useState('')
  const district = complaint ? complaint.district_name : role === 'municipality_officer'
    ? catalogue.service_district : selectedDistrict
  const districts = role === 'municipality_officer'
    ? catalogue.districts.filter(row => row.district_name === catalogue.service_district)
    : catalogue.districts
  const pipes = catalogue.pipes.filter(row => row.network_id === network)
  const engineers = catalogue.engineers.filter(row => row.district_name === district)
    .map(row => ({ value: row.user_id, label: staffLabel(row) + ' (#' + row.user_id + ')' }))
  const eligibleEngineer = engineers.some(row => row.value === engineer)
  if (complaint && !district) return <p className="op-notice">This older complaint has no service district. New district-based work cannot be assigned to it.</p>
  if (role === 'municipality_officer' && !catalogue.service_district) {
    return <p className="op-notice">Your service district is not confirmed. Ask the administrator to assign your district before creating work.</p>
  }
  if (!catalogue.networks.length) return <p>No model network is available.</p>
  return (
    <ActionForm action={complaint ? 'assignComplaint' : 'createWorkOrder'} id={complaint?.complaint_id ?? null}
      run={run} button={complaint ? 'Assign work order' : 'Create and assign work order'} reset={!complaint}
      disabled={!district || !pipe || !eligibleEngineer}
      body={form => {
        const scheduled = string(form, 'scheduled_at')
        return {
          ...(complaint ? {} : { network_id: network, district_name: district, municipality: string(form, 'municipality') }),
          pipe_id: pipe, title: string(form, 'title'), description: string(form, 'description'),
          work_type: string(form, 'work_type'), priority: string(form, 'priority'),
          engineer_id: engineer,
          scheduled_at: scheduled ? new Date(scheduled).toISOString() : null,
        }
      }}>
      {!complaint && <>
        {role === 'municipality_officer' ? <label className="op-field"><span>Service district</span>
          <input value={district ?? ''} readOnly /></label> :
          <SelectField label="Service district" options={districts.map(row => ({ value: row.district_name, label: row.district_name }))}
            value={district ?? ''} onChange={value => { setSelectedDistrict(value); setEngineer('') }} />}
        <TextField label="Municipality / locality" name="municipality" maximum={120} />
        <SelectField label="Model network"
          options={catalogue.networks.map(row => ({ value: row.network_id, label: row.network_id }))}
          value={network} onChange={value => { setNetwork(value); setPipe('') }} />
      </>}
      {complaint && <p className="op-wide">Service district: {district} · {complaint.municipality}. Select a model pipe for the inspection.</p>}
      <SelectField label="Model pipeline" options={pipes.map(row => ({ value: row.pipe_id, label: row.pipe_id }))}
        value={pipe} onChange={setPipe} />
      <SelectField label="Local field engineer" options={engineers}
        value={eligibleEngineer ? engineer : ''} onChange={setEngineer} />
      {district && !engineers.length && <p className="op-notice op-wide">No active field engineer is confirmed for {district}. Ask the administrator to confirm an eligible engineer.</p>}
      {!district && <p className="op-wide">Select a district to find eligible field engineers.</p>}
      <TextField label="Work order title" name="title" maximum={150} />
      <SelectField label="Work type" name="work_type" options={WORK_TYPES.map(option)} defaultValue="inspection" />
      <SelectField label="Priority" name="priority" options={PRIORITIES.map(option)} defaultValue={complaint?.priority ?? 'medium'} />
      <label className="op-field">
        <span>Scheduled date and time (optional, local time)</span>
        <input type="datetime-local" name="scheduled_at" />
      </label>
      <TextField label="Work description" name="description" maximum={2000} multiline />
    </ActionForm>
  )
}

function OfficerRouting({ item, catalogue, run }) {
  const officers = catalogue.officers.filter(row => row.district_name === item.district_name)
  const [officer, setOfficer] = useState('')
  if (!item.district_name) return <p className="op-notice">This older complaint has no service district. It cannot be routed to a local officer.</p>
  return (
    <section className="op-action">
      <h4>{item.assigned_officer_id ? 'Change assigned officer' : 'Route to municipality officer'}</h4>
      <p>Only active officers confirmed for {item.district_name} can be selected.</p>
      {!officers.length ? <p className="op-notice">No eligible officer is available. Confirm an officer for this district in Staff Approvals.</p> : (
        <ActionForm action="routeComplaint" id={item.complaint_id} run={run} disabled={!officer || officer === item.assigned_officer_id || !officers.some(row => row.user_id === officer)}
          button={item.assigned_officer_id ? 'Change officer' : 'Assign officer'}
          body={() => ({ officer_id: officer })}>
          <SelectField label="Municipality officer" options={officers.map(row => ({ value: row.user_id, label: staffLabel(row) + ' (#' + row.user_id + ')' }))}
            value={officer} onChange={setOfficer} />
        </ActionForm>
      )}
    </section>
  )
}

function Timeline({ rows }) {
  return (
    <section className="op-timeline-section">
      <h4>Status history</h4>
      <ol className="op-timeline">
        {rows.map((row, index) => (
          <li key={index + ':' + row.changed_at}>
            <div><Status value={row.new_status} /> <time dateTime={row.changed_at}>{timeLabel(row.changed_at)}</time></div>
            {row.remarks && <p>{row.remarks}</p>}
          </li>
        ))}
      </ol>
    </section>
  )
}

function DetailsGrid({ values }) {
  return (
    <dl className="op-details">
      {values.map(([key, value]) => <div key={key}><dt>{key}</dt><dd>{value}</dd></div>)}
    </dl>
  )
}

function ComplaintDetail({ data, role, userId, catalogue, run, request }) {
  const item = data.complaint
  const reviewer = REVIEWERS.includes(role)
  const assignedOfficer = catalogue?.officers.find(row => row.user_id === item.assigned_officer_id)
  const canReview = role === 'admin' || (role === 'municipality_officer' && catalogue?.service_district === item.district_name &&
    item.district_name !== null && item.assigned_officer_id === String(userId))
  const officerLabel = item.assigned_officer_id === null ? 'Not assigned' :
    item.assigned_officer_id === String(userId) ? 'You' : assignedOfficer ? staffLabel(assignedOfficer) : 'Officer #' + item.assigned_officer_id
  const linked = data.linked_work_orders
  const readyToClose = item.status === 'under_review' && linked.length === 0 ||
    item.status === 'in_progress' && linked.length > 0 && linked.every(row => row.status === 'completed')
  return (
    <>
      <DetailsGrid values={[
        ['Complaint', '#' + item.complaint_id], ['Status', <Status value={item.status} />],
        ['Category', readable(item.category)], ['Priority', readable(item.priority)],
        ['Service district', item.district_name ?? 'Not recorded'], ['Municipality / locality', item.municipality ?? 'Not recorded'],
        ...(reviewer ? [['Assigned officer', officerLabel], ['Officer assigned', timeLabel(item.officer_assigned_at)]] : []),
        ['Reported coordinates', item.latitude === null ? 'Not recorded' : item.latitude.toFixed(6) + ', ' + item.longitude.toFixed(6)],
        ['Model network', item.network_id], ['Model zone', item.zone_id], ['Node', item.node_id ?? 'Not selected'],
        ['Submitted', timeLabel(item.created_at)], ['Closed', timeLabel(item.closed_at)],
      ]} />
      {item.latitude !== null && item.district_name !== null &&
        <ComplaintLocationPicker key={item.complaint_id} request={request} district={item.district_name}
          readOnly latitude={item.latitude} longitude={item.longitude} />}
      <ComplaintPhotos request={request} complaint={item} role={role} />
      <h4>Issue description</h4>
      <p className="op-description">{item.description}</p>
      <Timeline rows={data.history} />
      {role !== 'citizen' && (
        <section>
          <h4>Linked work orders</h4>
          {linked.length ? linked.map(row => (
            <div className="op-linked" key={row.work_order_id}>
              <strong>#{row.work_order_id} · {row.title}</strong>
              <span>{row.pipe_id}</span><Status value={row.status} />
            </div>
          )) : <p>No visible work orders linked.</p>}
        </section>
      )}
      {role === 'admin' && item.status !== 'closed' && catalogue &&
        <OfficerRouting key={item.complaint_id + ':' + (item.assigned_officer_id ?? '')} item={item} catalogue={catalogue} run={run} />}
      {role === 'municipality_officer' && !canReview && item.status !== 'closed' &&
        <p className="op-notice">You can view this district complaint. Only its assigned officer or the administrator can update it.</p>}
      {canReview && item.status === 'submitted' && (
        <section className="op-action">
          <h4>Review complaint</h4>
          <ActionForm action="reviewComplaint" id={item.complaint_id} run={run} button="Save review"
            body={form => ({ priority: string(form, 'priority'), remarks: string(form, 'remarks') })}>
            <SelectField label="Review priority" name="priority" options={PRIORITIES.map(option)} defaultValue={item.priority} />
            <TextField label="Review notes" name="remarks" maximum={1000} multiline />
          </ActionForm>
        </section>
      )}
      {canReview && item.status === 'under_review' && !linked.length && catalogue && (
        <section className="op-action">
          <h4>Assign maintenance work</h4>
          <WorkForm catalogue={catalogue} run={run} complaint={item} role={role} />
        </section>
      )}
      {canReview && readyToClose && (
        <section className="op-action">
          <h4>{linked.length ? 'Confirm resolution' : 'Close without maintenance work'}</h4>
          <p>{linked.length ? 'Review the completed inspection before closing the complaint.' : 'Use this only when review establishes that no maintenance order is required.'}</p>
          <ActionForm action="closeComplaint" id={item.complaint_id} run={run} button="Close complaint"
            body={form => ({ remarks: string(form, 'remarks') })}>
            <TextField label="Closure reason" name="remarks" maximum={1000} multiline />
          </ActionForm>
        </section>
      )}
    </>
  )
}

function WorkDetail({ data, role, userId, run }) {
  const item = data.work_order
  const assignedToMe = role === 'field_engineer' &&
    data.assignments.some(a => a.engineer_id === String(userId) && a.ended_at === null)
  return (
    <>
      <DetailsGrid values={[
        ['Work order', '#' + item.work_order_id], ['Status', <Status value={item.status} />],
        ['Service district', item.district_name ?? 'Not recorded'], ['Municipality / locality', item.municipality ?? 'Not recorded'],
        ['Model network', item.network_id], ['Model pipeline', item.pipe_id],
        ['Work type', readable(item.work_type)], ['Priority', readable(item.priority)],
        ['Scheduled', timeLabel(item.scheduled_at)], ['Completed', timeLabel(item.completed_at)],
      ]} />
      <h4>{item.title}</h4>
      <p className="op-description">{item.description}</p>
      <h4>Assigned engineer</h4>
      {data.assignments.length ? data.assignments.map((row, index) => (
        <p key={row.engineer_id + ':' + index}>
          {staffLabel({ ...row, user_id: row.engineer_id })} · {row.ended_at ? 'Assignment ended' : 'Active assignment'}
        </p>
      )) : <p>No assignment records.</p>}
      <h4>Linked complaints</h4>
      <p>{data.linked_complaints.length ? data.linked_complaints.map(row => '#' + row.complaint_id).join(', ') : 'Standalone work order'}</p>
      <Timeline rows={data.history} />
      <h4>Inspection evidence</h4>
      {!data.inspections.length && <p>No inspection recorded yet.</p>}
      {data.inspections.map(row => (
        <div className="op-inspection" key={row.inspection_id}>
          <DetailsGrid values={[
            ['Recorded', timeLabel(row.inspected_at)], ['Condition', readable(row.condition_assessment)],
            ['Follow-up required', row.follow_up_required ? 'Yes' : 'No'],
          ]} />
          <p className="op-description">{row.findings}</p>
        </div>
      ))}
      {assignedToMe && item.status === 'assigned' && (
        <section className="op-action">
          <h4>Start assigned work</h4>
          <ActionForm action="startWorkOrder" id={item.work_order_id} run={run} button="Start work"
            body={form => ({ remarks: string(form, 'remarks') || null })}>
            <TextField label="Notes (optional)" name="remarks" maximum={1000} required={false} multiline />
          </ActionForm>
        </section>
      )}
      {assignedToMe && item.status === 'in_progress' && (
        <section className="op-action">
          <h4>Record inspection and complete work</h4>
          <p>Record the inspection results. The reviewer will close linked complaints separately.</p>
          <ActionForm action="completeWorkOrder" id={item.work_order_id} run={run} button="Record inspection and complete"
            body={form => ({
              findings: string(form, 'findings'), condition_assessment: string(form, 'condition_assessment'),
              follow_up_required: form.get('follow_up_required') === 'on', remarks: string(form, 'remarks') || null,
            })}>
            <TextField label="Inspection findings" name="findings" maximum={2000} multiline />
            <SelectField label="Condition assessment" name="condition_assessment" options={CONDITIONS.map(option)} />
            <label className="op-check"><input type="checkbox" name="follow_up_required" /> Follow-up inspection required</label>
            <TextField label="Completion notes (optional)" name="remarks" maximum={1000} required={false} multiline />
          </ActionForm>
        </section>
      )}
    </>
  )
}

function RecordsTable({ kind, data, selected, onSelect }) {
  const complaints = kind === 'complaints'
  if (!data.rows.length) return <p>No records match this selection.</p>
  return (
    <div className="op-table-wrap">
      <table className="op-table">
        <thead><tr>
          <th scope="col">ID</th><th scope="col">{complaints ? 'Category' : 'Work order'}</th>
          <th scope="col">District / locality</th>
          <th scope="col">{complaints ? 'Model zone' : 'Model pipeline'}</th><th scope="col">Priority</th>
          <th scope="col">Status</th><th scope="col">Created</th><th scope="col">Details</th>
        </tr></thead>
        <tbody>{data.rows.map(row => {
          const id = complaints ? row.complaint_id : row.work_order_id
          return (
            <tr key={id} className={id === selected ? 'op-selected' : ''}>
              <td>#{id}</td><td>{complaints ? readable(row.category) : row.title}</td>
              <td>{row.district_name ?? 'Not recorded'}{row.municipality ? ' · ' + row.municipality : ''}</td>
              <td>{complaints ? row.zone_id : row.pipe_id}</td>
              <td>{readable(row.priority)}</td><td><Status value={row.status} /></td>
              <td>{timeLabel(row.created_at)}</td>
              <td><button type="button" className="op-button" aria-pressed={id === selected}
                aria-label={'View ' + (complaints ? 'complaint ' : 'work order ') + id}
                onClick={() => onSelect(id)}>View</button></td>
            </tr>
          )
        })}</tbody>
      </table>
    </div>
  )
}

function OperationsContent({ request, user, kind, tracking }) {
  const role = user.role_code
  const session = String(user.user_id) + ':' + role
  const complaints = kind === 'complaints'
  const reviewer = REVIEWERS.includes(role)
  const [status, setStatus] = useState('')
  const [offset, setOffset] = useState(0)
  const [selected, setSelected] = useState(null)
  const [revision, setRevision] = useState(0)
  const [showCreate, setShowCreate] = useState(false)
  const refresh = () => setRevision(value => value + 1)
  const canCreate = complaints ? role === 'citizen' && !tracking : reviewer
  const needsCatalogue = canCreate || (complaints && reviewer)
  const catalogueState = useOperationsQuery(request, session, 'catalogue', [], revision, needsCatalogue)
  const list = useOperationsQuery(request, session, 'list', [kind, { limit: PAGE_SIZE, offset, status }], revision)
  const detail = useOperationsQuery(request, session, 'detail', [kind, selected], revision, selected !== null)
  const { busy, message, run } = useOperationsMutation(request, (action, data) => {
    if (action === 'submitComplaint' || action === 'createWorkOrder') {
      setStatus('')
      setOffset(0)
      setSelected(complaints ? data.complaint.complaint_id : data.work_order.work_order_id)
      setShowCreate(false)
    }
    refresh()
  })
  const title = complaints ? tracking ? 'Track requests' : role === 'citizen' ? 'My complaints' : role === 'municipality_officer' ? 'District complaints' : 'Complaint management' : 'Maintenance management'
  const detailsData = detail.status === 'success' ? detail.data : null
  const catalogue = catalogueState.status === 'success' ? catalogueState.data : null

  return (
    <div className="op-workspace">
      <header className="op-heading">
        <div>
          <h2>{title}</h2>
          <p>{complaints ? role === 'citizen' ? 'Report water issues and follow your requests.' : role === 'municipality_officer' ? 'Review requests assigned to you in your service district.' : role === 'admin' ? 'Review requests and assign eligible district officers.' : 'View complaints linked to your assigned work.' : 'Track inspections, maintenance tasks and recorded results.'}</p>
        </div>
        {canCreate && <button type="button" className="op-button op-primary" disabled={busy}
          aria-expanded={showCreate} onClick={() => setShowCreate(value => !value)}>
          {showCreate ? 'Close form' : complaints ? 'New complaint' : 'New work order'}
        </button>}
      </header>
      <div className="op-notice">Project service requests · No notifications are sent to municipal authorities.</div>
      {role === 'municipality_officer' && catalogue && <p>Service district: {catalogue.service_district ?? 'Not confirmed'}</p>}
      {busy && <p role="status">Saving update… Please wait.</p>}
      {message && <div className={message.error ? 'op-error' : 'op-success'} role={message.error ? 'alert' : 'status'}>{message.text}</div>}
      <fieldset className="op-content" disabled={busy}>
        {needsCatalogue && catalogueState.status !== 'success' && <RequestState state={catalogueState} onRefresh={refresh} />}
        {canCreate && showCreate && catalogue && (complaints ? (
          <CitizenForm catalogue={catalogue} run={run} request={request} />
        ) : (
          <section className="op-panel">
            <h3>Create standalone maintenance work</h3>
            <WorkForm catalogue={catalogue} run={run} role={role} />
          </section>
        ))}
        <section className="op-panel">
          <div className="op-panel-heading">
            <div><h3>{complaints ? 'Complaint records' : 'Work orders'}</h3>
              <p>{list.status === 'success' ? list.data.total + ' matching records' : 'Loading authorised records'}</p></div>
            <button type="button" className="op-button" onClick={refresh}>Refresh</button>
          </div>
          <div className="op-filter">
            <SelectField label="Status" options={(complaints ? COMPLAINT_STATES : WORK_STATES).map(option)}
              placeholder="All statuses" required={false} value={status}
              onChange={value => { setStatus(value); setOffset(0); setSelected(null) }} />
          </div>
          {list.status !== 'success' ? <RequestState state={list} onRefresh={refresh} /> : (
            <>
              <RecordsTable kind={kind} data={list.data} selected={selected} onSelect={setSelected} />
              <div className="op-pagination">
                <button type="button" className="op-button" disabled={!offset}
                  onClick={() => { setSelected(null); setOffset(value => Math.max(0, value - PAGE_SIZE)) }}>Previous</button>
                <span>{list.data.total && list.data.rows.length ? (offset + 1) + '–' + (offset + list.data.rows.length) + ' of ' + list.data.total : 'No records on this page'}</span>
                <button type="button" className="op-button"
                  disabled={offset + PAGE_SIZE >= list.data.total || offset + PAGE_SIZE > 100000}
                  onClick={() => { setSelected(null); setOffset(value => value + PAGE_SIZE) }}>Next</button>
              </div>
            </>
          )}
        </section>
        {selected !== null && (
          <section className="op-panel" aria-label="Selected record">
            <div className="op-panel-heading">
              <h3>{complaints ? 'Complaint' : 'Work order'} #{selected}</h3>
              <button type="button" className="op-button" onClick={() => setSelected(null)}>Close details</button>
            </div>
            {detailsData ? complaints ? (
              <ComplaintDetail key={selected + ':' + detailsData.complaint.status} data={detailsData} role={role} userId={user.user_id} catalogue={catalogue} run={run} request={request} />
            ) : (
              <WorkDetail key={selected + ':' + detailsData.work_order.status} data={detailsData} role={role} userId={user.user_id} run={run} />
            ) : <RequestState state={detail} onRefresh={refresh} />}
          </section>
        )}
      </fieldset>
    </div>
  )
}

function OperationsWorkspace({ kind, tracking = false }) {
  const { user, request, isAuthenticated } = useAuth()
  const allowed = kind === 'workOrders' ? STAFF.includes(user?.role_code) :
    tracking ? user?.role_code === 'citizen' : [...STAFF, 'citizen'].includes(user?.role_code)
  if (!isAuthenticated || !allowed || typeof request !== 'function') {
    return <section className="op-panel" role="alert">Operations access unavailable.</section>
  }
  return <OperationsContent key={String(user.user_id) + ':' + user.role_code + ':' + kind + ':' + tracking}
    user={user} request={request} kind={kind} tracking={tracking} />
}
export function ComplaintsWorkspace() { return <OperationsWorkspace kind="complaints" /> }
export function TrackingWorkspace() { return <OperationsWorkspace kind="complaints" tracking /> }
export function MaintenanceWorkspace() { return <OperationsWorkspace kind="workOrders" /> }