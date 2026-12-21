import { ApiError } from '../utils/apiError.js'

export const STAFF_ROLES = Object.freeze(['municipality_officer', 'field_engineer'])
export const APPLICATION_STATES = Object.freeze(['pending', 'approved', 'rejected'])
const ALL_ROLES = Object.freeze(['admin', 'citizen', ...STAFF_ROLES])
const LOCATION_FIELDS = ['district_name', 'municipality', 'department', 'designation']
const APPLICATION_FIELDS = [
  'application_id', 'user_id', 'requested_role', ...LOCATION_FIELDS,
  'status', 'submitted_at', 'reviewed_at', 'review_remarks',
  'first_name', 'last_name', 'email', 'current_role', 'account_active',
]
const JURISDICTION_FIELDS = ['user_id', 'role_code', ...LOCATION_FIELDS, 'confirmed_at']
const DIRECTORY_FIELDS = [
  'user_id', 'first_name', 'last_name', 'email', 'role_code', 'active',
  ...LOCATION_FIELDS, 'confirmed_at', 'jurisdiction_confirmed',
]
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const exact = (value, keys) => object(value) && Object.keys(value).length === keys.length &&
  keys.every(key => Object.hasOwn(value, key))
const id = value => typeof value === 'string' && value === value.trim() &&
  /^[1-9]\d{0,18}$/.test(value) && BigInt(value) <= 9223372036854775807n
const count = value => Number.isSafeInteger(value) && value >= 0
const clean = (value, maximum = 120) => typeof value === 'string' && value.trim().length > 0 &&
  value.length <= maximum && ![...value].some(char => {
    const code = char.charCodeAt(0)
    return code <= 31 || (code >= 127 && code <= 159)
  })
const nullableName = value => value === null || typeof value === 'string'
const email = value => clean(value, 254) && value.includes('@') &&
  value === value.trim().toLowerCase() && !/\s/.test(value)
const time = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(value) &&
  Number.isFinite(Date.parse(value))

function ensure(ok) {
  if (!ok) throw new ApiError('Unexpected staff service response.', { code: 'INVALID_API_RESPONSE' })
}
function input(ok) {
  if (!ok) throw new ApiError('Invalid staff request.', { code: 'INVALID_STAFF_REQUEST' })
}
function locationValid(value) {
  return LOCATION_FIELDS.every(key => clean(value[key]) && value[key] === value[key].trim())
}
function normalizeLocation(value) {
  input(object(value) && LOCATION_FIELDS.every(key => clean(value[key])))
  return Object.fromEntries(LOCATION_FIELDS.map(key => [key, value[key].trim()]))
}
function locationMatches(row, expected) {
  return LOCATION_FIELDS.every(key => row[key] === expected[key])
}
function application(row, expectedUser) {
  ensure(exact(row, APPLICATION_FIELDS) && id(row.application_id) && id(row.user_id) &&
    (expectedUser === undefined || row.user_id === expectedUser) &&
    STAFF_ROLES.includes(row.requested_role) && locationValid(row) &&
    APPLICATION_STATES.includes(row.status) && time(row.submitted_at) &&
    nullableName(row.first_name) && nullableName(row.last_name) && email(row.email) &&
    ALL_ROLES.includes(row.current_role) && typeof row.account_active === 'boolean')
  ensure(row.status === 'pending'
    ? row.reviewed_at === null && row.review_remarks === null
    : time(row.reviewed_at) && clean(row.review_remarks, 1000))
  return row
}
function jurisdiction(row, expectedUser) {
  ensure(exact(row, JURISDICTION_FIELDS) && id(row.user_id) &&
    (expectedUser === undefined || row.user_id === expectedUser) &&
    STAFF_ROLES.includes(row.role_code) && locationValid(row) && time(row.confirmed_at))
  return row
}
function directoryRow(row) {
  ensure(exact(row, DIRECTORY_FIELDS) && id(row.user_id) &&
    nullableName(row.first_name) && nullableName(row.last_name) && email(row.email) &&
    STAFF_ROLES.includes(row.role_code) && typeof row.active === 'boolean' &&
    typeof row.jurisdiction_confirmed === 'boolean')
  const assigned = row.district_name !== null
  ensure(assigned ? locationValid(row) && time(row.confirmed_at) :
    LOCATION_FIELDS.every(key => row[key] === null) && row.confirmed_at === null)
  ensure(row.jurisdiction_confirmed === (row.active && assigned))
  return row
}

