
import test from 'node:test'
import assert from 'node:assert/strict'

import {
  createLogoutOperation,
} from '../src/features/auth/logoutOperation.js'

import {
  createLoginOperation,
} from '../src/features/auth/loginOperation.js'

import {
  createAuthOperations,
} from '../src/features/auth/authOperations.js'

import {
  AUTH_ACTIONS,
  AUTH_STATUS,
  authReducer,
  createInitialAuthState,
  isAuthenticated,
  hasRole,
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

function successfulLogin() {
  return Promise.resolve({
    data: validData,
  })
}

function createHarness(
  loginImplementation = successfulLogin,
) {
  const operations = createAuthOperations()

  const actions = []

  let state = createInitialAuthState()

  function dispatch(action) {
    actions.push(action)

    state = authReducer(state, action)
  }

  const loginService = createLoginOperation({
    authApi: {
      login: loginImplementation,
    },
    operations,
    dispatch,
  })

  const logoutService = createLogoutOperation({
    operations,
    dispatch,
  })

  return {
    operations,
    actions,
    login: loginService.login,
    logout: logoutService.logout,
    getState() {
      return state
    },
  }
}

function assertCleared(state) {
  assert.equal(
    state.status,
    AUTH_STATUS.UNAUTHENTICATED,
  )

  assert.equal(state.user, null)
  assert.equal(state.accessToken, null)
  assert.equal(state.requestId, null)

  assert.equal(
    isAuthenticated(state),
    false,
  )
}

test('rejects missing operation manager', () => {
  assert.throws(
    () => createLogoutOperation({
      dispatch() {},
    }),
    /operation manager/,
  )
})

test('rejects invalid operation manager', () => {
  assert.throws(
    () => createLogoutOperation({
      operations: {},
      dispatch() {},
    }),
    /operation manager/,
  )
})

test('rejects invalid dispatcher', () => {
  assert.throws(
    () => createLogoutOperation({
      operations: createAuthOperations(),
      dispatch: null,
    }),
    /dispatcher/,
  )
})

test('logout service interface is immutable', () => {
  const service = createLogoutOperation({
    operations: createAuthOperations(),
    dispatch() {},
  })

  assert.equal(
    Object.isFrozen(service),
    true,
  )
})

test('creating logout service has no side effects', () => {
  let cancellations = 0
  let dispatches = 0

  createLogoutOperation({
    operations: {
      cancel() {
        cancellations += 1
      },
    },
    dispatch() {
      dispatches += 1
    },
  })

  assert.equal(cancellations, 0)
  assert.equal(dispatches, 0)
})

test('logout cancels operation before dispatch', () => {
  const events = []

  const service = createLogoutOperation({
    operations: {
      cancel() {
        events.push('cancel')
      },
    },
    dispatch(action) {
      events.push(action.type)
    },
  })

  service.logout()

  assert.deepEqual(
    events,
    [
      'cancel',
      AUTH_ACTIONS.LOGOUT,
    ],
  )
})

test('logout clears authenticated session', async () => {
  const harness = createHarness()

  await harness.login(
    'user@example.com',
    'test-password',
  )

  assert.equal(
    isAuthenticated(harness.getState()),
    true,
  )

  harness.logout()

  assertCleared(harness.getState())
})

test('logout removes role access', async () => {
  const harness = createHarness()

  await harness.login(
    'user@example.com',
    'test-password',
  )

  assert.equal(
    hasRole(harness.getState(), 'admin'),
    true,
  )

  harness.logout()

  assert.equal(
    hasRole(harness.getState(), 'admin'),
    false,
  )
})

test('logout while unauthenticated is safe', () => {
  const harness = createHarness()

  assert.doesNotThrow(() => {
    harness.logout()
  })

  assertCleared(harness.getState())
})

test('repeated logout is safe', async () => {
  const harness = createHarness()

  await harness.login(
    'user@example.com',
    'test-password',
  )

  harness.logout()
  harness.logout()
  harness.logout()

  assertCleared(harness.getState())

  assert.equal(
    harness.operations.hasPendingOperation(),
    false,
  )
})

test('logout dispatches only the logout action', () => {
  const harness = createHarness()

  harness.logout()

  assert.deepEqual(
    harness.actions,
    [
      {
        type: AUTH_ACTIONS.LOGOUT,
      },
    ],
  )
})

test('logout cancels pending login signal', async () => {
  const pending = deferred()

  let loginSignal

  const harness = createHarness(
    (email, password, { signal }) => {
      loginSignal = signal

      return pending.promise
    },
  )

  const login = harness.login(
    'user@example.com',
    'test-password',
  )

  const rejection = assert.rejects(
    login,
    {
      code: 'REQUEST_CANCELLED',
    },
  )

  assert.equal(loginSignal.aborted, false)

  harness.logout()

  assert.equal(loginSignal.aborted, true)

  assert.equal(
    harness.operations.hasPendingOperation(),
    false,
  )

  assertCleared(harness.getState())

  pending.resolve({
    data: validData,
  })

  await rejection
})

test('late login success cannot restore logged out session', async () => {
  const pending = deferred()

  const harness = createHarness(
    () => pending.promise,
  )

  const login = harness.login(
    'user@example.com',
    'test-password',
  )

  const rejection = assert.rejects(
    login,
    {
      code: 'REQUEST_CANCELLED',
    },
  )

  harness.logout()

  const clearedState = harness.getState()

  pending.resolve({
    data: validData,
  })

  await rejection

  assert.equal(
    harness.getState(),
    clearedState,
  )

  assertCleared(harness.getState())

  assert.deepEqual(
    harness.actions.map(action => action.type),
    [
      AUTH_ACTIONS.LOGIN_STARTED,
      AUTH_ACTIONS.LOGOUT,
    ],
  )
})

test('late login failure cannot modify logged out session', async () => {
  const pending = deferred()

  const harness = createHarness(
    () => pending.promise,
  )

  const login = harness.login(
    'user@example.com',
    'test-password',
  )

  const rejection = assert.rejects(
    login,
    {
      code: 'REQUEST_CANCELLED',
    },
  )

  harness.logout()

  const clearedState = harness.getState()

  pending.reject(
    new ApiError('Delayed login failure'),
  )

  await rejection

  assert.equal(
    harness.getState(),
    clearedState,
  )

  assertCleared(harness.getState())
})

test('fresh login succeeds after logout', async () => {
  const harness = createHarness()

  await harness.login(
    'user@example.com',
    'test-password',
  )

  const firstRequestId =
    harness.getState().requestId

  harness.logout()

  await harness.login(
    'user@example.com',
    'test-password',
  )

  assert.equal(
    isAuthenticated(harness.getState()),
    true,
  )

  assert.notEqual(
    harness.getState().requestId,
    firstRequestId,
  )
})

test('old login success cannot replace fresh session after logout', async () => {
  const pending = deferred()

  let calls = 0

  const harness = createHarness(() => {
    calls += 1

    return calls === 1
      ? pending.promise
      : successfulLogin()
  })

  const firstLogin = harness.login(
    'old@example.com',
    'test-password',
  )

  const rejection = assert.rejects(
    firstLogin,
    {
      code: 'REQUEST_CANCELLED',
    },
  )

  harness.logout()

  await harness.login(
    'user@example.com',
    'test-password',
  )

  const currentState = harness.getState()

  pending.resolve({
    data: {
      ...validData,
      user: {
        ...publicUser,
        user_id: '2',
        email: 'old@example.com',
      },
    },
  })

  await rejection

  assert.equal(
    harness.getState(),
    currentState,
  )

  assert.equal(
    harness.getState().user.user_id,
    '1',
  )
})

test('old login failure cannot clear fresh session after logout', async () => {
  const pending = deferred()

  let calls = 0

  const harness = createHarness(() => {
    calls += 1

    return calls === 1
      ? pending.promise
      : successfulLogin()
  })

  const firstLogin = harness.login(
    'old@example.com',
    'test-password',
  )

  const rejection = assert.rejects(
    firstLogin,
    {
      code: 'REQUEST_CANCELLED',
    },
  )

  harness.logout()

  await harness.login(
    'user@example.com',
    'test-password',
  )

  const currentState = harness.getState()

  pending.reject(
    new ApiError('Outdated login failure'),
  )

  await rejection

  assert.equal(
    harness.getState(),
    currentState,
  )

  assert.equal(
    isAuthenticated(harness.getState()),
    true,
  )
})

test('logout does not initiate an authentication API request', () => {
  let calls = 0

  const harness = createHarness(() => {
    calls += 1

    return successfulLogin()
  })

  harness.logout()

  assert.equal(calls, 0)
})

/*
 * Logout public identity tests
 */

test('logout removes complete public identity', async () => {
  const harness = createHarness()

  await harness.login(
    'user@example.com',
    'test-password',
  )

  assert.deepEqual(
    harness.getState().user,
    publicUser,
  )

  harness.logout()

  assertCleared(harness.getState())

  assert.deepEqual(
    harness.getState(),
    createInitialAuthState(),
  )

  assert.equal(
    hasRole(harness.getState(), 'admin'),
    false,
  )
})

test('repeated logout cannot restore identity', async () => {
  const harness = createHarness()

  await harness.login(
    'user@example.com',
    'test-password',
  )

  for (let i = 0; i < 3; i += 1) {
    harness.logout()

    assertCleared(harness.getState())

    assert.equal(
      harness.operations.hasPendingOperation(),
      false,
    )
  }
})

test('logout clears legacy nullable identity', async () => {
  const user = {
    ...publicUser,
    first_name: null,
    last_name: null,
  }

  const harness = createHarness(
    async () => ({
      data: {
        ...validData,
        user,
      },
    }),
  )

  await harness.login(
    'user@example.com',
    'test-password',
  )

  assert.deepEqual(
    harness.getState().user,
    user,
  )

  harness.logout()

  assertCleared(harness.getState())
})

test('late login cannot restore names after logout', async () => {
  const pending = deferred()

  const harness = createHarness(
    () => pending.promise,
  )

  const login = harness.login(
    'user@example.com',
    'test-password',
  )

  const rejection = assert.rejects(
    login,
    {
      code: 'REQUEST_CANCELLED',
    },
  )

  harness.logout()

  const cleared = harness.getState()

  pending.resolve({
    data: validData,
  })

  await rejection

  assert.equal(harness.getState(), cleared)

  assertCleared(harness.getState())
})

test('new account after logout receives only its own identity', async () => {
  const nextUser = {
    ...publicUser,
    user_id: '2',
    first_name: 'Ananya',
    last_name: null,
    email: 'another@example.com',
    role_code: 'citizen',
  }

  let calls = 0

  const harness = createHarness(async () => {
    calls += 1

    return {
      data: calls === 1
        ? validData
        : {
            ...validData,
            access_token: 'new.payload.signature',
            user: nextUser,
          },
    }
  })

  await harness.login(
    'user@example.com',
    'test-password',
  )

  const previous = harness.getState()

  harness.logout()

  assertCleared(harness.getState())

  await harness.login(
    'another@example.com',
    'test-password',
  )

  const current = harness.getState()

  assert.deepEqual(current.user, nextUser)

  assert.equal(
    hasRole(current, 'admin'),
    false,
  )

  assert.equal(
    hasRole(current, 'citizen'),
    true,
  )

  assert.deepEqual(previous.user, publicUser)
})

test('old login names cannot overwrite fresh identity after logout', async () => {
  const pending = deferred()

  let calls = 0

  const harness = createHarness(() => {
    calls += 1

    return calls === 1
      ? pending.promise
      : successfulLogin()
  })

  const oldLogin = harness.login(
    'old@example.com',
    'test-password',
  )

  const rejection = assert.rejects(
    oldLogin,
    {
      code: 'REQUEST_CANCELLED',
    },
  )

  harness.logout()

  await harness.login(
    'user@example.com',
    'test-password',
  )

  const current = harness.getState()

  pending.resolve({
    data: {
      ...validData,
      user: {
        ...publicUser,
        user_id: '2',
        first_name: 'Old',
        last_name: 'Identity',
        email: 'old@example.com',
      },
    },
  })

  await rejection

  assert.equal(harness.getState(), current)

  assert.deepEqual(
    harness.getState().user,
    publicUser,
  )
})
