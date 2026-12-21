import { ApiError } from '../utils/apiError.js'

const ROLES = ['admin', 'municipality_officer', 'field_engineer', 'citizen']
const FIELDS = ['user_id', 'first_name', 'last_name', 'email', 'role_code', 'active', 'created_at']
const exact = (value, keys) => value !== null && typeof value === 'object' && !Array.isArray(value) &&
  Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key))
const clean = value => typeof value === 'string' &&
  !Array.from(value).some(c => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127)
const identifier = value => typeof value === 'string' && /^[1-9]\d{0,18}$/.test(value) &&
  BigInt(value) <= 9223372036854775807n
const normalizeId = value => typeof value === 'number' && Number.isSafeInteger(value) ? String(value) : value
const passwordInput = value => clean(value) && value.length > 0 && new TextEncoder().encode(value).length <= 72
const nameInput = value => clean(value) && value.trim().length > 0
const nameResponse = value => value === null || clean(value)
const timestamp = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(value) &&
  Number.isFinite(Date.parse(value)) && Number.isFinite(Date.parse(value.slice(0,10) + 'T00:00:00Z')) &&
  new Date(value.slice(0,10) + 'T00:00:00Z').toISOString().slice(0,10) === value.slice(0,10)
function ensure(ok) {
  if (!ok) throw new ApiError('Unexpected account response.', { code: 'INVALID_API_RESPONSE' })
}
function input(ok) {
  if (!ok) throw new ApiError('Invalid account request.', { code: 'INVALID_ACCOUNT_REQUEST' })
}
function validateUser(value, identity) {
  ensure(exact(value, FIELDS) && identifier(value.user_id) &&
    value.user_id === identity.user_id && value.role_code === identity.role_code &&
    value.email === identity.email && value.active === true &&
    nameResponse(value.first_name) && nameResponse(value.last_name) &&
    timestamp(value.created_at))
  return value
}
export function createAccountApi(request, user) {
  if (typeof request !== 'function') throw new Error('Authenticated request function required.')
  const identity = { user_id: normalizeId(user?.user_id), role_code: user?.role_code, email: user?.email }
  input(identifier(identity.user_id) && ROLES.includes(identity.role_code) &&
    clean(identity.email) && identity.email.includes('@'))
  async function call(path, options) {
    const response = await request(path, options)
    if (options.signal?.aborted) throw new ApiError('Account request cancelled.', { code: 'REQUEST_CANCELLED' })
    ensure(response?.status === 200)
    return response.data
  }
  return Object.freeze({
    async getProfile({ signal } = {}) {
      const data = await call('/account/profile', { method: 'GET', signal })
      ensure(exact(data, ['user']))
      return validateUser(data.user, identity)
    },
    async updateProfile(fields, { signal } = {}) {
      input(exact(fields, ['first_name','last_name']) && nameInput(fields.first_name) &&
        (fields.last_name === null || clean(fields.last_name)))
      const body = { first_name: fields.first_name.trim(), last_name: fields.last_name?.trim() || null }
      const data = await call('/account/profile', { method: 'PATCH', body, signal })
      ensure(exact(data, ['user','changed','reauthentication_required']) &&
        typeof data.changed === 'boolean' && typeof data.reauthentication_required === 'boolean' &&
        (data.changed || !data.reauthentication_required))
      const result = validateUser(data.user, identity)
      // Names may be normalized by the existing backend name validator; preserve the canonical result.
      ensure(nameInput(result.first_name) && (result.last_name === null || nameInput(result.last_name)))
      return data
    },
    async changePassword(fields, { signal } = {}) {
      input(exact(fields, ['current_password','new_password']) &&
        passwordInput(fields.current_password) && passwordInput(fields.new_password) &&
        fields.current_password !== fields.new_password)
      const data = await call('/account/password', { method: 'PATCH', body: {
        current_password: fields.current_password, new_password: fields.new_password,
      }, signal })
      ensure(exact(data, ['changed','reauthentication_required']) &&
        data.changed === true && data.reauthentication_required === true)
      return data
    },
  })
}