function filtersFor(kind, filters = {}) {
  const extras = kind === 'applications' ? ['status'] : ['assignment']
  input(object(filters) && Object.keys(filters).every(key =>
    ['limit', 'offset', 'district_name', 'role', ...extras].includes(key)))
  const { limit = 25, offset = 0, district_name = '', role = '', status = '', assignment = '' } = filters
  input(count(limit) && limit >= 1 && limit <= 100 && count(offset) && offset <= 100000 &&
    (district_name === '' || clean(district_name)) && (role === '' || STAFF_ROLES.includes(role)) &&
    (status === '' || APPLICATION_STATES.includes(status)) &&
    (assignment === '' || ['assigned', 'unassigned'].includes(assignment)))
  return {
    limit: String(limit), offset: String(offset),
    ...(district_name ? { district_name: district_name.trim() } : {}),
    ...(role ? { role } : {}), ...(status ? { status } : {}),
    ...(assignment ? { assignment } : {}),
  }
}
function validatePage(data, kind, query) {
  const limit = Number(query.limit)
  const offset = Number(query.offset)
  ensure(exact(data, ['rows', 'total', 'limit', 'offset']) && count(data.total) &&
    data.limit === limit && data.offset === offset && Array.isArray(data.rows) &&
    data.rows.length === Math.min(limit, Math.max(0, data.total - offset)))
  const rows = kind === 'applications' ? data.rows.map(row => application(row)) : data.rows.map(directoryRow)
  const keys = rows.map(row => kind === 'applications' ? row.application_id : row.user_id)
  ensure(new Set(keys).size === keys.length && rows.every(row =>
    (!query.district_name || row.district_name === query.district_name) &&
    (!query.role || (kind === 'applications' ? row.requested_role : row.role_code) === query.role) &&
    (!query.status || row.status === query.status) &&
    (!query.assignment || (row.district_name !== null) === (query.assignment === 'assigned'))))
  return data
}

function removalPreview(data, userId) {
  ensure(exact(data, ['user_id', 'role_code', 'active', 'open_complaints',
    'open_work_orders', 'replacement_district', 'replacement_candidates']) &&
    data.user_id === userId && STAFF_ROLES.includes(data.role_code) &&
    typeof data.active === 'boolean')
  function duties(rows, key, statuses) {
    ensure(Array.isArray(rows) && rows.length <= 500 &&
      rows.every(row => exact(row, [key, 'district_name', 'status']) && id(row[key]) &&
        (row.district_name === null || clean(row.district_name)) && statuses.includes(row.status)) &&
      new Set(rows.map(row => row[key])).size === rows.length)
  }
  duties(data.open_complaints, 'complaint_id', ['submitted', 'under_review', 'assigned', 'in_progress'])
  duties(data.open_work_orders, 'work_order_id', ['pending', 'assigned', 'in_progress'])
  const districts = [...new Set([...data.open_complaints, ...data.open_work_orders].map(row => row.district_name))]
  const matchingRole = data.role_code === 'municipality_officer'
    ? data.open_work_orders.length === 0 : data.open_complaints.length === 0
  const district = matchingRole && districts.length === 1 ? districts[0] : null
  ensure(data.replacement_district === district &&
    Array.isArray(data.replacement_candidates) && data.replacement_candidates.length <= 500 &&
    (district !== null || data.replacement_candidates.length === 0) &&
    data.replacement_candidates.every(row =>
      exact(row, ['user_id', 'first_name', 'last_name', 'district_name']) &&
      id(row.user_id) && row.user_id !== userId && nullableName(row.first_name) &&
      nullableName(row.last_name) && row.district_name === district) &&
    new Set(data.replacement_candidates.map(row => row.user_id)).size === data.replacement_candidates.length)
  return data
}

