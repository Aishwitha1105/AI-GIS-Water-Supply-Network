
import test from 'node:test'
import assert from 'node:assert/strict'

import {
  createLoginOperation,
} from '../src/features/auth/loginOperation.js'

import {
  createAuthOperations,
} from '../src/features/auth/authOperations.js'

import {
  AUTH_STATUS,
  AUTH_ACTIONS,
  authReducer,
  createInitialAuthState,
} from '../src/features/auth/sessionState.js'

import {
  ApiError,
} from '../src/utils/apiError.js'

const publicUser = Object.freeze({
  user_id: '1',
  first_name: 'Sita',
  last_name: 'Rao',
  email: 'user@example.com',
  role_code: 'admin',
  active: true,
  created_at: '2026-01-01T00:00:00.000Z',
})

const validData = Object.freeze({
  access_token: 'test.payload.signature',
  token_type: 'Bearer',
  user: publicUser,
})

function deferred() {
  let resolve
  let reject

  const promise = new Promise(
    (resolvePromise, rejectPromise) => {
      resolve = resolvePromise
      reject = rejectPromise
    },
  )

  return {
    promise,
    resolve,
    reject,
  }
}

function createHarness(loginImplementation) {
  const operations = createAuthOperations()

  const actions = []

  let state = createInitialAuthState()

  const service = createLoginOperation({
    authApi: {
      login: loginImplementation,
    },
    operations,
    dispatch(action) {
      actions.push(action)
      state = authReducer(state, action)
    },
  })

  return {
    service,
    operations,
    actions,
    getState() {
      return state
    },
  }
}

function successfulLogin() {
  return Promise.resolve({
    data: validData,
  })
}

test('rejects missing authentication API', () => {
  assert.throws(
    () => createLoginOperation({
      operations: createAuthOperations(),
      dispatch() {},
    }),
    /authentication API/,
  )
})

test('rejects invalid operation manager', () => {
  assert.throws(
    () => createLoginOperation({
      authApi: {
        login: successfulLogin,
      },
      operations: {},
      dispatch() {},
    }),
    /operation manager/,
  )
})

test('rejects invalid dispatcher', () => {
  assert.throws(
    () => createLoginOperation({
      authApi: {
        login: successfulLogin,
      },
      operations: createAuthOperations(),
      dispatch: null,
    }),
    /dispatcher/,
  )
})

test('login service interface is immutable', () => {
  const harness = createHarness(successfulLogin)

  assert.equal(
    Object.isFrozen(harness.service),
    true,
  )
})

test('creating login service sends no API request', () => {
  let calls = 0

  createHarness(() => {
    calls += 1
    return successfulLogin()
  })

  assert.equal(calls, 0)
})

test('login enters authenticating state immediately', async () => {
  const pending = deferred()

  const harness = createHarness(
    () => pending.promise,
  )

  const result = harness.service.login(
    'user@example.com',
    'test-password',
  )

  assert.equal(
    harness.getState().status,
    AUTH_STATUS.AUTHENTICATING,
  )

  assert.equal(
    harness.getState().accessToken,
    null,
  )

  pending.resolve({
    data: validData,
  })

  await result
})

test('login forwards credentials and cancellation signal', async () => {
  const harness = createHarness(
    (email, password, options) => {
      assert.equal(email, 'user@example.com')
      assert.equal(password, 'test-password')

      assert.equal(
        options.signal instanceof AbortSignal,
        true,
      )

      return successfulLogin()
    },
  )

  await harness.service.login(
    'user@example.com',
    'test-password',
  )
})

test('successful login establishes validated session', async () => {
  const harness = createHarness(successfulLogin)

  await harness.service.login(
    'user@example.com',
    'test-password',
  )

  const state = harness.getState()

  assert.equal(
    state.status,
    AUTH_STATUS.AUTHENTICATED,
  )

  assert.deepEqual(state.user, publicUser)

  assert.equal(
    state.accessToken,
    validData.access_token,
  )
})

test('login returns public user without access token', async () => {
  const harness = createHarness(successfulLogin)

  const result = await harness.service.login(
    'user@example.com',
    'test-password',
  )

  assert.deepEqual(result, publicUser)

  assert.equal(
    Object.hasOwn(result, 'accessToken'),
    false,
  )

  assert.equal(
    Object.hasOwn(result, 'access_token'),
    false,
  )

  assert.equal(Object.isFrozen(result), true)
})

