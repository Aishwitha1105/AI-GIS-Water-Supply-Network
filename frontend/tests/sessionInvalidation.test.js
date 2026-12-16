
import test from 'node:test'
import assert from 'node:assert/strict'

import {
  createAuthLifecycle,
} from '../src/features/auth/authLifecycle.js'

import {
  createAuthenticatedRequests,
} from '../src/features/auth/authenticatedRequests.js'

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

const validResponse = Object.freeze({
  status: 200,
  data: {
    networks: [],
    count: 0,
  },
  requestId: 'test-request-id',
})

const invalidSessionCodes = [
  'AUTHENTICATION_REQUIRED',
  'INVALID_AUTHORIZATION_HEADER',
  'INVALID_TOKEN',
  'TOKEN_EXPIRED',
  'TOKEN_REVOKED',
  'ACCOUNT_UNAVAILABLE',
]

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

function sessionError(code = 'TOKEN_EXPIRED') {
  return new ApiError(
    'Session is no longer valid',
    {
      status: 401,
      code,
      requestId: 'backend-request-id',
    },
  )
}

function successfulLogin() {
  return Promise.resolve({
    data: validData,
  })
}

function successfulRequest() {
  return Promise.resolve(validResponse)
}

function createHarness({
  loginImplementation = successfulLogin,
  requestImplementation = successfulRequest,
} = {}) {
  let state = createInitialAuthState()

  const actions = []
  const loginCalls = []
  const requestCalls = []

  const lifecycle = createAuthLifecycle({
    authApi: {
      login(email, password, options) {
        loginCalls.push({
          email,
          password,
          options,
        })

        return loginImplementation(
          email,
          password,
          options,
        )
      },
    },

    apiClient: {
      request(endpoint, options) {
        requestCalls.push({
          endpoint,
          options,
        })

        return requestImplementation(
          endpoint,
          options,
        )
      },
    },

    getState() {
      return state
    },

    dispatch(action) {
      actions.push(action)

      state = authReducer(state, action)
    },
  })

  return {
    lifecycle,
    actions,
    loginCalls,
    requestCalls,

    getState() {
      return state
    },

    login() {
      return lifecycle.login(
        'user@example.com',
        'test-password',
      )
    },
  }
}

test('rejects invalid session invalidation handler', () => {
  for (const handler of [
    null,
    {},
    true,
    'invalid',
  ]) {
    assert.throws(
      () => createAuthenticatedRequests({
        apiClient: {
          request: successfulRequest,
        },
        getState: createInitialAuthState,
        onSessionInvalid: handler,
      }),
      /session invalidation handler/,
    )
  }
})

test('session invalidation notification contains no secrets', async () => {
  let state = authReducer(
    createInitialAuthState(),
    {
      type: AUTH_ACTIONS.LOGIN_STARTED,
      requestId: 'auth-1',
    },
  )

  state = authReducer(state, {
    type: AUTH_ACTIONS.LOGIN_SUCCEEDED,
    requestId: 'auth-1',
    data: validData,
  })

  const failure = sessionError()
  const notifications = []

  const service = createAuthenticatedRequests({
    apiClient: {
      request() {
        return Promise.reject(failure)
      },
    },
    getState() {
      return state
    },
    onSessionInvalid(notification) {
      notifications.push(notification)
    },
  })

  await assert.rejects(
    service.request('/network'),
    error => error === failure,
  )

  assert.equal(notifications.length, 1)

  assert.deepEqual(
    notifications[0],
    {
      requestId: 'auth-1',
      code: 'TOKEN_EXPIRED',
    },
  )

  assert.equal(
    Object.isFrozen(notifications[0]),
    true,
  )
})

for (const code of invalidSessionCodes) {
  test(`invalidates current session for ${code}`, async () => {
    const failure = sessionError(code)

    const harness = createHarness({
      requestImplementation: () =>
        Promise.reject(failure),
    })

    await harness.login()

    const requestId =
      harness.getState().requestId

    await assert.rejects(
      harness.lifecycle.request('/network'),
      error => error === failure,
    )

    assert.deepEqual(
      harness.getState(),
      createInitialAuthState(),
    )

    assert.equal(
      hasRole(harness.getState(), 'admin'),
      false,
    )

    assert.deepEqual(
      harness.actions.at(-1),
      {
        type: AUTH_ACTIONS.SESSION_INVALIDATED,
        requestId,
      },
    )

    assert.equal(
      harness.lifecycle.getStatus()
        .pendingProtectedRequests,
      0,
    )

    assert.equal(harness.requestCalls.length, 1)
  })
}

