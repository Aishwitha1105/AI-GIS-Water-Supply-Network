import { ApiError } from '../utils/apiError.js'

export const COMPLAINT_STATES = Object.freeze(['submitted', 'under_review', 'assigned', 'in_progress', 'closed'])
export const WORK_STATES = Object.freeze(['pending', 'assigned', 'in_progress', 'completed', 'cancelled'])
export const PRIORITIES = Object.freeze(['low', 'medium', 'high', 'critical'])
export const CATEGORIES = Object.freeze(['no_water', 'low_pressure', 'water_quality', 'irregular_supply', 'visible_leakage', 'other'])
export const WORK_TYPES = Object.freeze(['inspection', 'preventive', 'corrective'])
export const CONDITIONS = Object.freeze(['good', 'fair', 'poor', 'critical', 'unknown'])

const object = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const text = value => typeof value === 'string' && value.trim().length > 0
const stringOrNull = value => value === null || typeof value === 'string'
const count = value => Number.isSafeInteger(value) && value >= 0
const idValid = value => typeof value === 'string' && /^[1-9]\d{0,18}$/.test(value) && BigInt(value) <= 9223372036854775807n
const time = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(value) && Number.isFinite(Date.parse(value))
const nullableTime = value => value === null || time(value)

function ensure(ok) {
  if (!ok) throw new ApiError('Unexpected operations response.', { code: 'INVALID_API_RESPONSE' })
}
function invalid() {
  throw new ApiError('Invalid operations selection.', { code: 'INVALID_OPERATIONS_REQUEST' })
}
function metadata(data) {
  ensure(object(data) && object(data.metadata) && data.metadata.is_demonstration === true &&
    data.metadata.physical_control_enabled === false && data.metadata.real_world_validation === false &&
    data.metadata.production_approved === false)
}
function array(value, max, predicate, uniqueKey) {
  ensure(Array.isArray(value) && value.length <= max)
  const seen = new Set()
  for (const item of value) {
    ensure(object(item) && predicate(item))
    if (uniqueKey) {
      const key = uniqueKey(item)
      ensure(!seen.has(key))
      seen.add(key)
    }
  }
}
const pair = (a, b) => JSON.stringify([a, b])
const locationText = value => text(value) && value.length <= 120 && value === value.trim()
const locationValid = row => (row.district_name === null && row.municipality === null) ||
  (locationText(row.district_name) && locationText(row.municipality))
const officerRoutingValid = row => (row.assigned_officer_id === null && row.officer_assigned_at === null) ||
  (idValid(row.assigned_officer_id) && time(row.officer_assigned_at) && locationText(row.district_name))

function catalogue(data) {
  metadata(data)
  array(data.networks, 100, row => text(row.network_id), row => row.network_id)
  const networks = new Set(data.networks.map(row => row.network_id))
  array(data.zones, 1000, row => networks.has(row.network_id) && text(row.zone_id), row => pair(row.network_id, row.zone_id))
  const zones = new Set(data.zones.map(row => pair(row.network_id, row.zone_id)))
  array(data.nodes, 10000, row => zones.has(pair(row.network_id, row.zone_id)) && text(row.node_id), row => pair(row.network_id, row.node_id))
  array(data.pipes, 10000, row => networks.has(row.network_id) && text(row.pipe_id), row => pair(row.network_id, row.pipe_id))
  array(data.districts, 1000, row => locationText(row.district_name), row => row.district_name)
  const districts = new Set(data.districts.map(row => row.district_name))
  ensure(data.service_district === null || districts.has(data.service_district))
  const staffValid = (row, role) => idValid(row.user_id) &&
    stringOrNull(row.first_name) && stringOrNull(row.last_name) &&
    row.role_code === role && districts.has(row.district_name)
  array(data.engineers, 2000, row => staffValid(row, 'field_engineer'), row => row.user_id)
  array(data.officers, 2000, row => staffValid(row, 'municipality_officer'), row => row.user_id)
  ensure(data.engineers.length + data.officers.length <= 2000)
  const staffIds = [...data.engineers, ...data.officers].map(row => row.user_id)
  ensure(new Set(staffIds).size === staffIds.length)
  if (data.service_district !== null) {
    ensure(data.officers.length === 0 && data.engineers.every(row => row.district_name === data.service_district))
  }
  return data
}