test('successful login dispatches correct action sequence', async () => {
  const harness = createHarness(successfulLogin)

  await harness.service.login(
    'user@example.com',
    'test-password',
  )

  assert.deepEqual(
    harness.actions.map(action => action.type),
    [
      AUTH_ACTIONS.LOGIN_STARTED,
      AUTH_ACTIONS.LOGIN_SUCCEEDED,
    ],
  )

  assert.equal(
    harness.actions[0].requestId,
    harness.actions[1].requestId,
  )
})

test('password is not included in state or actions', async () => {
  const harness = createHarness(successfulLogin)

  const password = 'unique-test-password'

  await harness.service.login(
    'user@example.com',
    password,
  )

  assert.equal(
    JSON.stringify(
      harness.getState(),
    ).includes(password),
    false,
  )

  assert.equal(
    JSON.stringify(
      harness.actions,
    ).includes(password),
    false,
  )
})

test('successful login completes pending operation', async () => {
  const harness = createHarness(successfulLogin)

  await harness.service.login(
    'user@example.com',
    'test-password',
  )

  assert.equal(
    harness.operations.hasPendingOperation(),
    false,
  )
})

test('invalid credentials preserve API error', async () => {
  const failure = new ApiError(
    'Invalid credentials',
    {
      status: 401,
      code: 'INVALID_CREDENTIALS',
    },
  )

  const harness = createHarness(
    () => Promise.reject(failure),
  )

  await assert.rejects(
    harness.service.login(
      'user@example.com',
      'wrong-password',
    ),
    error => error === failure,
  )

  assert.equal(
    harness.getState().status,
    AUTH_STATUS.UNAUTHENTICATED,
  )
})

test('failed login dispatches correct action sequence', async () => {
  const harness = createHarness(
    () => Promise.reject(
      new ApiError('Login failed'),
    ),
  )

  await assert.rejects(
    harness.service.login(
      'user@example.com',
      'test-password',
    ),
  )

  assert.deepEqual(
    harness.actions.map(action => action.type),
    [
      AUTH_ACTIONS.LOGIN_STARTED,
      AUTH_ACTIONS.LOGIN_FAILED,
    ],
  )

  assert.equal(
    harness.getState().accessToken,
    null,
  )

  assert.equal(
    harness.operations.hasPendingOperation(),
    false,
  )
})

test('malformed login response is rejected', async () => {
  const harness = createHarness(
    () => Promise.resolve({
      data: {
        ...validData,
        access_token: 'invalid-token',
      },
    }),
  )

  await assert.rejects(
    harness.service.login(
      'user@example.com',
      'test-password',
    ),
    {
      code: 'INVALID_SESSION_RESPONSE',
    },
  )

  assert.equal(
    harness.getState().status,
    AUTH_STATUS.UNAUTHENTICATED,
  )
})

test('missing login response is rejected', async () => {
  const harness = createHarness(
    () => Promise.resolve(undefined),
  )

  await assert.rejects(
    harness.service.login(
      'user@example.com',
      'test-password',
    ),
    {
      code: 'INVALID_SESSION_RESPONSE',
    },
  )
})

test('inactive user response is rejected', async () => {
  const harness = createHarness(
    () => Promise.resolve({
      data: {
        ...validData,
        user: {
          ...publicUser,
          active: false,
        },
      },
    }),
  )

  await assert.rejects(
    harness.service.login(
      'user@example.com',
      'test-password',
    ),
    {
      code: 'INVALID_SESSION_RESPONSE',
    },
  )

  assert.equal(
    harness.getState().user,
    null,
  )
})

test('unexpected error is converted to safe API error', async () => {
  const harness = createHarness(
    () => Promise.reject(
      new Error('Internal implementation detail'),
    ),
  )

  await assert.rejects(
    harness.service.login(
      'user@example.com',
      'test-password',
    ),
    error => (
      error instanceof ApiError &&
      error.code === 'LOGIN_OPERATION_FAILED' &&
      !error.message.includes(
        'Internal implementation detail',
      )
    ),
  )
})