export function createStaffApi(request) {
  if (typeof request !== 'function') throw new Error('Authenticated request function required.')

  async function call(path, { method = 'GET', query, body, signal, status = 200 } = {}) {
    const response = await request(path, {
      method, ...(query === undefined ? {} : { query }),
      ...(body === undefined ? {} : { body }), signal,
    })
    if (signal?.aborted) throw new ApiError('Staff request cancelled.', { code: 'REQUEST_CANCELLED' })
    ensure(response && response.status === status && object(response.data))
    return response.data
  }

  return Object.freeze({
    async districts({ signal } = {}) {
      const data = await call('/staff/districts', { signal })
      ensure(exact(data, ['districts']) && Array.isArray(data.districts) &&
        data.districts.length <= 1000 && data.districts.every(value => clean(value) && value === value.trim()) &&
        new Set(data.districts).size === data.districts.length)
      return data.districts
    },
    async me(userId, { signal } = {}) {
      input(id(userId))
      const data = await call('/staff/me', { signal })
      ensure(exact(data, ['application', 'jurisdiction']))
      if (data.application !== null) application(data.application, userId)
      if (data.jurisdiction !== null) jurisdiction(data.jurisdiction, userId)
      return data
    },
    async apply(userId, fields, { signal } = {}) {
      input(id(userId) && exact(fields, ['requested_role', ...LOCATION_FIELDS]) &&
        STAFF_ROLES.includes(fields.requested_role))
      const body = { requested_role: fields.requested_role, ...normalizeLocation(fields) }
      const result = await call('/staff/applications', { method: 'POST', body, signal, status: 201 })
      ensure(exact(result, ['application']))
      const row = application(result.application, userId)
      ensure(row.status === 'pending' && row.current_role === 'citizen' && row.account_active &&
        row.requested_role === body.requested_role && locationMatches(row, body))
      return row
    },
    async applications(filters = {}, { signal } = {}) {
      const query = filtersFor('applications', filters)
      const data = await call('/staff/applications', { query, signal })
      return validatePage(data, 'applications', query)
    },
    async directory(filters = {}, { signal } = {}) {
      const query = filtersFor('directory', filters)
      const data = await call('/staff/directory', { query, signal })
      return validatePage(data, 'directory', query)
    },
    async review(applicationId, decision, remarks, { signal } = {}) {
      input(id(applicationId) && ['approve', 'reject'].includes(decision) && clean(remarks, 1000))
      const data = await call('/staff/applications/' + applicationId + '/review', {
        method: 'POST', body: { decision, remarks: remarks.trim() }, signal,
      })
      ensure(exact(data, ['application', 'jurisdiction']))
      const row = application(data.application)
      ensure(row.application_id === applicationId &&
        row.status === (decision === 'approve' ? 'approved' : 'rejected') &&
        row.review_remarks === remarks.trim())
      if (decision === 'approve') {
        const confirmed = jurisdiction(data.jurisdiction, row.user_id)
        ensure(row.account_active && row.current_role === row.requested_role &&
          confirmed.role_code === row.requested_role && locationMatches(confirmed, row))
      } else ensure(data.jurisdiction === null)
      return data
    },
    async assignJurisdiction(userId, fields, { signal } = {}) {
      input(id(userId) && exact(fields, LOCATION_FIELDS))
      const body = normalizeLocation(fields)
      const data = await call('/staff/directory/' + userId + '/jurisdiction', {
        method: 'PUT', body, signal,
      })
      ensure(exact(data, ['jurisdiction']))
      const confirmed = jurisdiction(data.jurisdiction, userId)
      ensure(locationMatches(confirmed, body))
      return confirmed
    },
    async removalPreview(userId, { signal } = {}) {
      input(id(userId))
      const data = await call('/staff/directory/' + userId + '/removal', { signal })
      return removalPreview(data, userId)
    },
    async removeAccess(userId, reason, replacementId = null, { signal } = {}) {
      input(id(userId) && clean(reason, 1000) &&
        (replacementId === null || (id(replacementId) && replacementId !== userId)))
      const data = await call('/staff/directory/' + userId + '/removal', {
        method: 'POST', body: { reason: reason.trim(), replacement_id: replacementId }, signal,
      })
      ensure(exact(data, ['user_id', 'role_code', 'active', 'replacement_id',
        'complaints_transferred', 'work_orders_transferred']) &&
        data.user_id === userId && data.role_code === 'citizen' &&
        typeof data.active === 'boolean' && data.replacement_id === replacementId &&
        count(data.complaints_transferred) && data.complaints_transferred <= 500 &&
        count(data.work_orders_transferred) && data.work_orders_transferred <= 500 &&
        (replacementId === null ? data.complaints_transferred + data.work_orders_transferred === 0 :
          data.complaints_transferred + data.work_orders_transferred > 0))
      return data
    },
  })
}