const preservedErrors = [
  [401, 'INVALID_CREDENTIALS'],
  [401, 'UNKNOWN_AUTH_ERROR'],
  [403, 'ACCESS_DENIED'],
  [403, 'TOKEN_EXPIRED'],
  [429, 'RATE_LIMIT_EXCEEDED'],
  [400, 'INVALID_REQUEST'],
  [404, 'NETWORK_NOT_FOUND'],
  [500, 'INTERNAL_SERVER_ERROR'],
  [503, 'DATABASE_TIMEOUT'],
  [0, 'NETWORK_ERROR'],
  [0, 'REQUEST_TIMEOUT'],
  [0, 'REQUEST_CANCELLED'],
]

for (const [status, code] of preservedErrors) {
  test(`preserves session for ${status} ${code}`, async () => {
    const failure = new ApiError(
      'Request failed',
      {
        status,
        code,
      },
    )

    const harness = createHarness({
      requestImplementation: () =>
        Promise.reject(failure),
    })

    await harness.login()

    const previousState = harness.getState()

    await assert.rejects(
      harness.lifecycle.request('/network'),
      error => error === failure,
    )

    assert.equal(
      harness.getState(),
      previousState,
    )

    assert.equal(
      isAuthenticated(harness.getState()),
      true,
    )

    assert.equal(
      harness.actions.filter(
        action =>
          action.type ===
          AUTH_ACTIONS.SESSION_INVALIDATED,
      ).length,
      0,
    )

    assert.equal(harness.requestCalls.length, 1)

    assert.equal(
      harness.lifecycle.getStatus()
        .pendingProtectedRequests,
      0,
    )
  })
}

test('local unauthenticated rejection does not invalidate session', async () => {
  const harness = createHarness()

  await assert.rejects(
    harness.lifecycle.request('/network'),
    {
      code: 'AUTHENTICATION_REQUIRED',
    },
  )

  assert.equal(harness.actions.length, 0)
  assert.equal(harness.requestCalls.length, 0)
})

test('local rejection during pending login preserves login', async () => {
  const pending = deferred()

  const harness = createHarness({
    loginImplementation: () => pending.promise,
  })

  const login = harness.login()

  await assert.rejects(
    harness.lifecycle.request('/network'),
    {
      code: 'AUTHENTICATION_REQUIRED',
    },
  )

  assert.equal(
    harness.getState().status,
    AUTH_STATUS.AUTHENTICATING,
  )

  assert.equal(
    harness.loginCalls[0].options.signal.aborted,
    false,
  )

  pending.resolve({
    data: validData,
  })

  await login

  assert.equal(
    isAuthenticated(harness.getState()),
    true,
  )
})

test('invalid session cancels other pending requests', async () => {
  const first = deferred()
  const second = deferred()

  const failure = sessionError()

  const harness = createHarness({
    requestImplementation(endpoint) {
      return endpoint === '/network'
        ? first.promise
        : second.promise
    },
  })

  await harness.login()

  const firstRequest =
    harness.lifecycle.request('/network')

  const secondRequest =
    harness.lifecycle.request('/auth/me')

  const firstRejection = assert.rejects(
    firstRequest,
    error => error === failure,
  )

  const secondRejection = assert.rejects(
    secondRequest,
    {
      code: 'REQUEST_CANCELLED',
    },
  )

  first.reject(failure)

  await firstRejection

  assert.equal(
    harness.requestCalls[0].options.signal.aborted,
    false,
  )

  assert.equal(
    harness.requestCalls[1].options.signal.aborted,
    true,
  )

  assert.equal(
    harness.lifecycle.getStatus()
      .pendingProtectedRequests,
    0,
  )

  second.resolve(validResponse)

  await secondRejection

  assert.deepEqual(
    harness.getState(),
    createInitialAuthState(),
  )
})

