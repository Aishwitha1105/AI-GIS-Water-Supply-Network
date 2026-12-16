
import test from 'node:test'
import assert from 'node:assert/strict'

import {
  createAuthRuntime,
} from '../src/features/auth/authRuntime.js'

import {
  AUTH_STATUS,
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
  const loginCalls = []
  const requestCalls = []

  const runtime = createAuthRuntime({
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
  })

  function login() {
    return runtime.login(
      'user@example.com',
      'test-password',
    )
  }

  return {
    runtime,
    loginCalls,
    requestCalls,
    login,
  }
}

test('runtime rejects missing services', () => {
  assert.throws(
    () => createAuthRuntime(),
    /authentication API/,
  )
})

test('runtime rejects invalid API client', () => {
  assert.throws(
    () => createAuthRuntime({
      authApi: {
        login: successfulLogin,
      },
      apiClient: {},
    }),
    /API client/,
  )
})

test('runtime interface is immutable', () => {
  const { runtime } = createHarness()

  assert.equal(
    Object.isFrozen(runtime),
    true,
  )
})

test('runtime initialization sends no API requests', () => {
  const harness = createHarness()

  assert.equal(harness.loginCalls.length, 0)
  assert.equal(harness.requestCalls.length, 0)
})

test('initial public snapshot is unauthenticated', () => {
  const { runtime } = createHarness()

  assert.deepEqual(
    runtime.getSnapshot(),
    {
      status: AUTH_STATUS.UNAUTHENTICATED,
      user: null,
      isAuthenticated: false,
      isAuthenticating: false,
    },
  )
})

test('public snapshot is immutable', () => {
  const { runtime } = createHarness()

  assert.equal(
    Object.isFrozen(runtime.getSnapshot()),
    true,
  )
})

test('unchanged public snapshot retains identity', () => {
  const { runtime } = createHarness()

  assert.equal(
    runtime.getSnapshot(),
    runtime.getSnapshot(),
  )
})

test('runtime exposes only approved operations', () => {
  const { runtime } = createHarness()

  assert.deepEqual(
    Object.keys(runtime).sort(),
    [
      'getSnapshot',
      'subscribe',
      'login',
      'logout',
      'request',
      'hasRole',
      'cancelPendingRequests',
    ].sort(),
  )
})

test('public snapshot does not expose session secrets', async () => {
  const harness = createHarness()

  await harness.login()

  const snapshot = harness.runtime.getSnapshot()

  assert.deepEqual(
    Object.keys(snapshot).sort(),
    [
      'status',
      'user',
      'isAuthenticated',
      'isAuthenticating',
    ].sort(),
  )

  const serialized = JSON.stringify(snapshot)

  assert.equal(
    serialized.includes(validData.access_token),
    false,
  )

  assert.equal(
    serialized.includes('test-password'),
    false,
  )
})

test('login immediately publishes authenticating state', async () => {
  const pending = deferred()

  const harness = createHarness({
    loginImplementation: () => pending.promise,
  })

  const initialSnapshot =
    harness.runtime.getSnapshot()

  const login = harness.login()

  const snapshot =
    harness.runtime.getSnapshot()

  assert.notEqual(
    snapshot,
    initialSnapshot,
  )

  assert.equal(
    snapshot.status,
    AUTH_STATUS.AUTHENTICATING,
  )

  assert.equal(snapshot.isAuthenticating, true)
  assert.equal(snapshot.isAuthenticated, false)
  assert.equal(snapshot.user, null)

  pending.resolve({
    data: validData,
  })

  await login
})

test('successful login publishes authenticated snapshot', async () => {
  const harness = createHarness()

  const user = await harness.login()

  assert.deepEqual(user, publicUser)

  assert.deepEqual(
    harness.runtime.getSnapshot(),
    {
      status: AUTH_STATUS.AUTHENTICATED,
      user: publicUser,
      isAuthenticated: true,
      isAuthenticating: false,
    },
  )
})

