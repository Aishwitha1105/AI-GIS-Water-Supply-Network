
import test from 'node:test'
import assert from 'node:assert/strict'

import {
  createAuthLifecycle,
} from '../src/features/auth/authLifecycle.js'

import {
  AUTH_STATUS,
  authReducer,
  createInitialAuthState,
  isAuthenticated,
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

function successfulRequest() {
  return Promise.resolve(validResponse)
}

function createHarness({
  loginImplementation = successfulLogin,
  requestImplementation = successfulRequest,
} = {}) {
  let state = createInitialAuthState()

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
      state = authReducer(state, action)
    },
  })

  return {
    lifecycle,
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

test('rejects invalid authentication state reader', () => {
  assert.throws(
    () => createAuthLifecycle({
      getState: null,
      dispatch() {},
    }),
    /state reader/,
  )
})

test('rejects invalid authentication dispatcher', () => {
  assert.throws(
    () => createAuthLifecycle({
      getState: createInitialAuthState,
      dispatch: null,
    }),
    /dispatcher/,
  )
})

test('rejects invalid authentication API', () => {
  assert.throws(
    () => createAuthLifecycle({
      authApi: {},
      apiClient: {
        request: successfulRequest,
      },
      getState: createInitialAuthState,
      dispatch() {},
    }),
    /authentication API/,
  )
})

test('rejects invalid protected API client', () => {
  assert.throws(
    () => createAuthLifecycle({
      authApi: {
        login: successfulLogin,
      },
      apiClient: {},
      getState: createInitialAuthState,
      dispatch() {},
    }),
    /API client/,
  )
})

test('lifecycle interface is immutable', () => {
  const harness = createHarness()

  assert.equal(
    Object.isFrozen(harness.lifecycle),
    true,
  )
})

test('lifecycle creation sends no API requests', () => {
  const harness = createHarness()

  assert.equal(harness.loginCalls.length, 0)
  assert.equal(harness.requestCalls.length, 0)
})

test('initial lifecycle status is unauthenticated', () => {
  const harness = createHarness()

  assert.deepEqual(
    harness.lifecycle.getStatus(),
    {
      status: AUTH_STATUS.UNAUTHENTICATED,
      isAuthenticating: false,
      pendingLogin: false,
      pendingProtectedRequests: 0,
    },
  )
})

test('lifecycle status does not expose session secrets', async () => {
  const harness = createHarness()

  await harness.login()

  const status = harness.lifecycle.getStatus()

  assert.equal(Object.isFrozen(status), true)

  assert.equal(
    Object.hasOwn(status, 'accessToken'),
    false,
  )

  assert.equal(
    Object.hasOwn(status, 'password'),
    false,
  )

  assert.equal(
    Object.hasOwn(status, 'user'),
    false,
  )
})

test('unauthenticated protected request is rejected', async () => {
  const harness = createHarness()

  await assert.rejects(
    harness.lifecycle.request('/network'),
    {
      code: 'AUTHENTICATION_REQUIRED',
    },
  )

  assert.equal(harness.requestCalls.length, 0)
})

test('login establishes authenticated session', async () => {
  const harness = createHarness()

  const user = await harness.login()

  assert.deepEqual(user, publicUser)

  assert.equal(
    isAuthenticated(harness.getState()),
    true,
  )

  assert.equal(
    harness.lifecycle.getStatus().pendingLogin,
    false,
  )
})

test('authenticated request uses current session token', async () => {
  const harness = createHarness()

  await harness.login()

  const response =
    await harness.lifecycle.request('/network')

  assert.equal(response, validResponse)

  assert.equal(
    harness.requestCalls[0].options.token,
    validData.access_token,
  )
})

test('pending login is reported correctly', async () => {
  const pending = deferred()

  const harness = createHarness({
    loginImplementation: () => pending.promise,
  })

  const login = harness.login()

  assert.deepEqual(
    harness.lifecycle.getStatus(),
    {
      status: AUTH_STATUS.AUTHENTICATING,
      isAuthenticating: true,
      pendingLogin: true,
      pendingProtectedRequests: 0,
    },
  )

  pending.resolve({
    data: validData,
  })

  await login
})

test('pending protected request is reported correctly', async () => {
  const pending = deferred()

  const harness = createHarness({
    requestImplementation: () => pending.promise,
  })

  await harness.login()

  const request =
    harness.lifecycle.request('/network')

  assert.equal(
    harness.lifecycle.getStatus()
      .pendingProtectedRequests,
    1,
  )

  pending.resolve(validResponse)

  await request

  assert.equal(
    harness.lifecycle.getStatus()
      .pendingProtectedRequests,
    0,
  )
})

test('logout clears authenticated session', async () => {
  const harness = createHarness()

  await harness.login()

  harness.lifecycle.logout()

  assert.deepEqual(
    harness.getState(),
    createInitialAuthState(),
  )
})

test('logout cancels pending login', async () => {
  const pending = deferred()

  const harness = createHarness({
    loginImplementation: () => pending.promise,
  })

  const login = harness.login()

  const rejection = assert.rejects(
    login,
    {
      code: 'REQUEST_CANCELLED',
    },
  )

  harness.lifecycle.logout()

  assert.equal(
    harness.loginCalls[0].options.signal.aborted,
    true,
  )

  assert.equal(
    harness.lifecycle.getStatus().pendingLogin,
    false,
  )

  pending.resolve({
    data: validData,
  })

  await rejection

  assert.deepEqual(
    harness.getState(),
    createInitialAuthState(),
  )
})

test('logout automatically cancels protected request', async () => {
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

  assert.equal(
    harness.requestCalls[0].options.signal.aborted,
    true,
  )

  assert.equal(
    harness.lifecycle.getStatus()
      .pendingProtectedRequests,
    0,
  )

  pending.resolve(validResponse)

  await rejection
})

test('logout cancels all concurrent protected requests', async () => {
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
      code: 'REQUEST_CANCELLED',
    },
  )

  const secondRejection = assert.rejects(
    secondRequest,
    {
      code: 'REQUEST_CANCELLED',
    },
  )

  harness.lifecycle.logout()

  for (const call of harness.requestCalls) {
    assert.equal(call.options.signal.aborted, true)
  }

  assert.equal(
    harness.lifecycle.getStatus()
      .pendingProtectedRequests,
    0,
  )

  first.resolve(validResponse)
  second.resolve(validResponse)

  await Promise.all([
    firstRejection,
    secondRejection,
  ])
})

