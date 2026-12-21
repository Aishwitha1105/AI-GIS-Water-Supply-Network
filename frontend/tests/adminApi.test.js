import test from 'node:test'
import assert from 'node:assert/strict'
import { createAdminApi } from '../src/api/adminApi.js'

const account = {
  user_id: '12', first_name: 'Test', last_name: 'Engineer',
  email: 'engineer@example.com', role_code: 'field_engineer',
  active: true, created_at: '2026-12-19T09:00:00.000Z',
}
const list = {
  users: [account],
  pagination: { page: 1, limit: 20, total: 1, total_pages: 1, has_previous: false, has_next: false },
}
const staff = {
  first_name: 'Test', last_name: 'Engineer', email: 'engineer@example.com',
  password: 'Test-only-password!42', role_code: 'field_engineer',
}
const make = (data, status = 200) => createAdminApi(async () => ({ status, data }))
const noRequest = () => createAdminApi(async () => assert.fail('Invalid input must not reach the API'))

test('requires an authenticated request function', () => {
  assert.throws(() => createAdminApi(null))
})

test('sends page, limit and normalized email filters with cancellation', async () => {
  const controller = new AbortController()
  const api = createAdminApi(async (path, options) => {
    assert.equal(path, '/admin/users')
    assert.deepEqual(options, {
      method: 'GET', signal: controller.signal,
      query: { page: '1', limit: '20', search: 'engineer', role: 'field_engineer', active: 'true' },
    })
    return { status: 200, data: list }
  })
  assert.deepEqual(await api.listUsers({
    search: ' Engineer ', role: 'field_engineer', active: 'true',
  }, { signal: controller.signal }), list)
})

test('omits optional empty filters and handles an empty account list', async () => {
  const empty = { users: [], pagination: {
    page: 1, limit: 20, total: 0, total_pages: 0, has_previous: false, has_next: false,
  } }
  const api = createAdminApi(async (path, options) => {
    assert.equal(path, '/admin/users')
    assert.deepEqual(options.query, { page: '1', limit: '20' })
    return { status: 200, data: empty }
  })
  assert.deepEqual(await api.listUsers(), empty)
})

test('accepts nullable names and safe numeric identifiers without losing precision', async () => {
  const result = await make({ user: {
    ...account, user_id: 12, first_name: null, last_name: null,
  } }).getUser('12')
  assert.equal(result.user_id, '12')
  assert.equal(result.first_name, null)
  assert.equal(result.last_name, null)
  await assert.rejects(make({ user: { ...account, user_id: Number.MAX_SAFE_INTEGER + 1 } }).getUser('12'))
})

test('rejects invalid query filters before sending a request', async () => {
  for (const filters of [
    { page: 0 }, { page: 100001 }, { limit: 101 }, { limit: '20' },
    { role: 'owner' }, { active: true }, { search: 'a\n' },
    { search: 'x'.repeat(255) }, { token: 'unexpected' },
  ]) await assert.rejects(noRequest().listUsers(filters), { code: 'INVALID_ADMIN_REQUEST' })
})

test('rejects incorrect response status and pagination totals', async () => {
  await assert.rejects(make(list, 201).listUsers(), { code: 'INVALID_API_RESPONSE' })
  await assert.rejects(make({
    ...list, pagination: { ...list.pagination, total: 2 },
  }).listUsers(), { code: 'INVALID_API_RESPONSE' })
  await assert.rejects(make({
    ...list, pagination: { ...list.pagination, has_next: true },
  }).listUsers(), { code: 'INVALID_API_RESPONSE' })
})

test('accepts a page beyond the final row with no results', async () => {
  const data = { users: [], pagination: {
    page: 2, limit: 20, total: 1, total_pages: 1, has_previous: true, has_next: false,
  } }
  assert.deepEqual(await make(data).listUsers({ page: 2 }), data)
})

test('rejects duplicate IDs and responses inconsistent with selected filters', async () => {
  await assert.rejects(make({
    users: [account, account], pagination: { ...list.pagination, total: 2 },
  }).listUsers())
  await assert.rejects(make(list).listUsers({ role: 'citizen' }))
  await assert.rejects(make(list).listUsers({ active: 'false' }))
  await assert.rejects(make(list).listUsers({ search: 'different' }))
})

test('rejects invalid account IDs and mismatched individual records', async () => {
  for (const id of ['0', '001', '../12', '12\n', '9223372036854775808', 12]) {
    await assert.rejects(noRequest().getUser(id), { code: 'INVALID_ADMIN_REQUEST' })
  }
  await assert.rejects(make({ user: account }).getUser('13'), { code: 'INVALID_API_RESPONSE' })
})

