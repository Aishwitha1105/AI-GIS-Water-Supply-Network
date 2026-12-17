
import test from 'node:test'
import assert from 'node:assert/strict'

import { createAuthApi } from '../src/api/authApi.js'

test('login sends only email and password', async () => {
  const signal = new AbortController().signal

  const expected = {
    data: { user: {} },
  }

  const api = createAuthApi({
    request(path, options) {
      assert.equal(path, '/auth/login')

      assert.deepEqual(options, {
        method: 'POST',
        body: {
          email: 'test@example.com',
          password: 'synthetic-test-value',
        },
        signal,
      })

      return Promise.resolve(expected)
    },
  })

  assert.equal(
    await api.login(
      'test@example.com',
      'synthetic-test-value',
      { signal },
    ),
    expected,
  )
})

test('registration sends only permitted fields', async () => {
  const signal = new AbortController().signal

  const expected = {
    status: 201,
    data: { user: {} },
  }

  const api = createAuthApi({
    request(path, options) {
      assert.equal(path, '/auth/register')

      assert.deepEqual(options, {
        method: 'POST',
        body: {
          first_name: 'Sita',
          last_name: 'Rao',
          email: 'test@example.com',
          password: 'synthetic-test-value',
        },
        signal,
      })

      return Promise.resolve(expected)
    },
  })

  const response = await api.register(
    {
      first_name: 'Sita',
      last_name: 'Rao',
      email: 'test@example.com',
      password: 'synthetic-test-value',
      confirmation: 'synthetic-test-value',
      role_code: 'admin',
      active: false,
      password_hash: 'unexpected-field',
    },
    { signal },
  )

  assert.equal(response, expected)
})

test('registration defaults missing last name to null', async () => {
  const api = createAuthApi({
    async request(path, options) {
      assert.equal(path, '/auth/register')

      assert.deepEqual(options.body, {
        first_name: 'Sita',
        last_name: null,
        email: 'test@example.com',
        password: 'synthetic-test-value',
      })

      return { status: 201 }
    },
  })

  await api.register({
    first_name: 'Sita',
    email: 'test@example.com',
    password: 'synthetic-test-value',
  })
})

test('registration preserves explicit null last name', async () => {
  const api = createAuthApi({
    async request(path, options) {
      assert.equal(path, '/auth/register')
      assert.equal(options.body.last_name, null)

      return { status: 201 }
    },
  })

  await api.register({
    first_name: 'Sita',
    last_name: null,
    email: 'test@example.com',
    password: 'synthetic-test-value',
  })
})

test('profile forwards token and cancellation signal', async () => {
  const signal = new AbortController().signal

  const api = createAuthApi({
    request(path, options) {
      assert.equal(path, '/auth/me')

      assert.deepEqual(options, {
        method: 'GET',
        token: 'test.header.signature',
        signal,
      })

      return Promise.resolve({
        data: { user: {} },
      })
    },
  })

  assert.deepEqual(
    await api.getProfile(
      'test.header.signature',
      { signal },
    ),
    { data: { user: {} } },
  )
})

test('propagates login request failure unchanged', async () => {
  const error = new Error('mock failure')

  const api = createAuthApi({
    request: async () => {
      throw error
    },
  })

  await assert.rejects(
    api.login(
      'test@example.com',
      'synthetic-test-value',
    ),
    actual => actual === error,
  )
})

test('propagates registration request failure unchanged', async () => {
  const error = new Error('mock registration failure')

  const api = createAuthApi({
    request: async () => {
      throw error
    },
  })

  await assert.rejects(
    api.register({
      first_name: 'Sita',
      last_name: null,
      email: 'test@example.com',
      password: 'synthetic-test-value',
    }),
    actual => actual === error,
  )
})

test('rejects invalid client', () => {
  assert.throws(() => createAuthApi(null))
  assert.throws(() => createAuthApi({}))
})

test('authentication API is immutable', () => {
  assert.ok(
    Object.isFrozen(
      createAuthApi({ request() {} }),
    ),
  )
})