test('login forwards credentials to authentication API', async () => {
  const harness = createHarness()

  await harness.login()

  const call = harness.loginCalls[0]

  assert.equal(call.email, 'user@example.com')
  assert.equal(call.password, 'test-password')

  assert.equal(
    call.options.signal instanceof AbortSignal,
    true,
  )
})

test('authenticated snapshot retains stable identity', async () => {
  const harness = createHarness()

  await harness.login()

  assert.equal(
    harness.runtime.getSnapshot(),
    harness.runtime.getSnapshot(),
  )
})

test('subscribers observe authentication transitions', async () => {
  const harness = createHarness()

  const statuses = []

  const unsubscribe =
    harness.runtime.subscribe(() => {
      statuses.push(
        harness.runtime.getSnapshot().status,
      )
    })

  await harness.login()

  harness.runtime.logout()

  assert.deepEqual(
    statuses,
    [
      AUTH_STATUS.AUTHENTICATING,
      AUTH_STATUS.AUTHENTICATED,
      AUTH_STATUS.UNAUTHENTICATED,
    ],
  )

  unsubscribe()
})

test('unsubscribe stops runtime notifications', async () => {
  const harness = createHarness()

  let calls = 0

  const unsubscribe =
    harness.runtime.subscribe(() => {
      calls += 1
    })

  unsubscribe()

  await harness.login()

  harness.runtime.logout()

  assert.equal(calls, 0)
})

test('failed login publishes unauthenticated state', async () => {
  const failure = new ApiError(
    'Invalid credentials',
    {
      status: 401,
      code: 'INVALID_CREDENTIALS',
    },
  )

  const harness = createHarness({
    loginImplementation: () =>
      Promise.reject(failure),
  })

  await assert.rejects(
    harness.login(),
    error => error === failure,
  )

  assert.equal(
    harness.runtime.getSnapshot().status,
    AUTH_STATUS.UNAUTHENTICATED,
  )

  assert.equal(
    harness.runtime.getSnapshot().user,
    null,
  )
})

test('logout clears public authentication state', async () => {
  const harness = createHarness()

  await harness.login()

  harness.runtime.logout()

  assert.deepEqual(
    harness.runtime.getSnapshot(),
    {
      status: AUTH_STATUS.UNAUTHENTICATED,
      user: null,
      isAuthenticated: false,
      isAuthenticating: false,
    },
  )
})

test('unauthenticated runtime has no role access', () => {
  const { runtime } = createHarness()

  assert.equal(
    runtime.hasRole('admin'),
    false,
  )
})

test('authenticated runtime checks current roles', async () => {
  const harness = createHarness()

  await harness.login()

  assert.equal(
    harness.runtime.hasRole('admin'),
    true,
  )

  assert.equal(
    harness.runtime.hasRole('citizen'),
    false,
  )

  assert.equal(
    harness.runtime.hasRole(
      'field_engineer',
      'admin',
    ),
    true,
  )

  assert.equal(
    harness.runtime.hasRole(),
    false,
  )
})

test('role access is removed immediately after logout', async () => {
  const harness = createHarness()

  await harness.login()

  harness.runtime.logout()

  assert.equal(
    harness.runtime.hasRole('admin'),
    false,
  )
})

test('unauthenticated protected request is blocked locally', async () => {
  const harness = createHarness()

  await assert.rejects(
    harness.runtime.request('/network'),
    {
      code: 'AUTHENTICATION_REQUIRED',
    },
  )

  assert.equal(
    harness.requestCalls.length,
    0,
  )
})

test('runtime attaches internal token to protected request', async () => {
  const harness = createHarness()

  await harness.login()

  const response =
    await harness.runtime.request('/network')

  assert.equal(
    response,
    validResponse,
  )

  assert.equal(
    harness.requestCalls[0].options.token,
    validData.access_token,
  )
})

