import { ApiError } from '../utils/apiError.js'

export const COMPLAINT_STATES = ['submitted', 'under_review', 'assigned', 'in_progress', 'closed']
export const WORK_STATES = ['pending', 'assigned', 'in_progress', 'completed', 'cancelled']
const SCOPES = {
  admin: 'all_project_records',
  municipality_officer: 'service_district',
  field_engineer: 'assignment_history',
  citizen: 'own_complaints',
}
const CATEGORIES = ['no_water', 'low_pressure', 'water_quality', 'irregular_supply', 'visible_leakage', 'other']
const PRIORITIES = ['low', 'medium', 'high', 'critical']
const TYPES = ['inspection', 'preventive', 'corrective']
const exact = (v, keys) => v && typeof v === 'object' && !Array.isArray(v) &&
  Object.keys(v).length === keys.length && keys.every(k => Object.hasOwn(v, k))
const count = v => Number.isSafeInteger(v) && v >= 0
const clean = (v, max) => typeof v === 'string' && v.trim().length > 0 && v.length <= max &&
  !Array.from(v).some(c => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127)
const id = v => typeof v === 'string' && /^[1-9]\d{0,18}$/.test(v) && BigInt(v) <= 9223372036854775807n
const day = v => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) &&
  Number.isFinite(Date.parse(v + 'T00:00:00Z')) && new Date(v + 'T00:00:00Z').toISOString().slice(0,10) === v
const timestamp = v => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/.test(v) &&
  day(v.slice(0,10)) && Number.isFinite(Date.parse(v)) && Number(v.slice(11,13)) < 24
function ensure(ok) {
  if (!ok) throw new ApiError('Unexpected dashboard response.', { code: 'INVALID_API_RESPONSE' })
}
const countObject = (v, keys) => exact(v, keys) && keys.every(k => count(v[k]))
function validateSummary(v, states, available) {
  ensure(available ? countObject(v, ['total', ...states]) &&
    states.reduce((a,k) => a + v[k], 0) === v.total : v === null)
}
function validateRecent(items, summary, complaints, asOf) {
  const key = complaints ? 'complaint_id' : 'work_order_id'
  const fields = complaints
    ? [key, 'category', 'priority', 'status', 'updated_at']
    : [key, 'work_type', 'status', 'updated_at']
  const states = complaints ? COMPLAINT_STATES : WORK_STATES
  ensure(Array.isArray(items) && items.length === Math.min(summary?.total ?? 0, 5))
  const seen = new Set()
  const observed = {}
  for (const item of items) {
    ensure(exact(item, fields) && id(item[key]) && states.includes(item.status) &&
      timestamp(item.updated_at) && Date.parse(item.updated_at) <= Date.parse(asOf) &&
      (complaints ? CATEGORIES.includes(item.category) && PRIORITIES.includes(item.priority) : TYPES.includes(item.work_type)) &&
      !seen.has(item[key]))
    seen.add(item[key])
    observed[item.status] = (observed[item.status] ?? 0) + 1
    ensure(observed[item.status] <= summary[item.status])
  }
  for (let i = 1; i < items.length; i++) {
    // PostgreSQL can store microseconds beyond JSON timestamp precision.
    // Require non-increasing times; do not infer equal database times from equal milliseconds.
    ensure(Date.parse(items[i-1].updated_at) >= Date.parse(items[i].updated_at))
  }
}
export function validateOverview(data, role) {
  ensure(Object.hasOwn(SCOPES, role) && exact(data, [
    'role_code', 'as_of', 'scope', 'complaints', 'work_orders', 'my_routed_open', 'current_assignments',
    'accounts', 'active_notices', 'staff_application_status', 'network', 'pipeline_assessments',
    'recent_complaints', 'recent_work_orders',
  ]) && data.role_code === role && timestamp(data.as_of) &&
    exact(data.scope, ['kind', 'district_name']) && data.scope.kind === SCOPES[role])
  const admin = role === 'admin', officer = role === 'municipality_officer'
  const engineer = role === 'field_engineer', citizen = role === 'citizen'
  const district = data.scope.district_name
  ensure((officer || engineer) ? district === null || clean(district,120) : district === null)
  const available = !officer || district !== null
  validateSummary(data.complaints, COMPLAINT_STATES, available)
  validateSummary(data.work_orders, WORK_STATES, available && !citizen)
  ensure(officer && available
    ? count(data.my_routed_open) && data.my_routed_open <= data.complaints.total - data.complaints.closed
    : data.my_routed_open === null)
  ensure(admin || officer && available ? count(data.active_notices) : data.active_notices === null)
  ensure(admin ? countObject(data.accounts, ['active_citizens','active_staff','unassigned_staff','pending_applications']) &&
    data.accounts.unassigned_staff <= data.accounts.active_staff : data.accounts === null)
  ensure(engineer ? countObject(data.current_assignments, ['pending','assigned','in_progress','inspections_recorded']) &&
    ['pending','assigned','in_progress'].every(k => data.current_assignments[k] <= data.work_orders[k])
    : data.current_assignments === null)
  ensure(citizen ? [null,'pending','approved','rejected'].includes(data.staff_application_status) : data.staff_application_status === null)
  ensure(citizen ? data.network === null : countObject(data.network, ['networks','zones','nodes','pipes','tanks','pumps']))
  if (admin || engineer) {
    const keys = ['routine_monitoring','engineering_review_required','structural_dependency','service_critical']
    ensure(Array.isArray(data.pipeline_assessments) &&
      data.pipeline_assessments.length <= Math.min(data.network.networks,100))
    const seen = new Set()
    let total = 0
    for (const row of data.pipeline_assessments) {
      ensure(exact(row, ['network_id','assessment_date','assessed_pipes', ...keys]) &&
        clean(row.network_id,120) && day(row.assessment_date) && count(row.assessed_pipes) &&
        keys.every(k => count(row[k])) && keys.reduce((n,k) => n+row[k],0) === row.assessed_pipes &&
        !seen.has(row.network_id))
      seen.add(row.network_id)
      total += row.assessed_pipes
    }
    ensure(Number.isSafeInteger(total) && total <= data.network.pipes)
  } else ensure(data.pipeline_assessments === null)
  validateRecent(data.recent_complaints, data.complaints, true, data.as_of)
  validateRecent(data.recent_work_orders, data.work_orders, false, data.as_of)
  return data
}
export function createDashboardApi(request) {
  if (typeof request !== 'function') throw new Error('Authenticated request function required.')
  return Object.freeze({
    async getOverview(role, { signal } = {}) {
      if (!Object.hasOwn(SCOPES, role)) throw new ApiError('Invalid dashboard role.', { code: 'INVALID_DASHBOARD_REQUEST' })
      const response = await request('/dashboard/overview', { method: 'GET', signal })
      if (signal?.aborted) throw new ApiError('Dashboard request cancelled.', { code: 'REQUEST_CANCELLED' })
      ensure(response?.status === 200)
      return validateOverview(response.data, role)
    },
  })
}