test('rate limit failure is preserved without retry', async () => {
  let calls = 0

  const failure = new ApiError(
    'Too many requests',
    {
      status: 429,
      code: 'RATE_LIMIT_EXCEEDED',
      retryAfter: '60',
    },
  )

  const harness = createHarness(() => {
    calls += 1
    return Promise.reject(failure)
  })

  await assert.rejects(
    harness.service.login(
      'user@example.com',
      'test-password',
    ),
    error => error === failure,
  )

  assert.equal(calls, 1)
})

test('new login cancels previous login request', async () => {
  const first = deferred()
  const second = deferred()

  const signals = []

  const harness = createHarness(
    (email, password, { signal }) => {
      signals.push(signal)

      return signals.length === 1
        ? first.promise
        : second.promise
    },
  )

  const firstLogin = harness.service.login(
    'first@example.com',
    'test-password',
  )

  const firstRejection = assert.rejects(
    firstLogin,
    {
      code: 'REQUEST_CANCELLED',
    },
  )

  const secondLogin = harness.service.login(
    'user@example.com',
    'test-password',
  )

  assert.equal(signals[0].aborted, true)
  assert.equal(signals[1].aborted, false)

  first.resolve({
    data: validData,
  })

  await firstRejection

  assert.equal(
    harness.getState().status,
    AUTH_STATUS.AUTHENTICATING,
  )

  second.resolve({
    data: validData,
  })

  await secondLogin

  assert.equal(
    harness.getState().status,
    AUTH_STATUS.AUTHENTICATED,
  )
})

test('outdated successful login cannot replace newer session', async () => {
  const first = deferred()
  let calls = 0

  const harness = createHarness(() => {
    calls += 1

    return calls === 1
      ? first.promise
      : successfulLogin()
  })

  const firstLogin = harness.service.login(
    'first@example.com',
    'test-password',
  )

  const firstRejection = assert.rejects(
    firstLogin,
    {
      code: 'REQUEST_CANCELLED',
    },
  )

  await harness.service.login(
    'user@example.com',
    'test-password',
  )

  const currentState = harness.getState()

  first.resolve({
    data: {
      ...validData,
      user: {
        ...publicUser,
        user_id: '2',
        email: 'first@example.com',
      },
    },
  })

  await firstRejection

  assert.equal(
    harness.getState(),
    currentState,
  )
})

test('outdated login failure cannot clear newer session', async () => {
  const first = deferred()
  let calls = 0

  const harness = createHarness(() => {
    calls += 1

    return calls === 1
      ? first.promise
      : successfulLogin()
  })

  const firstLogin = harness.service.login(
    'first@example.com',
    'test-password',
  )

  const firstRejection = assert.rejects(
    firstLogin,
    {
      code: 'REQUEST_CANCELLED',
    },
  )

  await harness.service.login(
    'user@example.com',
    'test-password',
  )

  const currentState = harness.getState()

  first.reject(
    new ApiError('Old login failed'),
  )

  await firstRejection

  assert.equal(
    harness.getState(),
    currentState,
  )
})

test('cancelled login does not dispatch late success', async () => {
  const pending = deferred()

  const harness = createHarness(
    () => pending.promise,
  )

  const login = harness.service.login(
    'user@example.com',
    'test-password',
  )

  const rejection = assert.rejects(
    login,
    {
      code: 'REQUEST_CANCELLED',
    },
  )

  harness.operations.cancel()

  pending.resolve({
    data: validData,
  })

  await rejection

  assert.deepEqual(
    harness.actions.map(action => action.type),
    [
      AUTH_ACTIONS.LOGIN_STARTED,
    ],
  )
})

test('cancelled login does not dispatch late failure', async () => {
  const pending = deferred()

  const harness = createHarness(
    () => pending.promise,
  )

  const login = harness.service.login(
    'user@example.com',
    'test-password',
  )

  const rejection = assert.rejects(
    login,
    {
      code: 'REQUEST_CANCELLED',
    },
  )

  harness.operations.cancel()

  pending.reject(
    new ApiError('Cancelled request'),
  )

  await rejection

  assert.deepEqual(
    harness.actions.map(action => action.type),
    [
      AUTH_ACTIONS.LOGIN_STARTED,
    ],
  )
})

