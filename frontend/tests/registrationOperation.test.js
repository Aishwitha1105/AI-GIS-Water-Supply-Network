
import test from 'node:test'
import assert from 'node:assert/strict'

import {
  createRegistrationOperation,
} from '../src/features/auth/registrationOperation.js'

import {
  ApiError,
} from '../src/utils/apiError.js'

const validInput = Object.freeze({
  first_name: 'Sita',
  last_name: 'Rao',
  email: 'citizen@example.com',
  password: 'synthetic-test-password',
})

const validUser = Object.freeze({
  user_id: '2',
  first_name: 'Sita',
  last_name: 'Rao',
  email: 'citizen@example.com',
  role_code: 'citizen',
  active: true,
  created_at: '2026-12-17T06:00:00.000Z',
})

function successfulResponse(overrides = {}) {
  return {
    status: 201,
    data: {
      user: {
        ...validUser,
        ...overrides,
      },
    },
    requestId: 'test-request-id',
  }
}

function createHarness(
  implementation = async () =>
    successfulResponse(),
) {
  const calls = []

  const operation =
    createRegistrationOperation({
      async register(body, options) {
        calls.push({ body, options })

        return implementation(body, options)
      },
    })

  return {
    operation,
    calls,
  }
}

test('rejects invalid registration API', () => {
  assert.throws(() =>
    createRegistrationOperation(null),
  )

  assert.throws(() =>
    createRegistrationOperation({}),
  )
})

test('registration operation is immutable', () => {
  const { operation } = createHarness()

  assert.ok(Object.isFrozen(operation))
})

test('registers a valid citizen account', async () => {
  const { operation, calls } = createHarness()

  const user = await operation.register(validInput)

  assert.deepEqual(user, validUser)
  assert.equal(calls.length, 1)
  assert.deepEqual(calls[0].body, validInput)
})

test('returns an immutable public user', async () => {
  const { operation } = createHarness()

  const user = await operation.register(validInput)

  assert.ok(Object.isFrozen(user))
})

test('normalizes names and email', async () => {
  const { operation, calls } = createHarness()

  await operation.register({
    ...validInput,
    first_name: '  Sita  ',
    last_name: '  Rao  ',
    email: '  CITIZEN@EXAMPLE.COM  ',
  })

  assert.deepEqual(calls[0].body, validInput)
})

test('normalizes Unicode names to NFC', async () => {
  const { operation, calls } = createHarness(
    async () =>
      successfulResponse({
        first_name: 'Élodie',
      }),
  )

  const user = await operation.register({
    ...validInput,
    first_name: 'E\u0301lodie',
  })

  assert.equal(user.first_name, 'Élodie')
  assert.equal(
    calls[0].body.first_name,
    'Élodie',
  )
})

test('accepts an omitted last name', async () => {
  const { operation, calls } = createHarness(
    async () =>
      successfulResponse({
        last_name: null,
      }),
  )

  const user = await operation.register({
    first_name: validInput.first_name,
    email: validInput.email,
    password: validInput.password,
  })

  assert.equal(user.last_name, null)
  assert.equal(calls[0].body.last_name, null)
})

test('converts blank last name to null', async () => {
  const { operation, calls } = createHarness(
    async () =>
      successfulResponse({
        last_name: null,
      }),
  )

  const user = await operation.register({
    ...validInput,
    last_name: '   ',
  })

  assert.equal(user.last_name, null)
  assert.equal(calls[0].body.last_name, null)
})

test('does not forward unexpected fields', async () => {
  const { operation, calls } = createHarness()

  await operation.register({
    ...validInput,
    role_code: 'admin',
    active: false,
    confirmation: validInput.password,
    password_hash: 'unexpected-field',
  })

  assert.deepEqual(calls[0].body, validInput)
})

test('forwards cancellation signal', async () => {
  const { operation, calls } = createHarness()

  const controller = new AbortController()

  await operation.register(validInput, {
    signal: controller.signal,
  })

  assert.equal(
    calls[0].options.signal,
    controller.signal,
  )
})

const invalidInputs = [
  [
    'missing first name',
    { first_name: '' },
    'INVALID_FIRST_NAME',
  ],
  [
    'invalid first name',
    { first_name: '@#$' },
    'INVALID_FIRST_NAME',
  ],
  [
    'invalid last name',
    { last_name: '@#$' },
    'INVALID_LAST_NAME',
  ],
  [
    'invalid email',
    { email: 'invalid-email' },
    'INVALID_EMAIL',
  ],
  [
    'missing password',
    { password: '' },
    'INVALID_PASSWORD',
  ],
  [
    'short password',
    { password: 'short' },
    'INVALID_PASSWORD',
  ],
  [
    'oversized password',
    { password: 'A'.repeat(73) },
    'INVALID_PASSWORD',
  ],
]

