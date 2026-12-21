import { useEffect, useMemo, useState } from 'react'
import { ArrowUpRight, Info, RefreshCw } from 'lucide-react'
import { useAuth } from '../../hooks/useAuth.js'
import { createDashboardApi } from '../../api/dashboardApi.js'
import { buildIntelligenceItems } from '../../features/dashboard/intelligenceFeed.js'

function errorMessage(error) {
  if (error?.status === 401 || error?.code === 'TOKEN_REVOKED') return 'Sign in again to refresh your information.'
  if (error?.status === 403) return 'This information is not available to your account.'
  if (error?.status === 429) return 'Too many requests. Please wait and try again.'
  return 'Unable to load the latest project records. Try refreshing.'
}

export default function IntelligenceFeed({ user, modules, title, onSelectModule }) {
  const { request } = useAuth()
  const [revision, setRevision] = useState(0)
  const [result, setResult] = useState(null)
  const userId = String(user.user_id)
  const role = user.role_code
  const identity = useMemo(() => ({ request, userId, role, revision }), [request, userId, role, revision])

  useEffect(() => {
    const controller = new AbortController()
    async function load() {
      try {
        const data = await createDashboardApi(identity.request).getOverview(identity.role, {
          signal: controller.signal,
        })
        if (!controller.signal.aborted) setResult({ identity, status: 'success', data })
      } catch (error) {
        if (!controller.signal.aborted) setResult({ identity, status: 'error', message: errorMessage(error) })
      }
    }
    void load()
    return () => controller.abort()
  }, [identity])

  const state = result?.identity === identity ? result : { status: 'loading' }
  const refresh = () => setRevision(value => value + 1)
  const items = state.status === 'success' ? buildIntelligenceItems(state.data, modules) : []
  const district = state.status === 'success' ? state.data.scope.district_name : null

  return (
    <aside className="ag-intelligence-panel ag-glass ag-feed" id="ag-intelligence" aria-label={title}>
      <div className="ag-feed-header">
        <h2>{title}</h2>
        <button className="ag-feed-refresh" type="button" onClick={refresh} disabled={state.status === 'loading'}>
          <RefreshCw size={15} aria-hidden="true" /> Refresh
        </button>
      </div>
      {state.status === 'loading' && <p role="status" className="ag-feed-message">Loading project records…</p>}
      {state.status === 'error' && <p role="alert" className="ag-feed-error">{state.message}</p>}
      {state.status === 'success' && <>
        {district && <p className="ag-feed-scope">Service district: {district}</p>}
        <p className="ag-feed-scope">Updated {new Date(state.data.as_of).toLocaleString()}</p>
        {items.length === 0 && <p className="ag-feed-message">No summary information is available.</p>}
        <div className="ag-intelligence-items">
          {items.map(item => <article className="ag-insight ag-feed-item" key={item.id}>
            <h3>{item.title}</h3>
            <strong>{typeof item.value === 'number' ? new Intl.NumberFormat().format(item.value) : item.value}</strong>
            <p>{item.description}</p>
            {item.moduleId && <button type="button" className="ag-feed-link"
              onClick={() => onSelectModule(item.moduleId)}>
              View details <ArrowUpRight size={14} aria-hidden="true" />
            </button>}
          </article>)}
        </div>
      </>}
      <p className="ag-feed-note"><Info size={16} aria-hidden="true" /> Project records and stored model results. No live infrastructure control.</p>
    </aside>
  )
}