test('session is cleared before other requests are aborted', async () => {
  const first = deferred()
  const second = deferred()

  const harness = createHarness({
    requestImplementation(endpoint) {
      return endpoint === '/network'
        ? first.promise
        : second.promise
    },
  })

  await harness.login()

  const firstRequest =
    harness.lifecycle.request('/network')

  const secondRequest =
    harness.lifecycle.request('/auth/me')

  const firstRejection = assert.rejects(
    firstRequest,
    {
      code: 'TOKEN_EXPIRED',
    },
  )

  const secondRejection = assert.rejects(
    secondRequest,
    {
      code: 'REQUEST_CANCELLED',
    },
  )

  let observedState

  harness.requestCalls[1].options.signal
    .addEventListener('abort', () => {
      observedState = harness.getState()
    })

  first.reject(sessionError())

  await firstRejection

  assert.deepEqual(
    observedState,
    createInitialAuthState(),
  )

  second.resolve(validResponse)

  await secondRejection
})

test('concurrent invalid session errors invalidate only once', async () => {
  const first = deferred()
  const second = deferred()

  const harness = createHarness({
    requestImplementation(endpoint) {
      return endpoint === '/network'
        ? first.promise
        : second.promise
    },
  })

  await harness.login()

  const firstRequest =
    harness.lifecycle.request('/network')

  const secondRequest =
    harness.lifecycle.request('/auth/me')

  const firstRejection = assert.rejects(
    firstRequest,
    {
      code: 'TOKEN_EXPIRED',
    },
  )

  const secondRejection = assert.rejects(
    secondRequest,
    {
      code: 'REQUEST_CANCELLED',
    },
  )

  first.reject(sessionError())
  second.reject(sessionError('TOKEN_REVOKED'))

  await Promise.all([
    firstRejection,
    secondRejection,
  ])

  assert.equal(
    harness.actions.filter(
      action =>
        action.type ===
        AUTH_ACTIONS.SESSION_INVALIDATED,
    ).length,
    1,
  )
})

