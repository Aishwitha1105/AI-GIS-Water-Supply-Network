
import test from 'node:test'
import assert from 'node:assert/strict'

import {
  createAuthenticatedRequests,
} from '../src/features/auth/authenticatedRequests.js'

import {
  AUTH_ACTIONS,
  authReducer,
  createInitialAuthState,
} from '../src/features/auth/sessionState.js'

import {
  ApiError,
} from '../src/utils/apiError.js'
import {
  createProtectedRequestManager,
} from '../src/features/auth/protectedRequestManager.js'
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

function successfulRequest() {
  return Promise.resolve(validResponse)
}


function createHarness(
  requestImplementation = successfulRequest,
) {
  const protectedRequests =
    createProtectedRequestManager()

  let state = createInitialAuthState()

  let sequence = 0

  const calls = []

  function dispatch(action) {
    state = authReducer(state, action)
  }

  function beginLogin() {
    sequence += 1

    const requestId = `auth-${sequence}`

    dispatch({
      type: AUTH_ACTIONS.LOGIN_STARTED,
      requestId,
    })

    return requestId
  }

  function login(data = validData) {
    const requestId = beginLogin()

    dispatch({
      type: AUTH_ACTIONS.LOGIN_SUCCEEDED,
      requestId,
      data,
    })
  }

  function logout() {
    dispatch({
      type: AUTH_ACTIONS.LOGOUT,
    })
  }

  const service = createAuthenticatedRequests({
    protectedRequests,
    apiClient: {
      request(endpoint, options) {
        calls.push({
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
  })

  return {
    service,
    protectedRequests,
    calls,
    login,
    logout,
    beginLogin,
    dispatch,
    getState() {
      return state
    },
  }
}


test('rejects missing API client', () => {
  assert.throws(
    () => createAuthenticatedRequests({
      getState: createInitialAuthState,
    }),
    /API client/,
  )
})

test('rejects invalid API client', () => {
  assert.throws(
    () => createAuthenticatedRequests({
      apiClient: {},
      getState: createInitialAuthState,
    }),
    /API client/,
  )
})

test('rejects invalid state reader', () => {
  assert.throws(
    () => createAuthenticatedRequests({
      apiClient: {
        request: successfulRequest,
      },
      getState: null,
    }),
    /state reader/,
  )
})

test('authenticated request service is immutable', () => {
  const harness = createHarness()

  assert.equal(
    Object.isFrozen(harness.service),
    true,
  )
})

test('creating service sends no API request', () => {
  const harness = createHarness()

  assert.equal(harness.calls.length, 0)
})

test('unauthenticated request is rejected locally', async () => {
  const harness = createHarness()

  await assert.rejects(
    harness.service.request('/network'),
    {
      status: 401,
      code: 'AUTHENTICATION_REQUIRED',
    },
  )

  assert.equal(harness.calls.length, 0)
})

test('pending login cannot access protected API', async () => {
  const harness = createHarness()

  harness.beginLogin()

  await assert.rejects(
    harness.service.request('/network'),
    {
      code: 'AUTHENTICATION_REQUIRED',
    },
  )

  assert.equal(harness.calls.length, 0)
})

test('authenticated request attaches current token', async () => {
  const harness = createHarness()

  harness.login()

  await harness.service.request('/network')

  assert.equal(
    harness.calls[0].endpoint,
    '/network',
  )

  assert.equal(
    harness.calls[0].options.token,
    validData.access_token,
  )
})

test('authenticated request preserves API response', async () => {
  const harness = createHarness()

  harness.login()

  const result = await harness.service.request(
    '/network',
  )

  assert.equal(result, validResponse)
})

test('request forwards method body and query', async () => {
  const harness = createHarness()

  harness.login()

  const body = {
    active: true,
  }

  const query = {
    page: 1,
  }

  await harness.service.request(
    '/admin/users/2/status',
    {
      method: 'PATCH',
      body,
      query,
    },
  )

  const options = harness.calls[0].options

  assert.equal(options.method, 'PATCH')
  assert.equal(options.body, body)
  assert.equal(options.query, query)
})


test('request forwards managed cancellation signal', async () => {
  const harness = createHarness()

  harness.login()

  const controller = new AbortController()

  await harness.service.request(
    '/network',
    {
      signal: controller.signal,
    },
  )

  const managedSignal =
    harness.calls[0].options.signal

  assert.equal(
    managedSignal instanceof AbortSignal,
    true,
  )

  assert.notEqual(
    managedSignal,
    controller.signal,
  )

  assert.equal(managedSignal.aborted, false)

  assert.equal(
    harness.protectedRequests.pendingCount(),
    0,
  )
})

test('caller cannot override access token', async () => {
  const harness = createHarness()

  harness.login()

  await assert.rejects(
    harness.service.request(
      '/network',
      {
        token: 'other.test.token',
      },
    ),
    {
      code: 'TOKEN_OVERRIDE_NOT_ALLOWED',
    },
  )

  assert.equal(harness.calls.length, 0)
})

test('invalid request options are rejected', async () => {
  const harness = createHarness()

  harness.login()

  for (const options of [
    null,
    [],
    '',
    123,
    true,
  ]) {
    await assert.rejects(
      harness.service.request(
        '/network',
        options,
      ),
      {
        code: 'INVALID_REQUEST_OPTIONS',
      },
    )
  }

  assert.equal(harness.calls.length, 0)
})

test('already cancelled request never reaches API', async () => {
  const harness = createHarness()

  harness.login()

  const controller = new AbortController()

  controller.abort()

  await assert.rejects(
    harness.service.request(
      '/network',
      {
        signal: controller.signal,
      },
    ),
    {
      code: 'REQUEST_CANCELLED',
    },
  )

  assert.equal(harness.calls.length, 0)
})

test('multiple protected requests can run concurrently', async () => {
  const first = deferred()
  const second = deferred()

  const harness = createHarness(
    endpoint => endpoint === '/network'
      ? first.promise
      : second.promise,
  )

  harness.login()

  const firstRequest = harness.service.request(
    '/network',
  )

  const secondRequest = harness.service.request(
    '/auth/me',
  )

  assert.equal(harness.calls.length, 2)

  first.resolve(validResponse)
  second.resolve(validResponse)

  const results = await Promise.all([
    firstRequest,
    secondRequest,
  ])

  assert.deepEqual(
    results,
    [
      validResponse,
      validResponse,
    ],
  )
})

test('access denied error is preserved', async () => {
  const failure = new ApiError(
    'Access denied',
    {
      status: 403,
      code: 'ACCESS_DENIED',
    },
  )

  const harness = createHarness(
    () => Promise.reject(failure),
  )

  harness.login()

  await assert.rejects(
    harness.service.request('/network'),
    error => error === failure,
  )
})

test('rate limit error is preserved without retry', async () => {
  const failure = new ApiError(
    'Too many requests',
    {
      status: 429,
      code: 'RATE_LIMIT_EXCEEDED',
      retryAfter: '60',
    },
  )

  const harness = createHarness(
    () => Promise.reject(failure),
  )

  harness.login()

  await assert.rejects(
    harness.service.request('/network'),
    error => error === failure,
  )

  assert.equal(harness.calls.length, 1)
})

test('expired token error is preserved', async () => {
  const failure = new ApiError(
    'Token expired',
    {
      status: 401,
      code: 'TOKEN_EXPIRED',
    },
  )

  const harness = createHarness(
    () => Promise.reject(failure),
  )

  harness.login()

  await assert.rejects(
    harness.service.request('/network'),
    error => (
      error === failure &&
      error.isSessionInvalid
    ),
  )
})

test('unexpected errors are converted to safe API errors', async () => {
  const harness = createHarness(
    () => Promise.reject(
      new Error('Internal implementation detail'),
    ),
  )

  harness.login()

  await assert.rejects(
    harness.service.request('/network'),
    error => (
      error instanceof ApiError &&
      error.code === 'AUTHENTICATED_REQUEST_FAILED' &&
      !error.message.includes(
        'Internal implementation detail',
      )
    ),
  )
})

test('late successful response after logout is rejected', async () => {
  const pending = deferred()

  const harness = createHarness(
    () => pending.promise,
  )

  harness.login()

  const request = harness.service.request(
    '/network',
  )

  const rejection = assert.rejects(
    request,
    {
      code: 'REQUEST_CANCELLED',
    },
  )

  harness.logout()

  pending.resolve(validResponse)

  await rejection
})

test('late error after logout is rejected as cancelled', async () => {
  const pending = deferred()

  const harness = createHarness(
    () => pending.promise,
  )

  harness.login()

  const request = harness.service.request(
    '/network',
  )

  const rejection = assert.rejects(
    request,
    {
      code: 'REQUEST_CANCELLED',
    },
  )

  harness.logout()

  pending.reject(
    new ApiError('Old session error'),
  )

  await rejection
})

test('old successful response cannot enter new session', async () => {
  const pending = deferred()

  const harness = createHarness(
    () => pending.promise,
  )

  harness.login()

  const request = harness.service.request(
    '/network',
  )

  const rejection = assert.rejects(
    request,
    {
      code: 'REQUEST_CANCELLED',
    },
  )

  harness.logout()

  harness.login()

  pending.resolve(validResponse)

  await rejection
})

test('old token error cannot affect newer session', async () => {
  const pending = deferred()

  const harness = createHarness(
    () => pending.promise,
  )

  harness.login()

  const request = harness.service.request(
    '/network',
  )

  const rejection = assert.rejects(
    request,
    {
      code: 'REQUEST_CANCELLED',
    },
  )

  harness.login({
    ...validData,
    access_token: 'new.payload.signature',
  })

  pending.reject(
    new ApiError(
      'Token revoked',
      {
        status: 401,
        code: 'TOKEN_REVOKED',
      },
    ),
  )

  await rejection

  assert.equal(
    harness.getState().accessToken,
    'new.payload.signature',
  )
})

test('cancelled signal rejects delayed successful response', async () => {
  const pending = deferred()

  const harness = createHarness(
    () => pending.promise,
  )

  harness.login()

  const controller = new AbortController()

  const request = harness.service.request(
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

  pending.resolve(validResponse)

  await rejection
})

test('valid profile update preserves pending request', async () => {
  const pending = deferred()

  const harness = createHarness(
    () => pending.promise,
  )

  harness.login()

  const request = harness.service.request(
    '/network',
  )

  harness.dispatch({
    type: AUTH_ACTIONS.PROFILE_UPDATED,
    requestId: harness.getState().requestId,
    data: {
      user: {
        ...publicUser,
        email: 'updated@example.com',
      },
    },
  })

  pending.resolve(validResponse)

  assert.equal(
    await request,
    validResponse,
  )
})

test('new login blocks requests from previous session', async () => {
  const pending = deferred()

  const harness = createHarness(
    () => pending.promise,
  )

  harness.login()

  const request = harness.service.request(
    '/network',
  )

  const rejection = assert.rejects(
    request,
    {
      code: 'REQUEST_CANCELLED',
    },
  )

  harness.beginLogin()

  pending.resolve(validResponse)

  await rejection
})

test('invalid protected request manager is rejected', () => {
  assert.throws(
    () => createAuthenticatedRequests({
      apiClient: {
        request: successfulRequest,
      },
      getState: createInitialAuthState,
      protectedRequests: {},
    }),
    /protected request manager/,
  )
})

test('null protected request manager is rejected', () => {
  assert.throws(
    () => createAuthenticatedRequests({
      apiClient: {
        request: successfulRequest,
      },
      getState: createInitialAuthState,
      protectedRequests: null,
    }),
    /protected request manager/,
  )
})

test('default protected request manager supports requests', async () => {
  const harness = createHarness()

  harness.login()

  const service = createAuthenticatedRequests({
    apiClient: {
      request: successfulRequest,
    },
    getState: harness.getState,
  })

  assert.equal(
    await service.request('/network'),
    validResponse,
  )
})

test('invalid cancellation signals are rejected locally', async () => {
  const harness = createHarness()

  harness.login()

  for (const signal of [
    null,
    {},
    true,
    'invalid',
  ]) {
    await assert.rejects(
      harness.service.request(
        '/network',
        { signal },
      ),
      {
        code: 'INVALID_REQUEST_OPTIONS',
      },
    )
  }

  assert.equal(harness.calls.length, 0)

  assert.equal(
    harness.protectedRequests.pendingCount(),
    0,
  )
})

test('unauthenticated requests are not tracked', async () => {
  const harness = createHarness()

  await assert.rejects(
    harness.service.request('/network'),
    {
      code: 'AUTHENTICATION_REQUIRED',
    },
  )

  assert.equal(
    harness.protectedRequests.pendingCount(),
    0,
  )
})

test('pending authenticated request is tracked', async () => {
  const pending = deferred()

  const harness = createHarness(
    () => pending.promise,
  )

  harness.login()

  const request =
    harness.service.request('/network')

  assert.equal(
    harness.protectedRequests.pendingCount(),
    1,
  )

  pending.resolve(validResponse)

  await request

  assert.equal(
    harness.protectedRequests.pendingCount(),
    0,
  )
})

test('successful request releases manager entry', async () => {
  const harness = createHarness()

  harness.login()

  await harness.service.request('/network')

  assert.equal(
    harness.protectedRequests.pendingCount(),
    0,
  )

  assert.equal(
    harness.calls[0].options.signal.aborted,
    false,
  )
})

test('failed request releases manager entry', async () => {
  const failure = new ApiError(
    'Request failed',
    {
      status: 403,
      code: 'ACCESS_DENIED',
    },
  )

  const harness = createHarness(
    () => Promise.reject(failure),
  )

  harness.login()

  await assert.rejects(
    harness.service.request('/network'),
    error => error === failure,
  )

  assert.equal(
    harness.protectedRequests.pendingCount(),
    0,
  )
})

test('unexpected failure releases manager entry', async () => {
  const harness = createHarness(
    () => Promise.reject(
      new Error('Internal failure'),
    ),
  )

  harness.login()

  await assert.rejects(
    harness.service.request('/network'),
    {
      code: 'AUTHENTICATED_REQUEST_FAILED',
    },
  )

  assert.equal(
    harness.protectedRequests.pendingCount(),
    0,
  )
})

test('synchronous API failure releases manager entry', async () => {
  const harness = createHarness(() => {
    throw new Error('Synchronous failure')
  })

  harness.login()

  await assert.rejects(
    harness.service.request('/network'),
    {
      code: 'AUTHENTICATED_REQUEST_FAILED',
    },
  )

  assert.equal(
    harness.protectedRequests.pendingCount(),
    0,
  )
})

test('concurrent requests have independent manager entries', async () => {
  const first = deferred()
  const second = deferred()

  const harness = createHarness(
    endpoint => endpoint === '/network'
      ? first.promise
      : second.promise,
  )

  harness.login()

  const firstRequest =
    harness.service.request('/network')

  const secondRequest =
    harness.service.request('/auth/me')

  assert.equal(
    harness.protectedRequests.pendingCount(),
    2,
  )

  assert.notEqual(
    harness.calls[0].options.signal,
    harness.calls[1].options.signal,
  )

  first.resolve(validResponse)

  await firstRequest

  assert.equal(
    harness.protectedRequests.pendingCount(),
    1,
  )

  second.resolve(validResponse)

  await secondRequest

  assert.equal(
    harness.protectedRequests.pendingCount(),
    0,
  )
})

test('external cancellation aborts managed signal', async () => {
  const pending = deferred()

  const harness = createHarness(
    () => pending.promise,
  )

  harness.login()

  const controller = new AbortController()

  const request = harness.service.request(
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

  const managedSignal =
    harness.calls[0].options.signal

  controller.abort()

  assert.equal(managedSignal.aborted, true)

  assert.equal(
    harness.protectedRequests.pendingCount(),
    0,
  )

  pending.resolve(validResponse)

  await rejection
})

test('external cancellation preserves unrelated requests', async () => {
  const first = deferred()
  const second = deferred()

  const harness = createHarness(
    endpoint => endpoint === '/network'
      ? first.promise
      : second.promise,
  )

  harness.login()

  const controller = new AbortController()

  const firstRequest = harness.service.request(
    '/network',
    {
      signal: controller.signal,
    },
  )

  const firstRejection = assert.rejects(
    firstRequest,
    {
      code: 'REQUEST_CANCELLED',
    },
  )

  const secondRequest =
    harness.service.request('/auth/me')

  controller.abort()

  assert.equal(
    harness.calls[0].options.signal.aborted,
    true,
  )

  assert.equal(
    harness.calls[1].options.signal.aborted,
    false,
  )

  assert.equal(
    harness.protectedRequests.pendingCount(),
    1,
  )

  first.resolve(validResponse)
  second.resolve(validResponse)

  await firstRejection

  assert.equal(
    await secondRequest,
    validResponse,
  )

  assert.equal(
    harness.protectedRequests.pendingCount(),
    0,
  )
})

test('global cancellation aborts concurrent protected requests', async () => {
  const first = deferred()
  const second = deferred()

  const harness = createHarness(
    endpoint => endpoint === '/network'
      ? first.promise
      : second.promise,
  )

  harness.login()

  const firstRequest =
    harness.service.request('/network')

  const secondRequest =
    harness.service.request('/auth/me')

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

  harness.protectedRequests.cancelAll()

  for (const call of harness.calls) {
    assert.equal(
      call.options.signal.aborted,
      true,
    )
  }

  assert.equal(
    harness.protectedRequests.pendingCount(),
    0,
  )

  first.resolve(validResponse)
  second.resolve(validResponse)

  await Promise.all([
    firstRejection,
    secondRejection,
  ])
})

test('globally cancelled request rejects delayed API error', async () => {
  const pending = deferred()

  const harness = createHarness(
    () => pending.promise,
  )

  harness.login()

  const request =
    harness.service.request('/network')

  const rejection = assert.rejects(
    request,
    {
      code: 'REQUEST_CANCELLED',
    },
  )

  harness.protectedRequests.cancelAll()

  pending.reject(
    new ApiError(
      'Delayed token error',
      {
        status: 401,
        code: 'TOKEN_EXPIRED',
      },
    ),
  )

  await rejection

  assert.equal(
    harness.protectedRequests.pendingCount(),
    0,
  )
})

test('global cancellation does not abort caller signal', async () => {
  const pending = deferred()

  const harness = createHarness(
    () => pending.promise,
  )

  harness.login()

  const controller = new AbortController()

  const request = harness.service.request(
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

  harness.protectedRequests.cancelAll()

  assert.equal(controller.signal.aborted, false)

  assert.equal(
    harness.calls[0].options.signal.aborted,
    true,
  )

  pending.resolve(validResponse)

  await rejection
})

test('new protected request succeeds after global cancellation', async () => {
  const pending = deferred()

  let calls = 0

  const harness = createHarness(() => {
    calls += 1

    return calls === 1
      ? pending.promise
      : successfulRequest()
  })

  harness.login()

  const oldRequest =
    harness.service.request('/network')

  const rejection = assert.rejects(
    oldRequest,
    {
      code: 'REQUEST_CANCELLED',
    },
  )

  harness.protectedRequests.cancelAll()

  assert.equal(
    await harness.service.request('/network'),
    validResponse,
  )

  pending.resolve(validResponse)

  await rejection

  assert.equal(
    harness.protectedRequests.pendingCount(),
    0,
  )
})

test('outdated session response releases manager entry', async () => {
  const pending = deferred()

  const harness = createHarness(
    () => pending.promise,
  )

  harness.login()

  const request =
    harness.service.request('/network')

  const rejection = assert.rejects(
    request,
    {
      code: 'REQUEST_CANCELLED',
    },
  )

  harness.logout()

  pending.resolve(validResponse)

  await rejection

  assert.equal(
    harness.protectedRequests.pendingCount(),
    0,
  )
})
