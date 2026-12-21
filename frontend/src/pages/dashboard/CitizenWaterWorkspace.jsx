import { useEffect, useMemo, useRef, useState } from 'react'
import { Droplets, CloudRain, Bell, RefreshCw } from 'lucide-react'
import { useAuth } from '../../hooks/useAuth.js'
import { createWaterServicesApi, NOTICE_CATEGORIES } from '../../api/waterServicesApi.js'
import './CitizenWaterWorkspace.css'

const LABELS = {
  maintenance: 'Maintenance', service_update: 'Service update',
  conservation: 'Water conservation', general: 'General information',
}
const num = value => value === null ? 'Not recorded' : new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 }).format(value)
const date = value => new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value))
const month = value => new Intl.DateTimeFormat(undefined, { month: 'long', year: 'numeric', timeZone: 'UTC' })
  .format(new Date(value + 'T00:00:00Z'))
function message(error) {
  if (error?.status === 401 || error?.code === 'TOKEN_REVOKED') return 'Your session has changed. Sign in again.'
  if (error?.status === 403) return 'You do not have access to that district or action.'
  if (error?.status === 409) return 'This notice is no longer active. Refresh the list.'
  if (error?.status === 400 || error?.code === 'INVALID_WATER_SERVICE_REQUEST') return 'Check the required fields and selected values.'
  if (error?.status === 429) return 'Request limit reached. Try again shortly.'
  return 'Unable to retrieve or update water information. Refresh before trying again.'
}

// Cancel old results and never show a previous district's data while a new request loads.
function useWaterQuery(request, method, args, revision) {
  const key = JSON.stringify(args)
  const identity = useMemo(() => ({ request, method, key, revision }), [request, method, key, revision])
  const [result, setResult] = useState(null)
  useEffect(() => {
    const controller = new AbortController()
    async function load() {
      try {
        const data = await createWaterServicesApi(identity.request)[identity.method](
          ...JSON.parse(identity.key), { signal: controller.signal })
        if (!controller.signal.aborted) setResult({ identity, status: 'success', data })
      } catch (error) {
        if (!controller.signal.aborted) setResult({ identity, status: 'error', message: message(error) })
      }
    }
    void load()
    return () => controller.abort()
  }, [identity])
  return result?.identity === identity ? result : { status: 'loading' }
}
function Loading({ state, retry }) {
  if (state.status === 'loading') return <p role="status" className="cw-muted">Loading information…</p>
  if (state.status === 'error') return <div className="cw-error" role="alert">
    <p>{state.message}</p><button type="button" onClick={retry}>Retry</button>
  </div>
  return null
}