test('old session error cannot invalidate a newer session', async () => {
  const pending = deferred()

  const harness = createHarness({
    requestImplementation: () => pending.promise,
  })

  await harness.login()

  const oldRequest =
    harness.lifecycle.request('/network')

  const rejection = assert.rejects(
    oldRequest,
    {
      code: 'REQUEST_CANCELLED',
    },
  )

  const previousId =
    harness.getState().requestId

  await harness.login()

  const currentState = harness.getState()

  assert.notEqual(
    currentState.requestId,
    previousId,
  )

  pending.reject(sessionError('TOKEN_REVOKED'))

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

test('old session error cannot cancel replacement login', async () => {
  const pendingRequest = deferred()
  const pendingLogin = deferred()

  let loginCount = 0

  const harness = createHarness({
    loginImplementation() {
      loginCount += 1

      return loginCount === 1
        ? successfulLogin()
        : pendingLogin.promise
    },
    requestImplementation: () =>
      pendingRequest.promise,
  })

  await harness.login()

  const request =
    harness.lifecycle.request('/network')

  const rejection = assert.rejects(
    request,
    {
      code: 'REQUEST_CANCELLED',
    },
  )

  const login = harness.login()

  pendingRequest.reject(sessionError())

  await rejection

  assert.equal(
    harness.getState().status,
    AUTH_STATUS.AUTHENTICATING,
  )

  assert.equal(
    harness.loginCalls[1].options.signal.aborted,
    false,
  )

  pendingLogin.resolve({
    data: validData,
  })

  await login

  assert.equal(
    isAuthenticated(harness.getState()),
    true,
  )
})

test('externally cancelled request cannot invalidate session', async () => {
  const pending = deferred()

  const harness = createHarness({
    requestImplementation: () => pending.promise,
  })

  await harness.login()

  const previousState = harness.getState()

  const controller = new AbortController()

  const request = harness.lifecycle.request(
    '/network',
    {
      signal: controller.signal,
    },
  )

  const rejection = assert.rejects(
    request,
    {
      code: 'REQUEST_CANCELLED',
    },
  )

  controller.abort()

  pending.reject(sessionError())

  await rejection

  assert.equal(
    harness.getState(),
    previousState,
  )
})

test('manually cancelled request cannot invalidate session', async () => {
  const pending = deferred()

  const harness = createHarness({
    requestImplementation: () => pending.promise,
  })

  await harness.login()

  const previousState = harness.getState()

  const request =
    harness.lifecycle.request('/network')

  const rejection = assert.rejects(
    request,
    {
      code: 'REQUEST_CANCELLED',
    },
  )

  harness.lifecycle.cancelPendingRequests()

  pending.reject(sessionError())

  await rejection

  assert.equal(
    harness.getState(),
    previousState,
  )
})

test('late invalid session error after logout is ignored', async () => {
  const pending = deferred()

  const harness = createHarness({
    requestImplementation: () => pending.promise,
  })

  await harness.login()

  const request =
    harness.lifecycle.request('/network')

  const rejection = assert.rejects(
    request,
    {
      code: 'REQUEST_CANCELLED',
    },
  )

  harness.lifecycle.logout()

  pending.reject(sessionError())

  await rejection

  assert.deepEqual(
    harness.getState(),
    createInitialAuthState(),
  )

  assert.equal(
    harness.actions.filter(
      action =>
        action.type ===
        AUTH_ACTIONS.SESSION_INVALIDATED,
    ).length,
    0,
  )
})

test('fresh login succeeds after session invalidation', async () => {
  let requestCount = 0

  const harness = createHarness({
    requestImplementation() {
      requestCount += 1

      return requestCount === 1
        ? Promise.reject(sessionError())
        : successfulRequest()
    },
  })

  await harness.login()

  const previousId =
    harness.getState().requestId

  await assert.rejects(
    harness.lifecycle.request('/network'),
    {
      code: 'TOKEN_EXPIRED',
    },
  )

  await harness.login()

  assert.notEqual(
    harness.getState().requestId,
    previousId,
  )

  assert.equal(
    await harness.lifecycle.request('/network'),
    validResponse,
  )
})

test('protected requests are blocked after invalidation', async () => {
  const harness = createHarness({
    requestImplementation: () =>
      Promise.reject(sessionError()),
  })

  await harness.login()

  await assert.rejects(
    harness.lifecycle.request('/network'),
    {
      code: 'TOKEN_EXPIRED',
    },
  )

  await assert.rejects(
    harness.lifecycle.request('/network'),
    {
      code: 'AUTHENTICATION_REQUIRED',
    },
  )

  assert.equal(harness.requestCalls.length, 1)
})

test('session invalidation blocks reentrant login', async () => {
  const first = deferred()
  const second = deferred()

  const harness = createHarness({
    requestImplementation(endpoint) {
      return endpoint === '/network'
        ? first.promise
        : second.promise
    },
  })

  await harness.login()

  const firstRequest =
    harness.lifecycle.request('/network')

  const secondRequest =
    harness.lifecycle.request('/auth/me')

  const firstRejection = assert.rejects(
    firstRequest,
    {
      code: 'TOKEN_EXPIRED',
    },
  )

  const secondRejection = assert.rejects(
    secondRequest,
    {
      code: 'REQUEST_CANCELLED',
    },
  )

  let reentrantRejection

  harness.requestCalls[1].options.signal
    .addEventListener('abort', () => {
      reentrantRejection = assert.rejects(
        harness.login(),
        {
          code: 'AUTH_TRANSITION_IN_PROGRESS',
        },
      )
    })

  first.reject(sessionError())

  await firstRejection
  await reentrantRejection

  assert.equal(harness.loginCalls.length, 1)

  second.resolve(validResponse)

  await secondRejection
})

test('session invalidation remains isolated between lifecycles', async () => {
  const first = createHarness({
    requestImplementation: () =>
      Promise.reject(sessionError()),
  })

  const second = createHarness()

  await first.login()
  await second.login()

  await assert.rejects(
    first.lifecycle.request('/network'),
    {
      code: 'TOKEN_EXPIRED',
    },
  )

  assert.equal(
    isAuthenticated(first.getState()),
    false,
  )

  assert.equal(
    isAuthenticated(second.getState()),
    true,
  )

  assert.equal(
    await second.lifecycle.request('/network'),
    validResponse,
  )
})

/*
 * Session invalidation public identity tests
 */

for (const code of invalidSessionCodes) {
  test(`clears public identity for ${code}`, async () => {
    const failure = sessionError(code)

    const harness = createHarness({
      requestImplementation: () =>
        Promise.reject(failure),
    })

    await harness.login()

    assert.deepEqual(
      harness.getState().user,
      publicUser,
    )

    await assert.rejects(
      harness.lifecycle.request('/network'),
      error => error === failure,
    )

    const state = harness.getState()

    assert.equal(state.user, null)
    assert.equal(state.accessToken, null)
    assert.equal(state.requestId, null)

    assert.deepEqual(
      state,
      createInitialAuthState(),
    )

    assert.equal(
      hasRole(state, 'admin'),
      false,
    )

    assert.equal(
      harness.lifecycle.getStatus()
        .pendingProtectedRequests,
      0,
    )
  })
}

test('non-invalidating errors preserve complete identity', async () => {
  for (const [status, code] of preservedErrors) {
    const failure = new ApiError(
      'Request failed',
      {
        status,
        code,
      },
    )

    const harness = createHarness({
      requestImplementation: () =>
        Promise.reject(failure),
    })

    await harness.login()

    const previous = harness.getState()

    assert.deepEqual(previous.user, publicUser)

    await assert.rejects(
      harness.lifecycle.request('/network'),
      error => error === failure,
    )

    assert.equal(
      harness.getState(),
      previous,
    )

    assert.deepEqual(
      harness.getState().user,
      publicUser,
    )

    assert.equal(
      isAuthenticated(harness.getState()),
      true,
    )
  }
})

test('fresh account after invalidation receives separate identity', async () => {
  const nextUser = {
    ...publicUser,
    user_id: '2',
    first_name: 'Ananya',
    last_name: null,
    email: 'another@example.com',
    role_code: 'citizen',
  }

  let loginCount = 0

  const harness = createHarness({
    async loginImplementation() {
      loginCount += 1

      return {
        data: loginCount === 1
          ? validData
          : {
              ...validData,
              access_token: 'new.payload.signature',
              user: nextUser,
            },
      }
    },

    requestImplementation: () =>
      Promise.reject(
        sessionError('TOKEN_REVOKED'),
      ),
  })

  await harness.login()

  const previous = harness.getState()

  await assert.rejects(
    harness.lifecycle.request('/network'),
    {
      code: 'TOKEN_REVOKED',
    },
  )

  assert.deepEqual(
    harness.getState(),
    createInitialAuthState(),
  )

  await harness.lifecycle.login(
    'another@example.com',
    'test-password',
  )

  const current = harness.getState()

  assert.deepEqual(current.user, nextUser)

  assert.notEqual(
    current.requestId,
    previous.requestId,
  )

  assert.equal(hasRole(current, 'admin'), false)
  assert.equal(hasRole(current, 'citizen'), true)

  assert.deepEqual(previous.user, publicUser)
})

test('outdated session error preserves new account names', async () => {
  const pending = deferred()

  const nextUser = {
    ...publicUser,
    user_id: '2',
    first_name: 'Ananya',
    last_name: 'Sharma',
    email: 'another@example.com',
    role_code: 'citizen',
  }

  let loginCount = 0

  const harness = createHarness({
    async loginImplementation() {
      loginCount += 1

      return {
        data: loginCount === 1
          ? validData
          : {
              ...validData,
              access_token: 'new.payload.signature',
              user: nextUser,
            },
      }
    },

    requestImplementation: () =>
      pending.promise,
  })

  await harness.login()

  const request =
    harness.lifecycle.request('/network')

  const rejection = assert.rejects(
    request,
    {
      code: 'REQUEST_CANCELLED',
    },
  )

  await harness.lifecycle.login(
    'another@example.com',
    'test-password',
  )

  const current = harness.getState()

  pending.reject(
    sessionError('TOKEN_REVOKED'),
  )

  await rejection

  assert.equal(harness.getState(), current)

  assert.deepEqual(
    harness.getState().user,
    nextUser,
  )

  assert.equal(
    isAuthenticated(harness.getState()),
    true,
  )
})

test('cancelled profile response cannot restore invalidated identity', async () => {
  const pending = deferred()

  const harness = createHarness({
    requestImplementation(endpoint) {
      if (endpoint === '/auth/me') {
        return pending.promise
      }

      return Promise.reject(
        sessionError('TOKEN_EXPIRED'),
      )
    },
  })

  await harness.login()

  const profileRequest =
    harness.lifecycle.request('/auth/me')

  const rejection = assert.rejects(
    profileRequest,
    {
      code: 'REQUEST_CANCELLED',
    },
  )

  await assert.rejects(
    harness.lifecycle.request('/network'),
    {
      code: 'TOKEN_EXPIRED',
    },
  )

  const cleared = harness.getState()

  assert.deepEqual(
    cleared,
    createInitialAuthState(),
  )

  pending.resolve({
    status: 200,
    data: {
      user: {
        ...publicUser,
        first_name: 'Outdated',
        last_name: 'Identity',
      },
    },
    requestId: 'old-profile-request',
  })

  await rejection

  assert.equal(harness.getState(), cleared)
  assert.equal(harness.getState().user, null)

  assert.equal(
    harness.lifecycle.getStatus()
      .pendingProtectedRequests,
    0,
  )
})