test('runtime prevents caller token override', async () => {
  const harness = createHarness()

  await harness.login()

  await assert.rejects(
    harness.runtime.request(
      '/network',
      {
        token: 'other.test.token',
      },
    ),
    {
      code: 'TOKEN_OVERRIDE_NOT_ALLOWED',
    },
  )

  assert.equal(
    harness.requestCalls.length,
    0,
  )
})

test('expired session clears runtime snapshot', async () => {
  const failure = new ApiError(
    'Token expired',
    {
      status: 401,
      code: 'TOKEN_EXPIRED',
    },
  )

  const harness = createHarness({
    requestImplementation: () =>
      Promise.reject(failure),
  })

  await harness.login()

  await assert.rejects(
    harness.runtime.request('/network'),
    error => error === failure,
  )

  assert.equal(
    harness.runtime.getSnapshot().isAuthenticated,
    false,
  )

  assert.equal(
    harness.runtime.getSnapshot().user,
    null,
  )

  assert.equal(
    harness.runtime.hasRole('admin'),
    false,
  )
})

test('forbidden request preserves public snapshot', async () => {
  const failure = new ApiError(
    'Access denied',
    {
      status: 403,
      code: 'ACCESS_DENIED',
    },
  )

  const harness = createHarness({
    requestImplementation: () =>
      Promise.reject(failure),
  })

  await harness.login()

  const snapshot =
    harness.runtime.getSnapshot()

  await assert.rejects(
    harness.runtime.request('/network'),
    error => error === failure,
  )

  assert.equal(
    harness.runtime.getSnapshot(),
    snapshot,
  )
})

test('session invalidation notifies runtime subscribers', async () => {
  const harness = createHarness({
    requestImplementation: () =>
      Promise.reject(
        new ApiError(
          'Token revoked',
          {
            status: 401,
            code: 'TOKEN_REVOKED',
          },
        ),
      ),
  })

  await harness.login()

  const statuses = []

  const unsubscribe =
    harness.runtime.subscribe(() => {
      statuses.push(
        harness.runtime.getSnapshot().status,
      )
    })

  await assert.rejects(
    harness.runtime.request('/network'),
    {
      code: 'TOKEN_REVOKED',
    },
  )

  assert.deepEqual(
    statuses,
    [
      AUTH_STATUS.UNAUTHENTICATED,
    ],
  )

  unsubscribe()
})

test('manual cancellation preserves authenticated snapshot', async () => {
  const pending = deferred()

  const harness = createHarness({
    requestImplementation: () => pending.promise,
  })

  await harness.login()

  const snapshot =
    harness.runtime.getSnapshot()

  const request =
    harness.runtime.request('/network')

  const rejection = assert.rejects(
    request,
    {
      code: 'REQUEST_CANCELLED',
    },
  )

  harness.runtime.cancelPendingRequests()

  assert.equal(
    harness.requestCalls[0].options.signal.aborted,
    true,
  )

  assert.equal(
    harness.runtime.getSnapshot(),
    snapshot,
  )

  pending.resolve(validResponse)

  await rejection
})

test('logout cancels pending login through runtime', async () => {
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

  harness.runtime.logout()

  assert.equal(
    harness.loginCalls[0].options.signal.aborted,
    true,
  )

  pending.resolve({
    data: validData,
  })

  await rejection

  assert.equal(
    harness.runtime.getSnapshot().isAuthenticated,
    false,
  )
})

test('logout cancels pending protected request through runtime', async () => {
  const pending = deferred()

  const harness = createHarness({
    requestImplementation: () => pending.promise,
  })

  await harness.login()

  const request =
    harness.runtime.request('/network')

  const rejection = assert.rejects(
    request,
    {
      code: 'REQUEST_CANCELLED',
    },
  )

  harness.runtime.logout()

  assert.equal(
    harness.requestCalls[0].options.signal.aborted,
    true,
  )

  pending.resolve(validResponse)

  await rejection

  assert.equal(
    harness.runtime.getSnapshot().user,
    null,
  )
})