function Information({ request, district }) {
  const [revision, setRevision] = useState(0)
  const refresh = () => setRevision(v => v + 1)
  const state = useWaterQuery(request, 'information', [district], revision)
  return <>
    <div className="cw-section-header">
      <h3>Latest available records for {district}</h3>
      <button type="button" onClick={refresh}><RefreshCw size={15} aria-hidden="true" /> Refresh</button>
    </div>
    <Loading state={state} retry={refresh} />
    {state.status === 'success' && <>
      <div className="cw-grid">
        <section className="cw-card">
          <h3><Droplets size={19} aria-hidden="true" /> Groundwater observations</h3>
          {state.data.groundwater.length === 0 ? <p className="cw-muted">No groundwater observations are available for this district.</p> :
            state.data.groundwater.map(item => <div className="cw-source" key={item.source}>
              <p className="cw-source-label">{item.source} · {month(item.month)}</p>
              <strong className="cw-value">{num(item.mean_groundwater_depth_m)}
                {item.mean_groundwater_depth_m !== null && <small> m</small>}</strong>
              <p>Mean groundwater depth below ground level</p>
              <dl className="cw-stats"><div><dt>Wells</dt><dd>{num(item.well_count)}</dd></div>
                <div><dt>Observations</dt><dd>{num(item.observation_count)}</dd></div></dl>
            </div>)}
        </section>
        <section className="cw-card">
          <h3><CloudRain size={20} aria-hidden="true" /> Monthly precipitation</h3>
          {state.data.rainfall.length === 0 ? <p className="cw-muted">No monthly climate records are available for this district.</p> :
            state.data.rainfall.map(item => <div className="cw-source" key={item.source}>
              <p className="cw-source-label">{item.source} · {month(item.month)}</p>
              <strong className="cw-value">{num(item.precipitation_total_mm)}
                {item.precipitation_total_mm !== null && <small> mm</small>}</strong>
              <p>Recorded monthly precipitation</p>
              <dl className="cw-stats"><div><dt>Observation coverage</dt>
                <dd>{num(item.coverage_pct)}{item.coverage_pct !== null ? '%' : ''}</dd></div></dl>
            </div>)}
        </section>
      </div>
      <section className="cw-card">
        <h3>Household water service</h3>
        <p>Live tap-water availability, drinking-water quality and supply schedules are not connected to this system.</p>
        <p>Check Water Alerts for project announcements or use Complaints to report a local water issue.</p>
      </section>
    </>}
  </>
}
function NoticeForm({ publish, busy, district }) {
  async function submit(event) {
    event.preventDefault()
    const data = new FormData(event.currentTarget)
    const form = event.currentTarget
    if (!window.confirm('Publish this project announcement for ' + district + '?')) return
    const ok = await publish({
      district_name: district, category: String(data.get('category')),
      title: String(data.get('title')), message: String(data.get('message')),
      duration_hours: Number(data.get('duration')),
    })
    if (ok) form.reset()
  }
  return <form className="cw-card cw-form" onSubmit={submit}>
    <h3>Publish an announcement</h3>
    <p>Only publish project service updates for {district}. Do not include private complaint details, addresses, phone numbers or unverified official warnings.</p>
    <div className="cw-grid">
      <label>Category<select name="category" required defaultValue="service_update" disabled={busy}>
        {NOTICE_CATEGORIES.map(value => <option key={value} value={value}>{LABELS[value]}</option>)}
      </select></label>
      <label>Display duration<select name="duration" defaultValue="24" disabled={busy}>
        {[1, 24, 72, 168, 720].map(hours => <option key={hours} value={hours}>
          {hours < 24 ? hours + ' hour' : hours / 24 + (hours === 24 ? ' day' : ' days')}
        </option>)}
      </select></label>
    </div>
    <label>Title<input name="title" required maxLength={120} disabled={busy} placeholder="Enter announcement title" /></label>
    <label>Message<textarea name="message" required maxLength={1000} rows={4} disabled={busy} placeholder="Explain the service update" /></label>
    <button className="cw-primary" type="submit" disabled={busy}>Publish announcement</button>
  </form>
}
function NoticeCard({ item, manager, withdraw, busy }) {
  async function submit(event) {
    event.preventDefault()
    const form = event.currentTarget
    const reason = String(new FormData(form).get('reason'))
    if (!window.confirm('Withdraw announcement #' + item.notice_id + '?')) return
    await withdraw(item.notice_id, reason)
  }
  return <article className="cw-card cw-notice">
    <div className="cw-section-header">
      <span className="cw-category">{LABELS[item.category]}</span>
      {manager && <span className={'cw-status cw-' + item.status}>{item.status}</span>}
    </div>
    <h3>{item.title}</h3>
    <p className="cw-message">{item.message}</p>
    <div className="cw-meta"><span>#{item.notice_id} · {item.district_name}</span>
      <span>Published {date(item.published_at)}</span><span>Expires {date(item.expires_at)}</span></div>
    {manager && item.status === 'active' && <details>
      <summary>Withdraw announcement</summary>
      <form className="cw-form" onSubmit={submit}>
        <label>Reason<textarea name="reason" rows={2} required maxLength={500} disabled={busy} /></label>
        <button type="submit" disabled={busy}>Confirm withdrawal</button>
      </form>
    </details>}
  </article>
}

