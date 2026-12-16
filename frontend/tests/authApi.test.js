import test from 'node:test'
import assert from 'node:assert/strict'
import { createAuthApi } from '../src/api/authApi.js'

for (const [name, endpoint] of [['login', '/auth/login'], ['register', '/auth/register']]) {
  test(`${name} sends only email and password`, async () => {
    const signal = new AbortController().signal
    const expected = { data: { user: {} } }
    const api = createAuthApi({ request(path, options) {
      assert.equal(path, endpoint)
      assert.deepEqual(options, { method: 'POST', body: { email: 'test@example.com', password: 'synthetic-test-value' }, signal })
      return Promise.resolve(expected)
    } })
    assert.equal(await api[name]('test@example.com', 'synthetic-test-value', { signal }), expected)
  })
}
test('profile forwards token and cancellation signal', async () => {
  const signal = new AbortController().signal
  const api = createAuthApi({ request(path, options) {
    assert.equal(path, '/auth/me')
    assert.deepEqual(options, { method: 'GET', token: 'test.header.signature', signal })
    return Promise.resolve({ data: { user: {} } })
  } })
  assert.deepEqual(await api.getProfile('test.header.signature', { signal }), { data: { user: {} } })
})
test('propagates request failure unchanged', async () => {
  const error = new Error('mock failure')
  const api = createAuthApi({ request: async () => { throw error } })
  await assert.rejects(api.login('test@example.com', 'synthetic-test-value'), actual => actual === error)
})
test('rejects invalid client', () => {
  assert.throws(() => createAuthApi(null))
  assert.throws(() => createAuthApi({}))
})
test('authentication API is immutable', () => {
  assert.ok(Object.isFrozen(createAuthApi({ request() {} })))
})