test('new login removes previous token while pending', async () => {
  const pending = deferred()
  let calls = 0

  const harness = createHarness(() => {
    calls += 1

    return calls === 1
      ? successfulLogin()
      : pending.promise
  })

  await harness.service.login(
    'user@example.com',
    'test-password',
  )

  const nextLogin = harness.service.login(
    'another@example.com',
    'test-password',
  )

  assert.equal(
    harness.getState().status,
    AUTH_STATUS.AUTHENTICATING,
  )

  assert.equal(
    harness.getState().accessToken,
    null,
  )

  assert.equal(
    harness.getState().user,
    null,
  )

  pending.resolve({
    data: validData,
  })

  await nextLogin
})

/*
 * Login operation public identity tests
 */

function identityLoginResponse(user) {
  return {
    data: {
      ...validData,
      user,
    },
  }
}

test('login operation preserves complete public identity', async () => {
  const harness = createHarness(successfulLogin)

  const result = await harness.service.login(
    'user@example.com',
    'test-password',
  )

  assert.equal(result.first_name, 'Sita')
  assert.equal(result.last_name, 'Rao')

  assert.deepEqual(result, publicUser)
  assert.deepEqual(harness.getState().user, publicUser)

  assert.equal(Object.isFrozen(result), true)
  assert.equal(
    Object.isFrozen(harness.getState().user),
    true,
  )

  const successAction = harness.actions.find(
    action =>
      action.type === AUTH_ACTIONS.LOGIN_SUCCEEDED,
  )

  assert.ok(successAction)
  assert.deepEqual(successAction.data.user, publicUser)
})

test('login operation preserves optional last name', async () => {
  const user = {
    ...publicUser,
    last_name: null,
  }

  const harness = createHarness(
    async () => identityLoginResponse(user),
  )

  const result = await harness.service.login(
    'user@example.com',
    'test-password',
  )

  assert.deepEqual(result, user)
  assert.equal(result.last_name, null)
  assert.deepEqual(harness.getState().user, user)

  assert.equal(
    harness.getState().status,
    AUTH_STATUS.AUTHENTICATED,
  )
})

test('login operation supports legacy null names', async () => {
  const user = {
    ...publicUser,
    first_name: null,
    last_name: null,
  }

  const harness = createHarness(
    async () => identityLoginResponse(user),
  )

  const result = await harness.service.login(
    'user@example.com',
    'test-password',
  )

  assert.deepEqual(result, user)
  assert.equal(result.first_name, null)
  assert.equal(result.last_name, null)

  assert.equal(
    harness.getState().status,
    AUTH_STATUS.AUTHENTICATED,
  )
})

test('login operation preserves Unicode names', async () => {
  const user = {
    ...publicUser,
    first_name: '\u00C9lodie',
    last_name: 'Garc\u00EDa',
  }

  const harness = createHarness(
    async () => identityLoginResponse(user),
  )

  const result = await harness.service.login(
    'user@example.com',
    'test-password',
  )

  assert.deepEqual(result, user)
  assert.deepEqual(harness.getState().user, user)
})

async function assertRejectedIdentityLogin(user) {
  const harness = createHarness(
    async () => identityLoginResponse(user),
  )

  await assert.rejects(
    harness.service.login(
      'user@example.com',
      'test-password',
    ),
    {
      code: 'INVALID_SESSION_RESPONSE',
    },
  )

  assert.deepEqual(
    harness.getState(),
    createInitialAuthState(),
  )

  assert.equal(
    harness.operations.hasPendingOperation(),
    false,
  )

  assert.deepEqual(
    harness.actions.map(action => action.type),
    [
      AUTH_ACTIONS.LOGIN_STARTED,
      AUTH_ACTIONS.LOGIN_FAILED,
    ],
  )
}

test('login operation rejects missing first name', async () => {
  const user = { ...publicUser }

  delete user.first_name

  await assertRejectedIdentityLogin(user)
})

test('login operation rejects missing last name', async () => {
  const user = { ...publicUser }

  delete user.last_name

  await assertRejectedIdentityLogin(user)
})