test('requests public account details without credentials', async () => {
  const controller = new AbortController()
  const api = createAdminApi(async (path, options) => {
    assert.equal(path, '/admin/users/12')
    assert.deepEqual(options, { method: 'GET', signal: controller.signal })
    return { status: 200, data: { user: account } }
  })
  assert.deepEqual(await api.getUser('12', { signal: controller.signal }), account)
})

test('rejects password hashes, tokens, unexpected fields and malformed roles or timestamps', async () => {
  for (const extra of [
    { password_hash: 'unexpected' }, { token_version: 1 }, { access_token: 'unexpected' },
    { active: 'true' }, { role_code: 'invalid' }, { created_at: 'not-a-date' },
  ]) {
    await assert.rejects(make({ user: { ...account, ...extra } }).getUser('12'), { code: 'INVALID_API_RESPONSE' })
  }
})

test('creates a staff account with POST and preserves password exactly', async () => {
  const controller = new AbortController()
  const input = { ...staff, email: ' Engineer@EXAMPLE.com ', password: ' Test-only-password!42 ' }
  const api = createAdminApi(async (path, options) => {
    assert.equal(path, '/admin/users')
    assert.deepEqual(options, {
      method: 'POST', body: { ...staff, password: input.password }, signal: controller.signal,
    })
    return { status: 201, data: { user: account } }
  })
  assert.deepEqual(await api.createStaff(input, { signal: controller.signal }), account)
})

test('rejects administrator and citizen creation and unauthorized request fields', async () => {
  for (const invalid of [
    { role_code: 'admin' }, { role_code: 'citizen' },
    { active: false }, { password: '' }, { email: 'not-email' },
  ]) await assert.rejects(noRequest().createStaff({ ...staff, ...invalid }), { code: 'INVALID_ADMIN_REQUEST' })
})

test('rejects creation results with mismatched email, role or activation', async () => {
  for (const invalid of [
    { email: 'other@example.com' }, { role_code: 'citizen' }, { active: false },
  ]) await assert.rejects(make({ user: { ...account, ...invalid } }, 201).createStaff(staff))
})

test('updates a manageable role using PATCH with the exact body', async () => {
  const changed = { ...account, role_code: 'municipality_officer' }
  const api = createAdminApi(async (path, options) => {
    assert.equal(path, '/admin/users/12/role')
    assert.equal(options.method, 'PATCH')
    assert.deepEqual(options.body, { role_code: 'municipality_officer' })
    return { status: 200, data: { user: changed, changed: true } }
  })
  assert.deepEqual(await api.changeRole('12', 'municipality_officer'), { user: changed, changed: true })
})

test('rejects promotion to administrator and preserves no-change role results', async () => {
  await assert.rejects(noRequest().changeRole('12', 'admin'))
  assert.deepEqual(await make({ user: account, changed: false }).changeRole('12', 'field_engineer'), {
    user: account, changed: false,
  })
})

test('sends activation as a boolean with PATCH', async () => {
  const inactive = { ...account, active: false }
  const api = createAdminApi(async (path, options) => {
    assert.equal(path, '/admin/users/12/status')
    assert.equal(options.method, 'PATCH')
    assert.deepEqual(options.body, { active: false })
    return { status: 200, data: { user: inactive, changed: true } }
  })
  assert.deepEqual(await api.changeStatus('12', false), { user: inactive, changed: true })
  await assert.rejects(noRequest().changeStatus('12', 'false'))
})

test('rejects mismatched mutation outcomes or non-boolean changed flags', async () => {
  await assert.rejects(make({ user: account, changed: true }).changeStatus('12', false))
  await assert.rejects(make({ user: account, changed: 'false' }).changeStatus('12', true))
  await assert.rejects(make({ user: { ...account, role_code: 'admin' }, changed: true }).changeStatus('12', true))
  await assert.rejects(make({ user: account, changed: true }).changeRole('12', 'citizen'))
})

test('honors cancelled requests and preserves server authorization errors', async () => {
  const controller = new AbortController()
  controller.abort()
  await assert.rejects(make(list).listUsers({}, { signal: controller.signal }), { code: 'REQUEST_CANCELLED' })
  const error = Object.assign(new Error('Protected'), { status: 403, code: 'ADMIN_ACCOUNT_PROTECTED' })
  const api = createAdminApi(async () => { throw error })
  await assert.rejects(api.changeStatus('12', false), thrown => thrown === error)
})