test('logout clears state before protected abort event', async () => {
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

  let observedStatus

  harness.requestCalls[0].options.signal
    .addEventListener('abort', () => {
      observedStatus = harness.getState().status
    })

  harness.lifecycle.logout()

  assert.equal(
    observedStatus,
    AUTH_STATUS.UNAUTHENTICATED,
  )

  pending.resolve(validResponse)

  await rejection
})

test('new login cancels previous protected requests', async () => {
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

  const previousId =
    harness.getState().requestId

  await harness.login()

  assert.equal(
    harness.requestCalls[0].options.signal.aborted,
    true,
  )

  assert.notEqual(
    harness.getState().requestId,
    previousId,
  )

  pending.resolve(validResponse)

  await rejection
})

test('new login removes old session before protected abort event', async () => {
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

  let observedStatus
  let observedToken

  harness.requestCalls[0].options.signal
    .addEventListener('abort', () => {
      observedStatus = harness.getState().status
      observedToken = harness.getState().accessToken
    })

  await harness.login()

  assert.equal(
    observedStatus,
    AUTH_STATUS.AUTHENTICATING,
  )

  assert.equal(observedToken, null)

  pending.resolve(validResponse)

  await rejection
})

test('failed replacement login leaves old requests cancelled', async () => {
  const pending = deferred()

  let loginCount = 0

  const failure = new ApiError(
    'Invalid credentials',
    {
      status: 401,
      code: 'INVALID_CREDENTIALS',
    },
  )

  const harness = createHarness({
    loginImplementation() {
      loginCount += 1

      return loginCount === 1
        ? successfulLogin()
        : Promise.reject(failure)
    },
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

  await assert.rejects(
    harness.login(),
    error => error === failure,
  )

  assert.equal(
    harness.requestCalls[0].options.signal.aborted,
    true,
  )

  assert.deepEqual(
    harness.getState(),
    createInitialAuthState(),
  )

  pending.resolve(validResponse)

  await rejection
})

test('fresh login allows protected requests after logout', async () => {
  const harness = createHarness()

  await harness.login()

  harness.lifecycle.logout()

  await harness.login()

  assert.equal(
    await harness.lifecycle.request('/network'),
    validResponse,
  )
})

test('repeated logout remains safe', async () => {
  const harness = createHarness()

  await harness.login()

  harness.lifecycle.logout()
  harness.lifecycle.logout()
  harness.lifecycle.logout()

  assert.deepEqual(
    harness.getState(),
    createInitialAuthState(),
  )

  assert.equal(
    harness.lifecycle.getStatus()
      .pendingProtectedRequests,
    0,
  )
})

test('manual cancellation preserves authenticated session', async () => {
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

  harness.lifecycle.cancelPendingRequests()

  assert.equal(
    isAuthenticated(harness.getState()),
    true,
  )

  assert.equal(
    harness.requestCalls[0].options.signal.aborted,
    true,
  )

  pending.resolve(validResponse)

  await rejection
})

test('manual cancellation does not cancel pending login', async () => {
  const pending = deferred()

  const harness = createHarness({
    loginImplementation: () => pending.promise,
  })

  const login = harness.login()

  harness.lifecycle.cancelPendingRequests()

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

test('independent lifecycles do not share sessions', async () => {
  const first = createHarness()
  const second = createHarness()

  await first.login()
  await second.login()

  first.lifecycle.logout()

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

test('protected abort callback cannot start reentrant request', async () => {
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

  let reentrantRejection

  harness.requestCalls[0].options.signal
    .addEventListener('abort', () => {
      reentrantRejection = assert.rejects(
        harness.lifecycle.request('/network'),
        {
          code: 'AUTH_TRANSITION_IN_PROGRESS',
        },
      )
    })

  harness.lifecycle.cancelPendingRequests()

  await reentrantRejection

  assert.equal(harness.requestCalls.length, 1)

  pending.resolve(validResponse)

  await rejection
})

test('protected abort callback cannot start reentrant login', async () => {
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

  let reentrantRejection

  harness.requestCalls[0].options.signal
    .addEventListener('abort', () => {
      reentrantRejection = assert.rejects(
        harness.login(),
        {
          code: 'AUTH_TRANSITION_IN_PROGRESS',
        },
      )
    })

  harness.lifecycle.logout()

  await reentrantRejection

  assert.equal(harness.loginCalls.length, 1)

  pending.resolve(validResponse)

  await rejection
})

test('protected abort callback cannot start reentrant logout', async () => {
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

  let observedError

  harness.requestCalls[0].options.signal
    .addEventListener('abort', () => {
      try {
        harness.lifecycle.logout()
      } catch (error) {
        observedError = error
      }
    })

  harness.lifecycle.cancelPendingRequests()

  assert.equal(
    observedError?.code,
    'AUTH_TRANSITION_IN_PROGRESS',
  )

  assert.equal(
    isAuthenticated(harness.getState()),
    true,
  )

  pending.resolve(validResponse)

  await rejection
})

test('new login can replace an asynchronously pending login', async () => {
  const pending = deferred()

  let loginCount = 0

  const harness = createHarness({
    loginImplementation() {
      loginCount += 1

      return loginCount === 1
        ? pending.promise
        : successfulLogin()
    },
  })

  const firstLogin = harness.login()

  const rejection = assert.rejects(
    firstLogin,
    {
      code: 'REQUEST_CANCELLED',
    },
  )

  await harness.login()

  assert.equal(
    harness.loginCalls[0].options.signal.aborted,
    true,
  )

  const currentState = harness.getState()

  pending.resolve({
    data: validData,
  })

  await rejection

  assert.equal(
    harness.getState(),
    currentState,
  )
})