function Alerts({ request, district, manager }) {
  const [revision, setRevision] = useState(0)
  const [cursors, setCursors] = useState([null])
  const [busy, setBusy] = useState(false)
  const [feedback, setFeedback] = useState(null)
  const pending = useRef(null)
  useEffect(() => () => pending.current?.abort(), [])
  const cursor = cursors.at(-1)
  const state = useWaterQuery(request, 'notices', [district, { before_id: cursor }], revision)
  const refresh = () => { setCursors([null]); setRevision(v => v + 1) }
  async function mutate(method, args) {
    if (pending.current) return false
    const controller = new AbortController()
    pending.current = controller
    setBusy(true)
    setFeedback(null)
    try {
      await createWaterServicesApi(request)[method](...args, { signal: controller.signal })
      if (controller.signal.aborted) return false
      setFeedback({ error: false, text: method === 'publish' ? 'Announcement published.' : 'Announcement withdrawn.' })
      refresh()
      return true
    } catch (error) {
      if (!controller.signal.aborted) setFeedback({ error: true, text: message(error) })
      return false
    } finally {
      if (pending.current === controller) {
        pending.current = null
        if (!controller.signal.aborted) setBusy(false)
      }
    }
  }
  return <>
    {feedback && <p role={feedback.error ? 'alert' : 'status'} className={feedback.error ? 'cw-error' : 'cw-success'}>{feedback.text}</p>}
    {manager && <NoticeForm key={district} district={district} busy={busy} publish={fields => mutate('publish', [fields])} />}
    <div className="cw-section-header">
      <h3>{manager ? 'Announcement history' : 'Active announcements'}</h3>
      <button type="button" disabled={busy} onClick={refresh}><RefreshCw size={15} aria-hidden="true" /> Refresh</button>
    </div>
    <Loading state={state} retry={refresh} />
    {state.status === 'success' && <>
      {state.data.items.length === 0 && <p className="cw-card cw-muted">{manager
        ? 'No announcements have been recorded for this district.'
        : 'No active project announcements are recorded for this district. This does not confirm normal water supply.'}</p>}
      {!manager && state.data.items.some(item => item.status !== 'active')
        ? <p className="cw-error" role="alert">Unexpected notice history returned. Please refresh.</p>
        : state.data.items.map(item => <NoticeCard key={item.notice_id} item={item} manager={manager} busy={busy}
          withdraw={(id, reason) => mutate('withdraw', [id, reason])} />)}
      <div className="cw-pagination">
        <button type="button" disabled={busy || cursors.length === 1}
          onClick={() => setCursors(prev => prev.slice(0, -1))}>Previous</button>
        <span>Page {cursors.length}</span>
        <button type="button" disabled={busy || !state.data.next_before_id}
          onClick={() => setCursors(prev => [...prev, state.data.next_before_id])}>Next</button>
      </div>
    </>}
  </>
}
function WaterPanel({ mode, request, user }) {
  const manager = user.role_code !== 'citizen'
  const [revision, setRevision] = useState(0)
  const [selected, setSelected] = useState('')
  const list = useWaterQuery(request, 'districts', [], revision)
  const districts = list.status === 'success' ? list.data : []
  const district = districts.includes(selected) ? selected : (districts.length === 1 ? districts[0] : '')
  const refresh = () => setRevision(v => v + 1)
  return <section className="cw-workspace">
    <header className="cw-section-header">
      <div><h2>{mode === 'information' ? 'Water information' : manager ? 'Manage water alerts' : 'Water alerts'}</h2>
        <p>{mode === 'information' ? 'Explore the latest historical district records.' :
          manager ? 'Publish or withdraw district-specific project announcements.' : 'Read project service announcements for your selected district.'}</p></div>
      <Bell size={23} aria-hidden="true" />
    </header>
    <p className="cw-note">{mode === 'information'
      ? 'Historical regional records support planning. They do not establish current tap-water supply or safety.'
      : 'Research project announcements only; not official municipal notices or live outage reports.'}</p>
    <Loading state={list} retry={refresh} />
    {list.status === 'success' && <>
      {districts.length === 0 ? <p className="cw-note">No eligible service district is available. Municipality officers need administrator-confirmed jurisdiction.</p> :
        <label className="cw-district">District
          <select value={district} onChange={event => setSelected(event.target.value)}>
            <option value="">Select a district</option>
            {districts.map(name => <option key={name} value={name}>{name}</option>)}
          </select>
        </label>}
      {district && (mode === 'information'
        ? <Information key={district} request={request} district={district} />
        : <Alerts key={district} request={request} district={district} manager={manager} />)}
    </>}
  </section>
}
function WaterWorkspace({ mode }) {
  const { user, request, isAuthenticated } = useAuth()
  if (!isAuthenticated || !user || typeof request !== 'function' ||
    !['citizen', 'admin', 'municipality_officer'].includes(user.role_code)) return <p role="alert">Water services unavailable.</p>
  return <WaterPanel key={String(user.user_id) + ':' + user.role_code + ':' + mode} mode={mode} request={request} user={user} />
}
export function WaterInformationWorkspace() { return <WaterWorkspace mode="information" /> }
export function WaterAlertsWorkspace() { return <WaterWorkspace mode="alerts" /> }