function complaint(row) {
  return object(row) && idValid(row.complaint_id) && text(row.network_id) &&
    text(row.zone_id) && stringOrNull(row.node_id) && locationValid(row) && officerRoutingValid(row) && CATEGORIES.includes(row.category) &&
    text(row.description) && PRIORITIES.includes(row.priority) && COMPLAINT_STATES.includes(row.status) &&
    time(row.created_at) && time(row.updated_at) && nullableTime(row.closed_at) &&
    (row.status === 'closed') === (row.closed_at !== null) && row.is_demonstration === true
}
function work(row) {
  return object(row) && idValid(row.work_order_id) && text(row.network_id) &&
    text(row.pipe_id) && text(row.title) && text(row.description) && locationValid(row) &&
    WORK_TYPES.includes(row.work_type) && PRIORITIES.includes(row.priority) &&
    WORK_STATES.includes(row.status) && nullableTime(row.scheduled_at) &&
    nullableTime(row.completed_at) && time(row.created_at) && time(row.updated_at) &&
    (row.status === 'completed') === (row.completed_at !== null) && row.is_demonstration === true
}
function history(rows, states, latest) {
  array(rows, 1000, row => (row.previous_status === null || states.includes(row.previous_status)) &&
    states.includes(row.new_status) && row.previous_status !== row.new_status &&
    time(row.changed_at) && (!Object.hasOwn(row, 'remarks') || stringOrNull(row.remarks)))
  ensure(rows.length > 0 && rows[0].previous_status === null && rows.at(-1).new_status === latest)
  for (let i = 1; i < rows.length; i++) ensure(rows[i].previous_status === rows[i - 1].new_status)
}
function geo(value, min, max) {
  return value === null || (typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max)
}
function complaintDetail(data, id = null, expectedState = null) {
  metadata(data)
  ensure(complaint(data.complaint))
  const row = data.complaint
  ensure((!id || row.complaint_id === id) && (!expectedState || row.status === expectedState) &&
    geo(row.latitude, -90, 90) && geo(row.longitude, -180, 180) &&
    (row.latitude === null) === (row.longitude === null))
  history(data.history, COMPLAINT_STATES, row.status)
  array(data.linked_work_orders, 100, item => idValid(item.work_order_id) && text(item.title) &&
    text(item.pipe_id) && WORK_STATES.includes(item.status), item => item.work_order_id)
  return data
}
function workDetail(data, id = null, expectedState = null) {
  metadata(data)
  ensure(work(data.work_order))
  const row = data.work_order
  ensure((!id || row.work_order_id === id) && (!expectedState || row.status === expectedState))
  history(data.history, WORK_STATES, row.status)
  array(data.assignments, 100, item => idValid(item.engineer_id) && stringOrNull(item.first_name) &&
    stringOrNull(item.last_name) && time(item.assigned_at) && nullableTime(item.ended_at))
  array(data.inspections, 1000, item => idValid(item.inspection_id) &&
    text(item.findings) && CONDITIONS.includes(item.condition_assessment) &&
    typeof item.follow_up_required === 'boolean' && time(item.inspected_at), item => item.inspection_id)
  array(data.linked_complaints, 100, item => idValid(item.complaint_id), item => item.complaint_id)
  return data
}

