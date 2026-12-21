import { ApiError } from '../utils/apiError.js'

export const ACCOUNT_ROLES = Object.freeze([
  'admin', 'municipality_officer', 'field_engineer', 'citizen',
])
export const STAFF_ROLES = Object.freeze([
  'municipality_officer', 'field_engineer',
])
export const MANAGEABLE_ROLES = Object.freeze([...STAFF_ROLES, 'citizen'])

const MAX_USER_ID = 9223372036854775807n
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const name = value => value === null || typeof value === 'string'
const count = value => Number.isSafeInteger(value) && value >= 0
const integer = (value, max) => Number.isSafeInteger(value) && value >= 1 && value <= max
const idValid = value => typeof value === 'string' && value === value.trim() && /^[1-9]\d{0,18}$/.test(value) && BigInt(value) <= MAX_USER_ID
const USER_FIELDS = ['user_id', 'first_name', 'last_name', 'email', 'role_code', 'active', 'created_at']
const hasControlCharacters = value =>
  [...value].some(char => {
    const code = char.charCodeAt(0)
    return code <= 31 || code === 127
  })

const emailValid = value =>
  typeof value === 'string' &&
  value.length <= 254 &&
  value.includes('@') &&
  value === value.trim().toLowerCase() &&
  !/\s/.test(value) &&
  !hasControlCharacters(value)
const hasOnly = (value, fields) => object(value) && Object.keys(value).every(key => fields.includes(key))

function requireResponse(condition) {
  if (!condition) throw new ApiError('Unexpected account management response.', {
    code: 'INVALID_API_RESPONSE',
  })
}
function requireInput(condition) {
  if (!condition) throw new ApiError('Invalid account management request.', {
    code: 'INVALID_ADMIN_REQUEST',
  })
}

function validateUser(value, expectedId) {
  requireResponse(hasOnly(value, USER_FIELDS))
  const id = typeof value.user_id === 'number' && Number.isSafeInteger(value.user_id)
    ? String(value.user_id) : value.user_id
  requireResponse(
    idValid(id) && (expectedId === undefined || id === expectedId) &&
    name(value.first_name) && name(value.last_name) &&
    emailValid(value.email) && ACCOUNT_ROLES.includes(value.role_code) &&
    typeof value.active === 'boolean' &&
    typeof value.created_at === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(value.created_at) &&
    Number.isFinite(Date.parse(value.created_at)),
  )
  // Return only the public account fields. Never retain credentials or tokens.
  return Object.fromEntries(USER_FIELDS.map(key => [
    key, key === 'user_id' ? id : value[key],
  ]))
}

export function createAdminApi(request) {
  if (typeof request !== 'function') throw new Error('Authenticated request function required.')

  async function call(path, { method = 'GET', query, body, signal, status = 200 } = {}) {
    const response = await request(path, {
      method, ...(query === undefined ? {} : { query }),
      ...(body === undefined ? {} : { body }), signal,
    })
    if (signal?.aborted) throw new ApiError('Account request cancelled.', { code: 'REQUEST_CANCELLED' })
    requireResponse(response && response.status === status && object(response.data))
    return response.data
  }

  return Object.freeze({
    async listUsers(filters = {}, { signal } = {}) {
      requireInput(hasOnly(filters, ['page', 'limit', 'search', 'role', 'active']))
      const { page = 1, limit = 20, search = '', role = '', active = '' } = filters
      requireInput(integer(page, 100000) && integer(limit, 100) &&
        typeof search === 'string' && search.length <= 254 && !hasControlCharacters(search) &&
        (role === '' || ACCOUNT_ROLES.includes(role)) &&
        (active === '' || active === 'true' || active === 'false'))
      const normalizedSearch = search.trim().toLowerCase()
      const query = {
        page: String(page), limit: String(limit),
        ...(normalizedSearch ? { search: normalizedSearch } : {}),
        ...(role ? { role } : {}),
        ...(active ? { active } : {}),
      }
      const result = await call('/admin/users', { query, signal })
      requireResponse(hasOnly(result, ['users', 'pagination']) && Array.isArray(result.users) &&
        result.users.length <= limit && object(result.pagination))
      const p = result.pagination
      const offset = (page - 1) * limit
      requireResponse(p.page === page && p.limit === limit && count(p.total) &&
        p.total_pages === Math.ceil(p.total / limit) &&
        p.has_previous === (page > 1) && p.has_next === (offset + limit < p.total) &&
        result.users.length === Math.min(limit, Math.max(0, p.total - offset)))
      const users = result.users.map(row => validateUser(row))
      requireResponse(new Set(users.map(row => row.user_id)).size === users.length &&
        users.every(row => (!role || row.role_code === role) &&
          (!active || row.active === (active === 'true')) &&
          (!normalizedSearch || row.email.includes(normalizedSearch))))
      return { users, pagination: {
        page, limit, total: p.total, total_pages: p.total_pages,
        has_previous: p.has_previous, has_next: p.has_next,
      } }
    },
    async getUser(id, { signal } = {}) {
      requireInput(idValid(id))
      const result = await call('/admin/users/' + id, { signal })
      requireResponse(hasOnly(result, ['user']))
      return validateUser(result.user, id)
    },
    async createStaff(input, { signal } = {}) {
      requireInput(hasOnly(input, ['first_name', 'last_name', 'email', 'password', 'role_code']) &&
        typeof input.first_name === 'string' && input.first_name.trim().length > 0 &&
        name(input.last_name) && typeof input.email === 'string' &&
        typeof input.password === 'string' && input.password.length > 0 &&
        STAFF_ROLES.includes(input.role_code))
      const body = {
        first_name: input.first_name.trim(),
        last_name: input.last_name?.trim() || null,
        email: input.email.trim().toLowerCase(),
        password: input.password,
        role_code: input.role_code,
      }
      requireInput(emailValid(body.email))
      const result = await call('/admin/users', { method: 'POST', body, signal, status: 201 })
      requireResponse(hasOnly(result, ['user']))
      const user = validateUser(result.user)
      requireResponse(user.email === body.email && user.role_code === body.role_code && user.active === true)
      return user
    },
    async changeRole(id, role, { signal } = {}) {
      requireInput(idValid(id) && MANAGEABLE_ROLES.includes(role))
      const result = await call('/admin/users/' + id + '/role', {
        method: 'PATCH', body: { role_code: role }, signal,
      })
      requireResponse(hasOnly(result, ['user', 'changed']) && typeof result.changed === 'boolean')
      const user = validateUser(result.user, id)
      requireResponse(user.role_code === role)
      return { user, changed: result.changed }
    },
    async changeStatus(id, active, { signal } = {}) {
      requireInput(idValid(id) && typeof active === 'boolean')
      const result = await call('/admin/users/' + id + '/status', {
        method: 'PATCH', body: { active }, signal,
      })
      requireResponse(hasOnly(result, ['user', 'changed']) && typeof result.changed === 'boolean')
      const user = validateUser(result.user, id)
      requireResponse(user.active === active && user.role_code !== 'admin')
      return { user, changed: result.changed }
    },
  })
}