test('independent runtimes do not share authentication state', async () => {
  const first = createHarness()
  const second = createHarness()

  await first.login()

  assert.equal(
    first.runtime.getSnapshot().isAuthenticated,
    true,
  )

  assert.equal(
    second.runtime.getSnapshot().isAuthenticated,
    false,
  )
})

test('independent runtimes do not share subscriptions', async () => {
  const first = createHarness()
  const second = createHarness()

  let calls = 0

  const unsubscribe =
    second.runtime.subscribe(() => {
      calls += 1
    })

  await first.login()

  first.runtime.logout()

  assert.equal(calls, 0)

  unsubscribe()
})

test('subscriber cannot initiate reentrant logout during login success', async () => {
  const harness = createHarness()

  let blocked = false

  const unsubscribe =
    harness.runtime.subscribe(() => {
      if (
        harness.runtime.getSnapshot().isAuthenticated
      ) {
        assert.throws(
          () => harness.runtime.logout(),
          {
            code: 'AUTH_TRANSITION_IN_PROGRESS',
          },
        )

        blocked = true
      }
    })

  await harness.login()

  assert.equal(blocked, true)

  assert.equal(
    harness.runtime.getSnapshot().isAuthenticated,
    true,
  )

  unsubscribe()
})

test('subscriber cannot initiate reentrant login', async () => {
  const harness = createHarness()

  let rejection

  const unsubscribe =
    harness.runtime.subscribe(() => {
      if (
        harness.runtime.getSnapshot().isAuthenticated
      ) {
        rejection = assert.rejects(
          harness.login(),
          {
            code: 'AUTH_TRANSITION_IN_PROGRESS',
          },
        )
      }
    })

  await harness.login()

  assert.ok(rejection)

  await rejection

  assert.equal(
    harness.loginCalls.length,
    1,
  )

  unsubscribe()
})

test('subscriber cannot initiate reentrant protected request', async () => {
  const harness = createHarness()

  let rejection

  const unsubscribe =
    harness.runtime.subscribe(() => {
      if (
        harness.runtime.getSnapshot().isAuthenticated
      ) {
        rejection = assert.rejects(
          harness.runtime.request('/network'),
          {
            code: 'AUTH_TRANSITION_IN_PROGRESS',
          },
        )
      }
    })

  await harness.login()

  assert.ok(rejection)

  await rejection

  assert.equal(
    harness.requestCalls.length,
    0,
  )

  unsubscribe()
})

test('subscriber cannot cancel requests during state dispatch', async () => {
  const harness = createHarness()

  let blocked = false

  const unsubscribe =
    harness.runtime.subscribe(() => {
      if (
        harness.runtime.getSnapshot().isAuthenticated
      ) {
        assert.throws(
          () =>
            harness.runtime.cancelPendingRequests(),
          {
            code: 'AUTH_TRANSITION_IN_PROGRESS',
          },
        )

        blocked = true
      }
    })

  await harness.login()

  assert.equal(blocked, true)

  unsubscribe()
})

test('fresh login succeeds after session invalidation', async () => {
  let calls = 0

  const harness = createHarness({
    requestImplementation: () => {
      calls += 1

      if (calls === 1) {
        return Promise.reject(
          new ApiError(
            'Token expired',
            {
              status: 401,
              code: 'TOKEN_EXPIRED',
            },
          ),
        )
      }

      return successfulRequest()
    },
  })

  await harness.login()

  await assert.rejects(
    harness.runtime.request('/network'),
    {
      code: 'TOKEN_EXPIRED',
    },
  )

  await harness.login()

  assert.equal(
    harness.runtime.getSnapshot().isAuthenticated,
    true,
  )

  assert.equal(
    await harness.runtime.request('/network'),
    validResponse,
  )
})

/*
 * Authentication runtime public identity tests
 */

