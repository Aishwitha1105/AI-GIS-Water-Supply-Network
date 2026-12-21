import { useEffect, useId, useRef, useState } from 'react'
import { Bell, CheckCheck, RefreshCw } from 'lucide-react'
import { createNotificationApi } from '../../api/notificationApi.js'
import { useAuth } from '../../hooks/useAuth.js'
import './NotificationBell.css'

const LABELS = {
  staff_application_received: ['New staff application', 'A citizen has applied for a staff role.'],
  staff_application_approved: ['Staff application approved', 'Your application was approved. Sign in with your updated role.'],
  staff_application_rejected: ['Staff application reviewed', 'Your application was not approved. Review the outcome in your staff application.'],
  staff_account_created: ['Staff account created', 'Your staff account is available.'],
  staff_access_changed: ['Staff access changed', 'Your previous staff access has changed. Check your current role.'],
  district_confirmed: ['Service district confirmed', 'Your service jurisdiction has been confirmed or updated.'],
  complaint_received: ['New water complaint', 'A new complaint is waiting for administrative review.'],
  complaint_routed: ['Complaint assigned to you', 'A complaint has been routed to you for review.'],
  complaint_under_review: ['Complaint under review', 'Your complaint is being reviewed.'],
  complaint_assigned: ['Complaint assigned', 'A work order has been assigned for your complaint.'],
  complaint_in_progress: ['Work in progress', 'Work on your complaint has started.'],
  complaint_closed: ['Complaint closed', 'Your complaint has been closed by an authorized reviewer.'],
  work_assigned: ['New work assignment', 'A work order has been assigned to you.'],
  work_reassigned: ['Work transferred to you', 'An unfinished work order has been transferred to you.'],
  inspection_completed: ['Inspection completed', 'A work order inspection has been completed. Review the record if required.'],
}
const formatTime = value => new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value))
function targetFor(kind, role) {
  if (kind === 'staff_application_received') return 'staff_admin'
  if (kind === 'staff_access_changed') return 'profile'
  if (kind.startsWith('staff_') || kind === 'district_confirmed') {
    return role === 'citizen' ? 'staff_application' : 'staff_jurisdiction'
  }
  if (kind.startsWith('complaint_')) {
    if (kind === 'complaint_received' || kind === 'complaint_routed') return 'complaints'
    return role === 'citizen' ? 'tracking' : null
  }
  return 'maintenance'
}
function referenceLabel(kind) {
  if (kind.startsWith('staff_application')) return 'Application'
  if (kind.startsWith('complaint_')) return 'Complaint'
  if (kind.startsWith('work_') || kind === 'inspection_completed') return 'Work order'
  return 'Account'
}
function errorMessage(error) {
  if (error?.status === 401 || error?.code === 'TOKEN_REVOKED') return 'Your session has changed. Sign in again.'
  if (error?.status === 429) return 'Too many requests. Please try again shortly.'
  return 'Notifications could not be loaded or updated. Please refresh.'
}
function Panel({ request, user, modules, onSelectModule }) {
  const panelId = useId()
  const [open, setOpen] = useState(false)
  const [data, setData] = useState(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [revision, setRevision] = useState(0)
  const pending = useRef(null)
  const session = useRef(null)
  // Closed bell polls for the unread count; open panel is refreshed explicitly.
  // A fresh first page is loaded on opening, after mutations or when requested.
  useEffect(() => {
    const controller = new AbortController()
    session.current = controller
    let inFlight = false
    async function refresh() {
      if (inFlight || controller.signal.aborted) return
      inFlight = true
      try {
        const result = await createNotificationApi(request).list({}, { signal: controller.signal })
        if (!controller.signal.aborted) {
          setData(result)
          setError('')
        }
      } catch (err) {
        if (!controller.signal.aborted) setError(errorMessage(err))
      } finally {
        inFlight = false
        if (!controller.signal.aborted && !pending.current) setBusy(false)
      }
    }
    void refresh()
    const interval = open ? null : window.setInterval(refresh, 30000)
    return () => {
      controller.abort()
      if (interval !== null) window.clearInterval(interval)
      pending.current?.abort()
      pending.current = null
    }
  }, [request, open, revision])

  async function act(action, id) {
    if (pending.current || !session.current || session.current.signal.aborted) return
    const controller = new AbortController()
    pending.current = controller
    setBusy(true)
    setError('')
    try {
      const api = createNotificationApi(request)
      if (action === 'older') {
        const result = await api.list({ before_id: id }, { signal: controller.signal })
        if (!controller.signal.aborted) {
          setData(previous => previous ? {
            items: [...previous.items, ...result.items.filter(row =>
              !previous.items.some(old => old.notification_id === row.notification_id))],
            unread_count: result.unread_count,
            next_before_id: result.next_before_id,
          } : result)
        }
      } else {
        if (action === 'markAll') await api.markAllRead({ signal: controller.signal })
        else await api.markRead(id, { signal: controller.signal })
        if (!controller.signal.aborted) setRevision(value => value + 1)
      }
    } catch (err) {
      if (!controller.signal.aborted) setError(errorMessage(err))
    } finally {
      if (pending.current === controller) {
        pending.current = null
        if (!controller.signal.aborted) setBusy(false)
      }
    }
  }
  const unread = data?.unread_count
  return (
    <section className="ag-notifications" aria-label="Notifications">
      <button className="ag-notification-toggle" type="button" disabled={busy}
        aria-expanded={open} aria-controls={open ? panelId : undefined}
        aria-label={unread === undefined ? 'Notifications' : 'Notifications, ' + unread + ' unread'}
        onClick={() => setOpen(value => !value)}>
        <Bell size={18} aria-hidden="true" />
        <span>Notifications</span>
        {unread > 0 && <span className="ag-notification-count">{unread > 99 ? '99+' : unread}</span>}
        {error && !open && <span className="ag-notification-warning" aria-label="Refresh needed">!</span>}
      </button>
      {open && (
        <div id={panelId} className="ag-notification-panel">
          <header className="ag-notification-heading">
            <div>
              <h2>Notifications</h2>
              <p aria-live="polite">{unread === undefined ? 'Loading notifications…' : unread + ' unread'}</p>
            </div>
            <div className="ag-notification-actions">
              <button type="button" disabled={busy} onClick={() => setRevision(value => value + 1)}>
                <RefreshCw size={15} aria-hidden="true" /> Refresh
              </button>
              <button type="button" disabled={busy || !unread} onClick={() => void act('markAll')}>
                <CheckCheck size={16} aria-hidden="true" /> Mark all read
              </button>
            </div>
          </header>
          {error && <p className="ag-notification-error" role="alert">{error}</p>}
          {!error && data?.items.length === 0 && <p className="ag-notification-empty">You're all caught up. New updates will appear here.</p>}
          {data?.items.length > 0 && (
            <ul className="ag-notification-list">
              {data.items.map(item => {
                const [title, message] = LABELS[item.kind]
                const target = targetFor(item.kind, user.role_code)
                const module = modules.find(candidate => candidate.id === target)
                return (
                  <li key={item.notification_id} className={item.read_at === null ? 'ag-notification-unread' : ''}>
                    <div className="ag-notification-item-heading">
                      <strong>{title}</strong>
                      {item.read_at === null && <span className="ag-notification-new">Unread</span>}
                    </div>
                    <p>{message}</p>
                    <div className="ag-notification-meta">
                      <span>{referenceLabel(item.kind)} #{item.reference_id}</span>
                      <time dateTime={item.created_at}>{formatTime(item.created_at)}</time>
                    </div>
                    <div className="ag-notification-actions">
                      {module && <button type="button" disabled={busy} onClick={() => {
                        onSelectModule(module.id)
                        setOpen(false)
                      }}>Open {module.label}</button>}
                      {item.read_at === null && <button type="button" disabled={busy}
                        onClick={() => void act('mark', item.notification_id)}>Mark read</button>}
                    </div>
                  </li>
                )
              })}
            </ul>
          )}
          {data?.next_before_id && <button type="button" className="ag-notification-older" disabled={busy}
            onClick={() => void act('older', data.next_before_id)}>Load older notifications</button>}
        </div>
      )}
    </section>
  )
}
export default function NotificationBell({ modules, onSelectModule }) {
  const { user, request, isAuthenticated } = useAuth()
  if (!isAuthenticated || !user || typeof request !== 'function') return null
  return <Panel key={String(user.user_id) + ':' + user.role_code} request={request} user={user}
    modules={modules} onSelectModule={onSelectModule} />
}