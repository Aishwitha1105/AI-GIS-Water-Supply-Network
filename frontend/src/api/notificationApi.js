import { ApiError } from '../utils/apiError.js'

export const NOTIFICATION_KINDS = Object.freeze([
  'staff_application_received', 'staff_application_approved', 'staff_application_rejected',
  'staff_account_created', 'staff_access_changed', 'district_confirmed',
  'complaint_received', 'complaint_routed', 'complaint_under_review', 'complaint_assigned',
  'complaint_in_progress', 'complaint_closed', 'work_assigned', 'work_reassigned', 'inspection_completed',
])
const id = value => typeof value === 'string' && /^[1-9]\d{0,18}$/.test(value) &&
  BigInt(value) <= 9223372036854775807n
const count = value => Number.isSafeInteger(value) && value >= 0
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const exact = (value, keys) => object(value) && Object.keys(value).length === keys.length &&
  keys.every(key => Object.hasOwn(value, key))
const time = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(value) &&
  Number.isFinite(Date.parse(value))
function ensure(ok) {
  if (!ok) throw new ApiError('Unexpected notification response.', { code: 'INVALID_API_RESPONSE' })
}
function input(ok) {
  if (!ok) throw new ApiError('Invalid notification request.', { code: 'INVALID_NOTIFICATION_REQUEST' })
}

export function createNotificationApi(request) {
  if (typeof request !== 'function') throw new Error('Authenticated request function required.')
  async function call(path, options) {
    const response = await request(path, options)
    if (options.signal?.aborted) throw new ApiError('Notification request cancelled.', { code: 'REQUEST_CANCELLED' })
    ensure(response?.status === 200 && object(response.data))
    return response.data
  }
  return Object.freeze({
    async list(filters = {}, { signal } = {}) {
      input(object(filters) && Object.keys(filters).every(key => ['limit', 'before_id'].includes(key)))
      const { limit = 20, before_id = null } = filters
      input(Number.isInteger(limit) && limit >= 1 && limit <= 50 && (before_id === null || id(before_id)))
      const query = { limit: String(limit), ...(before_id ? { before_id } : {}) }
      const data = await call('/notifications', { method: 'GET', query, signal })
      ensure(exact(data, ['items', 'unread_count', 'next_before_id']) &&
        Array.isArray(data.items) && data.items.length <= limit && count(data.unread_count) &&
        (data.next_before_id === null || id(data.next_before_id)))
      let previous = before_id
      for (const row of data.items) {
        ensure(exact(row, ['notification_id', 'kind', 'reference_id', 'created_at', 'read_at']) &&
          id(row.notification_id) && id(row.reference_id) && NOTIFICATION_KINDS.includes(row.kind) &&
          time(row.created_at) && (row.read_at === null || (time(row.read_at) &&
            Date.parse(row.read_at) >= Date.parse(row.created_at))) &&
          (previous === null || BigInt(row.notification_id) < BigInt(previous)))
        previous = row.notification_id
      }
      ensure(data.unread_count >= data.items.filter(row => row.read_at === null).length &&
        (data.next_before_id === null || (data.items.length === limit &&
          data.next_before_id === data.items.at(-1).notification_id)))
      return data
    },
    async markRead(notificationId, { signal } = {}) {
      input(id(notificationId))
      const data = await call('/notifications/' + notificationId + '/read', { method: 'PATCH', body: {}, signal })
      ensure(exact(data, ['notification_id', 'read_at']) && data.notification_id === notificationId && time(data.read_at))
      return data
    },
    async markAllRead({ signal } = {}) {
      const data = await call('/notifications/read-all', { method: 'PATCH', body: {}, signal })
      ensure(exact(data, ['updated_count']) && count(data.updated_count))
      return data
    },
  })
}