test('login operation rejects malformed first names', async () => {
  for (const first_name of [
    undefined,
    '',
    ' Sita',
    123,
    'E\u0301lodie',
    'Si\u0000ta',
    'A'.repeat(101),
  ]) {
    await assertRejectedIdentityLogin({
      ...publicUser,
      first_name,
    })
  }
})

test('login operation rejects malformed last names', async () => {
  for (const last_name of [
    undefined,
    '',
    'Rao ',
    {},
    'Garc\u0069\u0301a',
    'Ra\u200Bo',
    'A\uD800',
  ]) {
    await assertRejectedIdentityLogin({
      ...publicUser,
      last_name,
    })
  }
})

test('login operation excludes sensitive identity fields', async () => {
  const user = {
    ...publicUser,
    password_hash: 'dummy-sensitive-hash',
    token_version: 1,
    unexpected: true,
  }

  const harness = createHarness(
    async () => identityLoginResponse(user),
  )

  const result = await harness.service.login(
    'user@example.com',
    'test-password',
  )

  assert.deepEqual(result, publicUser)
  assert.deepEqual(harness.getState().user, publicUser)

  const successAction = harness.actions.find(
    action =>
      action.type === AUTH_ACTIONS.LOGIN_SUCCEEDED,
  )

  assert.ok(successAction)
  assert.deepEqual(successAction.data.user, publicUser)

  for (const field of [
    'password_hash',
    'token_version',
    'unexpected',
  ]) {
    assert.equal(Object.hasOwn(result, field), false)

    assert.equal(
      Object.hasOwn(successAction.data.user, field),
      false,
    )
  }
})

test('login identity is isolated from API response mutation', async () => {
  const user = { ...publicUser }

  const harness = createHarness(
    async () => identityLoginResponse(user),
  )

  const result = await harness.service.login(
    'user@example.com',
    'test-password',
  )

  user.first_name = 'Changed'
  user.last_name = 'Identity'

  assert.equal(result.first_name, 'Sita')
  assert.equal(result.last_name, 'Rao')

  assert.deepEqual(harness.getState().user, publicUser)
  assert.equal(Object.isFrozen(result), true)
})

test('outdated login cannot overwrite current names', async () => {
  const first = deferred()

  let calls = 0

  const harness = createHarness(() => {
    calls += 1

    return calls === 1
      ? first.promise
      : successfulLogin()
  })

  const oldLogin = harness.service.login(
    'old@example.com',
    'test-password',
  )

  const rejection = assert.rejects(
    oldLogin,
    {
      code: 'REQUEST_CANCELLED',
    },
  )

  await harness.service.login(
    'user@example.com',
    'test-password',
  )

  const currentState = harness.getState()

  first.resolve(
    identityLoginResponse({
      ...publicUser,
      user_id: '2',
      first_name: 'Old',
      last_name: 'Identity',
      email: 'old@example.com',
    }),
  )

  await rejection

  assert.equal(harness.getState(), currentState)
  assert.equal(currentState.user.first_name, 'Sita')
  assert.equal(currentState.user.last_name, 'Rao')
})

test('replacement login isolates different account names', async () => {
  const pending = deferred()

  let calls = 0

  const harness = createHarness(() => {
    calls += 1

    return calls === 1
      ? successfulLogin()
      : pending.promise
  })

  const previousUser = await harness.service.login(
    'user@example.com',
    'test-password',
  )

  const replacement = harness.service.login(
    'another@example.com',
    'test-password',
  )

  assert.equal(harness.getState().user, null)
  assert.equal(harness.getState().accessToken, null)

  const nextUser = {
    ...publicUser,
    user_id: '2',
    first_name: 'Ananya',
    last_name: null,
    email: 'another@example.com',
    role_code: 'citizen',
  }

  pending.resolve({
    data: {
      ...validData,
      access_token: 'new.payload.signature',
      user: nextUser,
    },
  })

  const result = await replacement

  assert.deepEqual(result, nextUser)
  assert.deepEqual(harness.getState().user, nextUser)

  assert.equal(
    harness.getState().accessToken,
    'new.payload.signature',
  )

  assert.equal(previousUser.first_name, 'Sita')
  assert.equal(previousUser.last_name, 'Rao')
})