function createIdentityHarness(user) {
  return createHarness({
    loginImplementation: async () => ({
      data: {
        ...validData,
        user,
      },
    }),
  })
}

test('runtime exposes complete public identity', async () => {
  const harness = createHarness()

  const user = await harness.login()

  const snapshot = harness.runtime.getSnapshot()

  assert.deepEqual(user, publicUser)
  assert.deepEqual(snapshot.user, publicUser)

  assert.equal(snapshot.user.first_name, 'Sita')
  assert.equal(snapshot.user.last_name, 'Rao')
  assert.equal(snapshot.isAuthenticated, true)
})

test('runtime supports optional last name', async () => {
  const user = {
    ...publicUser,
    last_name: null,
  }

  const harness = createIdentityHarness(user)

  await harness.login()

  const snapshot = harness.runtime.getSnapshot()

  assert.deepEqual(snapshot.user, user)
  assert.equal(snapshot.user.last_name, null)
  assert.equal(snapshot.isAuthenticated, true)
})

test('runtime supports legacy nullable identity', async () => {
  const user = {
    ...publicUser,
    first_name: null,
    last_name: null,
  }

  const harness = createIdentityHarness(user)

  await harness.login()

  const snapshot = harness.runtime.getSnapshot()

  assert.deepEqual(snapshot.user, user)
  assert.equal(snapshot.isAuthenticated, true)
  assert.equal(harness.runtime.hasRole('admin'), true)
})

test('runtime preserves international identity fields', async () => {
  const user = {
    ...publicUser,
    first_name: '\u0C38\u0C40\u0C24',
    last_name: 'Garc\u00EDa',
  }

  const harness = createIdentityHarness(user)

  await harness.login()

  assert.deepEqual(
    harness.runtime.getSnapshot().user,
    user,
  )
})

test('runtime rejects missing identity properties', async () => {
  for (const field of [
    'first_name',
    'last_name',
  ]) {
    const user = { ...publicUser }

    delete user[field]

    const harness = createIdentityHarness(user)

    await assert.rejects(
      harness.login(),
      {
        code: 'INVALID_SESSION_RESPONSE',
      },
    )

    const snapshot = harness.runtime.getSnapshot()

    assert.equal(snapshot.user, null)
    assert.equal(snapshot.isAuthenticated, false)
    assert.equal(snapshot.isAuthenticating, false)
  }
})

test('runtime rejects malformed identity properties', async () => {
  for (const overrides of [
    { first_name: '' },
    { first_name: 123 },
    { first_name: ' Sita' },
    { last_name: undefined },
    { last_name: {} },
    { last_name: 'Ra\u200Bo' },
  ]) {
    const harness = createIdentityHarness({
      ...publicUser,
      ...overrides,
    })

    await assert.rejects(
      harness.login(),
      {
        code: 'INVALID_SESSION_RESPONSE',
      },
    )

    const snapshot = harness.runtime.getSnapshot()

    assert.equal(snapshot.user, null)
    assert.equal(snapshot.isAuthenticated, false)

    assert.equal(
      harness.runtime.hasRole('admin'),
      false,
    )
  }
})

test('runtime public identity remains immutable', async () => {
  const harness = createHarness()

  await harness.login()

  const snapshot = harness.runtime.getSnapshot()

  assert.equal(Object.isFrozen(snapshot), true)
  assert.equal(Object.isFrozen(snapshot.user), true)

  assert.throws(() => {
    snapshot.user.first_name = 'Changed'
  }, TypeError)

  assert.throws(() => {
    snapshot.user.last_name = 'Changed'
  }, TypeError)

  assert.deepEqual(snapshot.user, publicUser)
})