const KINDS = Object.freeze({
  complaints: { states: COMPLAINT_STATES, path: '/operations/complaints', check: complaint, key: 'complaint_id', detail: complaintDetail },
  workOrders: { states: WORK_STATES, path: '/operations/work-orders', check: work, key: 'work_order_id', detail: workDetail },
})
const ACTIONS = Object.freeze({
  submitComplaint: { kind: 'complaints', suffix: '', code: 201, state: 'submitted', existing: false },
  routeComplaint: { kind: 'complaints', suffix: '/route', code: 200, state: null, existing: true },
  reviewComplaint: { kind: 'complaints', suffix: '/review', code: 200, state: 'under_review', existing: true },
  assignComplaint: { kind: 'complaints', suffix: '/assign', code: 201, state: 'assigned', existing: true },
  closeComplaint: { kind: 'complaints', suffix: '/close', code: 200, state: 'closed', existing: true },
  createWorkOrder: { kind: 'workOrders', suffix: '', code: 201, state: 'assigned', existing: false },
  startWorkOrder: { kind: 'workOrders', suffix: '/start', code: 200, state: 'in_progress', existing: true },
  completeWorkOrder: { kind: 'workOrders', suffix: '/complete', code: 200, state: 'completed', existing: true },
})
function config(kind) {
  if (!Object.hasOwn(KINDS, kind)) invalid()
  return KINDS[kind]
}

export function createOperationsApi(request) {
  if (typeof request !== 'function') throw new Error('Authenticated request function required')
  async function call(endpoint, { method = 'GET', query, body, signal, status = 200 } = {}) {
    const response = await request(endpoint, {
      method, ...(query === undefined ? {} : { query }), ...(body === undefined ? {} : { body }), signal,
    })
    if (signal?.aborted) throw new ApiError('Operations request cancelled.', { code: 'REQUEST_CANCELLED' })
    ensure(response && response.status === status)
    return response.data
  }
  return Object.freeze({
    async catalogue({ signal } = {}) {
      return catalogue(await call('/operations/catalogue', { signal }))
    },
    async list(kind, { limit = 25, offset = 0, status = '' } = {}, { signal } = {}) {
      const cfg = config(kind)
      if (!count(limit) || limit < 1 || limit > 100 || !count(offset) || offset > 100000 ||
        (status !== '' && !cfg.states.includes(status))) invalid()
      const query = { limit: String(limit), offset: String(offset), ...(status ? { status } : {}) }
      const data = await call(cfg.path, { query, signal })
      metadata(data)
      ensure(data.limit === limit && data.offset === offset && count(data.total))
      array(data.rows, limit, cfg.check, row => row[cfg.key])
      ensure(data.rows.length === Math.min(limit, Math.max(0, data.total - offset)))
      if (status) ensure(data.rows.every(row => row.status === status))
      return data
    },
    async detail(kind, id, { signal } = {}) {
      const cfg = config(kind)
      if (!idValid(id)) invalid()
      return cfg.detail(await call(cfg.path + '/' + id, { signal }), id)
    },
    async mutate(action, id, body, { signal } = {}) {
      if (!Object.hasOwn(ACTIONS, action) || !object(body)) invalid()
      const actionConfig = ACTIONS[action]
      if (actionConfig.existing ? !idValid(id) : id !== null) invalid()
      if (action === 'routeComplaint' && (!idValid(body.officer_id) || Object.keys(body).length !== 1)) invalid()
      if (action === 'submitComplaint' || action === 'createWorkOrder') {
        if (!locationText(body.district_name) || !locationText(body.municipality)) invalid()
      }
      const cfg = config(actionConfig.kind)
      const path = cfg.path + (actionConfig.existing ? '/' + id : '') + actionConfig.suffix
      const result = cfg.detail(await call(path, {
        method: 'POST', body, signal, status: actionConfig.code,
      }), id, actionConfig.state)
      if (!actionConfig.existing) {
        const row = actionConfig.kind === 'complaints' ? result.complaint : result.work_order
        ensure(row.network_id === body.network_id &&
          row.district_name === body.district_name && row.municipality === body.municipality)
        if (actionConfig.kind === 'complaints') ensure(row.zone_id === body.zone_id)
        else ensure(row.pipe_id === body.pipe_id)
      }
      if (action === 'routeComplaint') {
        ensure(result.complaint.assigned_officer_id === body.officer_id &&
          result.complaint.status !== 'closed' && time(result.complaint.officer_assigned_at))
      }
      return result
    },
  })
}