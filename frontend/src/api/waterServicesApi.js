import { ApiError } from '../utils/apiError.js'

export const NOTICE_CATEGORIES = Object.freeze(['maintenance', 'service_update', 'conservation', 'general'])
const id = value => typeof value === 'string' && /^[1-9]\d{0,18}$/.test(value) &&
  BigInt(value) <= 9223372036854775807n
const obj = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const exact = (value, keys) => obj(value) && Object.keys(value).length === keys.length &&
  keys.every(key => Object.hasOwn(value, key))
const clean = (value, max, multiline = false) => typeof value === 'string' &&
  value.trim().length > 0 && value.length <= max &&
  !Array.from(value).some(c => {
    const n = c.charCodeAt(0)
    return (n < 32 && !(multiline && [9, 10, 13].includes(n))) || (n >= 127 && n <= 159)
  })
const count = value => value === null || (Number.isSafeInteger(value) && value >= 0)
const finite = value => value === null || (typeof value === 'number' && Number.isFinite(value))
const time = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(value) && Number.isFinite(Date.parse(value))
function month(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const date = new Date(value + 'T00:00:00Z')
  return Number.isFinite(date.valueOf()) && date.toISOString().slice(0, 10) === value
}
function ensure(ok) {
  if (!ok) throw new ApiError('Unexpected water service response.', { code: 'INVALID_API_RESPONSE' })
}
function input(ok) {
  if (!ok) throw new ApiError('Invalid water service request.', { code: 'INVALID_WATER_SERVICE_REQUEST' })
}
function validateNotice(item, district) {
  ensure(exact(item, ['notice_id', 'district_name', 'category', 'title', 'message',
    'published_at', 'expires_at', 'status']) &&
    id(item.notice_id) && clean(item.district_name, 120) &&
    (district === undefined || item.district_name === district) &&
    NOTICE_CATEGORIES.includes(item.category) && clean(item.title, 120) && clean(item.message, 1000, true) &&
    time(item.published_at) && time(item.expires_at) && Date.parse(item.expires_at) > Date.parse(item.published_at) &&
    ['active', 'withdrawn', 'expired'].includes(item.status))
  return item
}
function validateSources(rows, type) {
  const groundwater = type === 'groundwater'
  const fields = groundwater
    ? ['source', 'month', 'mean_groundwater_depth_m', 'well_count', 'observation_count']
    : ['source', 'month', 'precipitation_total_mm', 'coverage_pct']
  ensure(Array.isArray(rows) && rows.length <= 20 &&
    rows.every(row => exact(row, fields) && clean(row.source, 500) && month(row.month) &&
      (groundwater ? finite(row.mean_groundwater_depth_m) && count(row.well_count) && count(row.observation_count)
        : finite(row.precipitation_total_mm) && (row.precipitation_total_mm === null || row.precipitation_total_mm >= 0) &&
          finite(row.coverage_pct) && (row.coverage_pct === null || (row.coverage_pct >= 0 && row.coverage_pct <= 100)))) &&
    new Set(rows.map(row => row.source)).size === rows.length)
}
export function createWaterServicesApi(request) {
  if (typeof request !== 'function') throw new Error('Authenticated request function required.')
  async function call(path, options, status = 200) {
    const response = await request(path, options)
    if (options.signal?.aborted) throw new ApiError('Water service request cancelled.', { code: 'REQUEST_CANCELLED' })
    ensure(response?.status === status && obj(response.data))
    return response.data
  }
  return Object.freeze({
    async districts({ signal } = {}) {
      const data = await call('/water-services/districts', { method: 'GET', signal })
      ensure(exact(data, ['districts']) && Array.isArray(data.districts) &&
        data.districts.every(value => clean(value, 120)) && new Set(data.districts).size === data.districts.length)
      return data.districts
    },
    async information(district, { signal } = {}) {
      input(clean(district, 120) && district === district.trim())
      const data = await call('/water-services/information', {
        method: 'GET', query: { district_name: district }, signal,
      })
      ensure(exact(data, ['district_name', 'data_mode', 'live_supply_available', 'groundwater', 'rainfall']) &&
        data.district_name === district && data.data_mode === 'HISTORICAL_REGIONAL_DATA' &&
        data.live_supply_available === false)
      validateSources(data.groundwater, 'groundwater')
      validateSources(data.rainfall, 'rainfall')
      return data
    },
    async notices(district, filters = {}, { signal } = {}) {
      input(clean(district, 120) && district === district.trim() && obj(filters) &&
        Object.keys(filters).every(key => ['limit', 'before_id'].includes(key)))
      const { limit = 20, before_id = null } = filters
      input(Number.isInteger(limit) && limit >= 1 && limit <= 50 && (before_id === null || id(before_id)))
      const data = await call('/water-services/notices', { method: 'GET', query: {
        district_name: district, limit: String(limit), ...(before_id ? { before_id } : {}),
      }, signal })
      ensure(exact(data, ['district_name', 'items', 'next_before_id']) && data.district_name === district &&
        Array.isArray(data.items) && data.items.length <= limit &&
        (data.next_before_id === null || id(data.next_before_id)))
      let prev = before_id
      for (const item of data.items) {
        validateNotice(item, district)
        ensure(prev === null || BigInt(item.notice_id) < BigInt(prev))
        prev = item.notice_id
      }
      ensure(data.next_before_id === null || (data.items.length === limit && data.items.at(-1).notice_id === data.next_before_id))
      return data
    },
    async publish(fields, { signal } = {}) {
      input(exact(fields, ['district_name', 'category', 'title', 'message', 'duration_hours']) &&
        clean(fields.district_name, 120) && NOTICE_CATEGORIES.includes(fields.category) &&
        clean(fields.title, 120) && clean(fields.message, 1000, true) &&
        Number.isInteger(fields.duration_hours) && fields.duration_hours >= 1 && fields.duration_hours <= 720)
      const body = { ...fields, district_name: fields.district_name.trim(), title: fields.title.trim(), message: fields.message.trim() }
      const item = validateNotice(await call('/water-services/notices', { method: 'POST', body, signal }, 201), body.district_name)
      ensure(item.category === body.category && item.title === body.title && item.message === body.message && item.status === 'active' &&
        Date.parse(item.expires_at) - Date.parse(item.published_at) === body.duration_hours * 3600000)
      return item
    },
    async withdraw(noticeId, reason, { signal } = {}) {
      input(id(noticeId) && clean(reason, 500, true))
      const item = validateNotice(await call('/water-services/notices/' + noticeId + '/withdraw', {
        method: 'PATCH', body: { reason: reason.trim() }, signal,
      }))
      ensure(item.notice_id === noticeId && item.status === 'withdrawn')
      return item
    },
  })
}