test('runtime excludes sensitive identity properties', async () => {
  const harness = createIdentityHarness({
    ...publicUser,
    password_hash: 'dummy-sensitive-hash',
    token_version: 1,
    unexpected: true,
  })

  const result = await harness.login()

  const snapshot = harness.runtime.getSnapshot()

  assert.deepEqual(result, publicUser)
  assert.deepEqual(snapshot.user, publicUser)

  assert.deepEqual(
    Object.keys(snapshot.user).sort(),
    [
      'user_id',
      'first_name',
      'last_name',
      'email',
      'role_code',
      'active',
      'created_at',
    ].sort(),
  )

  const serialized = JSON.stringify(snapshot)

  for (const value of [
    'dummy-sensitive-hash',
    'password_hash',
    'token_version',
    validData.access_token,
    'test-password',
  ]) {
    assert.equal(serialized.includes(value), false)
  }
})

test('runtime subscribers observe identity transitions', async () => {
  const harness = createHarness()

  const identities = []

  const unsubscribe = harness.runtime.subscribe(() => {
    const snapshot = harness.runtime.getSnapshot()

    identities.push({
      status: snapshot.status,
      user: snapshot.user,
    })
  })

  try {
    await harness.login()

    harness.runtime.logout()

    assert.deepEqual(identities, [
      {
        status: AUTH_STATUS.AUTHENTICATING,
        user: null,
      },
      {
        status: AUTH_STATUS.AUTHENTICATED,
        user: publicUser,
      },
      {
        status: AUTH_STATUS.UNAUTHENTICATED,
        user: null,
      },
    ])
  } finally {
    unsubscribe()
  }
})

test('runtime replacement login isolates account identities', async () => {
  const pending = deferred()

  let calls = 0

  const harness = createHarness({
    loginImplementation: () => {
      calls += 1

      return calls === 1
        ? successfulLogin()
        : pending.promise
    },
  })

  await harness.login()

  const previous = harness.runtime.getSnapshot()

  const replacement = harness.runtime.login(
    'another@example.com',
    'test-password',
  )

  const authenticating =
    harness.runtime.getSnapshot()

  assert.equal(authenticating.user, null)
  assert.equal(authenticating.isAuthenticated, false)
  assert.equal(authenticating.isAuthenticating, true)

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

  await replacement

  const current = harness.runtime.getSnapshot()

  assert.deepEqual(current.user, nextUser)
  assert.equal(current.isAuthenticated, true)

  assert.equal(harness.runtime.hasRole('admin'), false)
  assert.equal(harness.runtime.hasRole('citizen'), true)

  assert.deepEqual(previous.user, publicUser)
  assert.equal(Object.isFrozen(previous.user), true)
})

test('runtime identity is isolated from API input mutation', async () => {
  const user = { ...publicUser }

  const harness = createIdentityHarness(user)

  await harness.login()

  const snapshot = harness.runtime.getSnapshot()

  user.first_name = 'Changed'
  user.last_name = 'Identity'

  assert.deepEqual(snapshot.user, publicUser)

  assert.equal(
    harness.runtime.getSnapshot(),
    snapshot,
  )
})

test('independent runtimes preserve separate public identities', async () => {
  const first = createHarness()

  const secondUser = {
    ...publicUser,
    user_id: '2',
    first_name: 'Ananya',
    last_name: 'Sharma',
    email: 'another@example.com',
    role_code: 'citizen',
  }

  const second = createIdentityHarness(secondUser)

  await first.login()

  assert.equal(
    second.runtime.getSnapshot().user,
    null,
  )

  await second.runtime.login(
    'another@example.com',
    'test-password',
  )

  assert.deepEqual(
    first.runtime.getSnapshot().user,
    publicUser,
  )

  assert.deepEqual(
    second.runtime.getSnapshot().user,
    secondUser,
  )

  first.runtime.logout()

  assert.equal(
    first.runtime.getSnapshot().user,
    null,
  )

  assert.deepEqual(
    second.runtime.getSnapshot().user,
    secondUser,
  )

  assert.equal(
    second.runtime.getSnapshot().isAuthenticated,
    true,
  )
})