for (const [label, overrides, code] of invalidInputs) {
  test(`rejects ${label} before API call`, async () => {
    const { operation, calls } = createHarness()

    await assert.rejects(
      operation.register({
        ...validInput,
        ...overrides,
      }),
      error =>
        error instanceof ApiError &&
        error.status === 400 &&
        error.code === code,
    )

    assert.equal(calls.length, 0)
  })
}

const invalidUsers = [
  ['administrator role', { role_code: 'admin' }],
  [
    'officer role',
    { role_code: 'municipality_officer' },
  ],
  [
    'engineer role',
    { role_code: 'field_engineer' },
  ],
  ['different first name', { first_name: 'Other' }],
  ['different last name', { last_name: 'Other' }],
  ['different email', { email: 'other@example.com' }],
  ['null first name', { first_name: null }],
  ['unexpected null last name', { last_name: null }],
]

for (const [label, overrides] of invalidUsers) {
  test(`rejects response with ${label}`, async () => {
    const { operation } = createHarness(
      async () => successfulResponse(overrides),
    )

    await assert.rejects(
      operation.register(validInput),
      error =>
        error instanceof ApiError &&
        error.code === 'INVALID_API_RESPONSE',
    )
  })
}
test('rejects response with inactive account', async () => {
  const { operation } = createHarness(
    async () =>
      successfulResponse({
        active: false,
      }),
  )

  await assert.rejects(
    operation.register(validInput),
    error =>
      error instanceof ApiError &&
      error.code === 'INVALID_SESSION_RESPONSE',
  )
})
test('rejects unexpected successful HTTP status', async () => {
  const { operation } = createHarness(
    async () => ({
      ...successfulResponse(),
      status: 200,
    }),
  )

  await assert.rejects(
    operation.register(validInput),
    error =>
      error.code === 'INVALID_API_RESPONSE',
  )
})

test('rejects missing response', async () => {
  const { operation } = createHarness(
    async () => undefined,
  )

  await assert.rejects(
    operation.register(validInput),
    error =>
      error.code === 'INVALID_API_RESPONSE',
  )
})

test('rejects missing user data', async () => {
  const { operation } = createHarness(
    async () => ({
      status: 201,
      data: {},
    }),
  )

  await assert.rejects(
    operation.register(validInput),
    error =>
      error.code === 'INVALID_SESSION_RESPONSE',
  )
})

test('rejects malformed user identity', async () => {
  const { operation } = createHarness(
    async () =>
      successfulResponse({
        user_id: 'invalid',
      }),
  )

  await assert.rejects(
    operation.register(validInput),
    error =>
      error.code === 'INVALID_SESSION_RESPONSE',
  )
})

test('does not expose sensitive response fields', async () => {
  const { operation } = createHarness(
    async () =>
      successfulResponse({
        password_hash: 'unexpected-hash',
        token_version: 1,
        access_token: 'unexpected-token',
      }),
  )

  const user = await operation.register(validInput)

  assert.deepEqual(user, validUser)
})

const requestErrors = [
  [409, 'REGISTRATION_CONFLICT'],
  [429, 'RATE_LIMIT_EXCEEDED'],
  [500, 'INTERNAL_SERVER_ERROR'],
  [0, 'NETWORK_ERROR'],
  [0, 'REQUEST_TIMEOUT'],
  [0, 'REQUEST_CANCELLED'],
]

for (const [status, code] of requestErrors) {
  test(`preserves ${code} failure`, async () => {
    const expected = new ApiError(
      'Synthetic request failure',
      { status, code },
    )

    const { operation } = createHarness(
      async () => {
        throw expected
      },
    )

    await assert.rejects(
      operation.register(validInput),
      error => error === expected,
    )
  })
}

test('rejects response after request cancellation', async () => {
  const controller = new AbortController()

  const { operation } = createHarness(
    async () => {
      controller.abort()

      return successfulResponse()
    },
  )

  await assert.rejects(
    operation.register(validInput, {
      signal: controller.signal,
    }),
    error =>
      error.code === 'REQUEST_CANCELLED',
  )
})
