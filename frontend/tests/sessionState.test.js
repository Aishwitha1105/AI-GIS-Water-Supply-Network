
import test from 'node:test'
import assert from 'node:assert/strict'

import {
  AUTH_STATUS,
  AUTH_ACTIONS,
  createInitialAuthState,
  authReducer,
  isAuthenticated,
  hasRole,
} from '../src/features/auth/sessionState.js'

function validUser(overrides = {}) {
  return {
    user_id: '1',
    first_name: 'Sita',
    last_name: 'Rao',
    email: 'user@example.com',
    role_code: 'admin',
    active: true,
    created_at: '2026-01-01T00:00:00.000Z',
    ...overrides,
  }
}

function validLogin(overrides = {}) {
  return {
    access_token: 'test.payload.signature',
    token_type: 'Bearer',
    user: validUser(),
    ...overrides,
  }
}

function startLogin(
  requestId = 'request-1',
  state = createInitialAuthState(),
) {
  return authReducer(state, {
    type: AUTH_ACTIONS.LOGIN_STARTED,
    requestId,
  })
}

function authenticatedState(
  data = validLogin(),
  requestId = 'request-1',
) {
  return authReducer(startLogin(requestId), {
    type: AUTH_ACTIONS.LOGIN_SUCCEEDED,
    requestId,
    data,
  })
}

function assertUnauthenticated(state) {
  assert.deepEqual(
    state,
    createInitialAuthState(),
  )

  assert.equal(isAuthenticated(state), false)
}

test('initial state is unauthenticated', () => {
  assertUnauthenticated(createInitialAuthState())
})

test('initial state contains no token or user', () => {
  const state = createInitialAuthState()

  assert.equal(state.user, null)
  assert.equal(state.accessToken, null)
  assert.equal(state.requestId, null)
})

test('initial state is immutable', () => {
  assert.equal(
    Object.isFrozen(createInitialAuthState()),
    true,
  )
})

test('authentication constants are immutable', () => {
  assert.equal(Object.isFrozen(AUTH_STATUS), true)
  assert.equal(Object.isFrozen(AUTH_ACTIONS), true)
})

test('login starts authentication', () => {
  const state = startLogin()

  assert.equal(
    state.status,
    AUTH_STATUS.AUTHENTICATING,
  )

  assert.equal(state.requestId, 'request-1')
  assert.equal(state.user, null)
  assert.equal(state.accessToken, null)
})

test('rejects missing login request identifier', () => {
  assert.throws(() => {
    authReducer(createInitialAuthState(), {
      type: AUTH_ACTIONS.LOGIN_STARTED,
    })
  })
})

test('rejects invalid login request identifiers', () => {
  for (const value of [
    '',
    null,
    123,
    ' request',
    'a'.repeat(129),
  ]) {
    assert.throws(() => startLogin(value))
  }
})

test('successful login establishes session', () => {
  const state = authenticatedState()

  assert.equal(
    state.status,
    AUTH_STATUS.AUTHENTICATED,
  )

  assert.equal(
    state.accessToken,
    'test.payload.signature',
  )

  assert.deepEqual(state.user, validUser())
  assert.equal(isAuthenticated(state), true)
})

test('authenticated state is immutable', () => {
  const state = authenticatedState()

  assert.equal(Object.isFrozen(state), true)
  assert.equal(Object.isFrozen(state.user), true)
})

test('invalid login response clears session', () => {
  const state = authenticatedState(
    validLogin({ access_token: 'invalid' }),
  )

  assertUnauthenticated(state)
})

test('inactive login user is rejected', () => {
  const state = authenticatedState(
    validLogin({
      user: validUser({ active: false }),
    }),
  )

  assertUnauthenticated(state)
})

test('failed login clears authentication state', () => {
  const state = authReducer(startLogin(), {
    type: AUTH_ACTIONS.LOGIN_FAILED,
    requestId: 'request-1',
  })

  assertUnauthenticated(state)
})

test('login success without pending login is ignored', () => {
  const initial = createInitialAuthState()

  const result = authReducer(initial, {
    type: AUTH_ACTIONS.LOGIN_SUCCEEDED,
    requestId: 'request-1',
    data: validLogin(),
  })

  assert.equal(result, initial)
})

test('outdated login success is ignored', () => {
  const current = startLogin('request-2')

  const result = authReducer(current, {
    type: AUTH_ACTIONS.LOGIN_SUCCEEDED,
    requestId: 'request-1',
    data: validLogin(),
  })

  assert.equal(result, current)
})

test('outdated login failure is ignored', () => {
  const current = startLogin('request-2')

  const result = authReducer(current, {
    type: AUTH_ACTIONS.LOGIN_FAILED,
    requestId: 'request-1',
  })

  assert.equal(result, current)
})

test('new login clears previous authenticated session', () => {
  const state = startLogin(
    'request-2',
    authenticatedState(),
  )

  assert.equal(
    state.status,
    AUTH_STATUS.AUTHENTICATING,
  )

  assert.equal(state.user, null)
  assert.equal(state.accessToken, null)
  assert.equal(state.requestId, 'request-2')
})

test('logout clears authenticated session', () => {
  const state = authReducer(
    authenticatedState(),
    { type: AUTH_ACTIONS.LOGOUT },
  )

  assertUnauthenticated(state)
})

test('logout cancels pending authentication state', () => {
  const state = authReducer(startLogin(), {
    type: AUTH_ACTIONS.LOGOUT,
  })

  assertUnauthenticated(state)
})

test('late login success after logout is ignored', () => {
  const loggedOut = authReducer(startLogin(), {
    type: AUTH_ACTIONS.LOGOUT,
  })

  const result = authReducer(loggedOut, {
    type: AUTH_ACTIONS.LOGIN_SUCCEEDED,
    requestId: 'request-1',
    data: validLogin(),
  })

  assertUnauthenticated(result)
})

test('session invalidation clears current session', () => {
  const state = authReducer(authenticatedState(), {
    type: AUTH_ACTIONS.SESSION_INVALIDATED,
    requestId: 'request-1',
  })

  assertUnauthenticated(state)
})

test('old session invalidation is ignored', () => {
  const current = authenticatedState(
    validLogin(),
    'request-2',
  )

  const result = authReducer(current, {
    type: AUTH_ACTIONS.SESSION_INVALIDATED,
    requestId: 'request-1',
  })

  assert.equal(result, current)
})

test('valid profile update preserves session token', () => {
  const current = authenticatedState()

  const result = authReducer(current, {
    type: AUTH_ACTIONS.PROFILE_UPDATED,
    requestId: 'request-1',
    data: {
      user: validUser({
        email: 'updated@example.com',
      }),
    },
  })

  assert.equal(
    result.user.email,
    'updated@example.com',
  )

  assert.equal(
    result.accessToken,
    current.accessToken,
  )

  assert.equal(isAuthenticated(result), true)
})

test('profile update with different user ID clears session', () => {
  const result = authReducer(authenticatedState(), {
    type: AUTH_ACTIONS.PROFILE_UPDATED,
    requestId: 'request-1',
    data: {
      user: validUser({ user_id: '2' }),
    },
  })

  assertUnauthenticated(result)
})

test('profile role change clears session', () => {
  const result = authReducer(authenticatedState(), {
    type: AUTH_ACTIONS.PROFILE_UPDATED,
    requestId: 'request-1',
    data: {
      user: validUser({
        role_code: 'citizen',
      }),
    },
  })

  assertUnauthenticated(result)
})

test('invalid profile response clears session', () => {
  const result = authReducer(authenticatedState(), {
    type: AUTH_ACTIONS.PROFILE_UPDATED,
    requestId: 'request-1',
    data: null,
  })

  assertUnauthenticated(result)
})

test('outdated profile update is ignored', () => {
  const current = authenticatedState()

  const result = authReducer(current, {
    type: AUTH_ACTIONS.PROFILE_UPDATED,
    requestId: 'old-request',
    data: {
      user: validUser({
        email: 'old@example.com',
      }),
    },
  })

  assert.equal(result, current)
})

test('profile update after logout is ignored', () => {
  const current = createInitialAuthState()

  const result = authReducer(current, {
    type: AUTH_ACTIONS.PROFILE_UPDATED,
    requestId: 'request-1',
    data: { user: validUser() },
  })

  assert.equal(result, current)
})

test('authenticated user has assigned role', () => {
  assert.equal(
    hasRole(authenticatedState(), 'admin'),
    true,
  )
})

test('role check rejects unassigned role', () => {
  assert.equal(
    hasRole(authenticatedState(), 'citizen'),
    false,
  )
})

test('role check supports multiple allowed roles', () => {
  assert.equal(
    hasRole(
      authenticatedState(),
      'field_engineer',
      'admin',
    ),
    true,
  )
})

test('unauthenticated user has no role', () => {
  assert.equal(
    hasRole(createInitialAuthState(), 'admin'),
    false,
  )
})

test('pending login is not authenticated', () => {
  assert.equal(
    isAuthenticated(startLogin()),
    false,
  )
})

test('unknown action preserves current state', () => {
  const current = authenticatedState()

  const result = authReducer(current, {
    type: 'UNKNOWN_ACTION',
  })

  assert.equal(result, current)
})

test('state transitions do not mutate previous state', () => {
  const initial = createInitialAuthState()
  const pending = startLogin('request-1', initial)

  const authenticated = authReducer(pending, {
    type: AUTH_ACTIONS.LOGIN_SUCCEEDED,
    requestId: 'request-1',
    data: validLogin(),
  })

  assertUnauthenticated(initial)

  assert.equal(
    pending.status,
    AUTH_STATUS.AUTHENTICATING,
  )

  assert.equal(pending.accessToken, null)
  assert.equal(isAuthenticated(authenticated), true)
})

/*
 * Public user identity lifecycle tests
 *
 * Verify that stored identity fields remain valid
 * throughout authentication state transitions.
 */

test('login preserves first and last names', () => {
  const state = authenticatedState()

  assert.equal(state.user.first_name, 'Sita')
  assert.equal(state.user.last_name, 'Rao')
  assert.equal(isAuthenticated(state), true)
})

test('login preserves optional last name', () => {
  const state = authenticatedState(
    validLogin({
      user: validUser({
        first_name: 'Sita',
        last_name: null,
      }),
    }),
  )

  assert.equal(state.user.first_name, 'Sita')
  assert.equal(state.user.last_name, null)
  assert.equal(isAuthenticated(state), true)
})

test('login accepts legacy null identity fields', () => {
  const state = authenticatedState(
    validLogin({
      user: validUser({
        first_name: null,
        last_name: null,
      }),
    }),
  )

  assert.equal(state.user.first_name, null)
  assert.equal(state.user.last_name, null)
  assert.equal(isAuthenticated(state), true)
})

test('login preserves Unicode identity fields', () => {
  const user = validUser({
    first_name: '\u00C9lodie',
    last_name: 'Garc\u00EDa',
  })

  const state = authenticatedState(
    validLogin({ user }),
  )

  assert.deepEqual(state.user, user)
  assert.equal(isAuthenticated(state), true)
})

test('login rejects missing first name property', () => {
  const user = validUser()

  delete user.first_name

  const state = authenticatedState(
    validLogin({ user }),
  )

  assertUnauthenticated(state)
})

test('login rejects missing last name property', () => {
  const user = validUser()

  delete user.last_name

  const state = authenticatedState(
    validLogin({ user }),
  )

  assertUnauthenticated(state)
})

test('login rejects invalid first name', () => {
  const state = authenticatedState(
    validLogin({
      user: validUser({
        first_name: ' Sita',
      }),
    }),
  )

  assertUnauthenticated(state)
})

test('login rejects invalid last name', () => {
  const state = authenticatedState(
    validLogin({
      user: validUser({
        last_name: 123,
      }),
    }),
  )

  assertUnauthenticated(state)
})

function updateIdentity(
  state,
  overrides = {},
  requestId = state.requestId,
) {
  return authReducer(state, {
    type: AUTH_ACTIONS.PROFILE_UPDATED,
    requestId,
    data: {
      user: {
        ...state.user,
        ...overrides,
      },
    },
  })
}

test('profile update preserves updated names', () => {
  const current = authenticatedState()

  const result = updateIdentity(current, {
    first_name: 'Ananya',
    last_name: 'Sharma',
  })

  assert.equal(result.user.first_name, 'Ananya')
  assert.equal(result.user.last_name, 'Sharma')
  assert.equal(isAuthenticated(result), true)
})

test('name update preserves access token', () => {
  const current = authenticatedState()

  const result = updateIdentity(current, {
    first_name: 'Ananya',
  })

  assert.equal(
    result.accessToken,
    current.accessToken,
  )

  assert.equal(isAuthenticated(result), true)
})

test('name update preserves session identifier', () => {
  const current = authenticatedState()

  const result = updateIdentity(current, {
    last_name: 'Sharma',
  })

  assert.equal(
    result.requestId,
    current.requestId,
  )

  assert.equal(isAuthenticated(result), true)
})

test('profile update supports optional last name', () => {
  const current = authenticatedState()

  const result = updateIdentity(current, {
    last_name: null,
  })

  assert.equal(result.user.first_name, 'Sita')
  assert.equal(result.user.last_name, null)
  assert.equal(isAuthenticated(result), true)
})

test('legacy identity accepts valid profile names', () => {
  const current = authenticatedState(
    validLogin({
      user: validUser({
        first_name: null,
        last_name: null,
      }),
    }),
  )

  const result = updateIdentity(current, {
    first_name: 'Sita',
    last_name: 'Rao',
  })

  assert.equal(result.user.first_name, 'Sita')
  assert.equal(result.user.last_name, 'Rao')
  assert.equal(isAuthenticated(result), true)

  assert.equal(
    result.accessToken,
    current.accessToken,
  )
})

test('malformed profile identity clears session', () => {
  const current = authenticatedState()

  for (const overrides of [
    { first_name: undefined },
    { last_name: undefined },
    { first_name: '' },
    { last_name: ' Rao' },
    { first_name: 'E\u0301lodie' },
    { last_name: 'Rao\u0000' },
    { first_name: 123 },
    { last_name: {} },
  ]) {
    const result = updateIdentity(
      current,
      overrides,
    )

    assertUnauthenticated(result)
  }
})

test('outdated profile response cannot replace names', () => {
  const current = authenticatedState(
    validLogin(),
    'current-request',
  )

  const result = updateIdentity(
    current,
    {
      first_name: 'Old',
      last_name: 'Identity',
    },
    'old-request',
  )

  assert.equal(result, current)
  assert.equal(result.user.first_name, 'Sita')
  assert.equal(result.user.last_name, 'Rao')
})

test('identity update preserves immutable previous state', () => {
  const current = authenticatedState()

  const result = updateIdentity(current, {
    first_name: 'Ananya',
    last_name: 'Sharma',
  })

  assert.notEqual(result, current)
  assert.notEqual(result.user, current.user)

  assert.equal(current.user.first_name, 'Sita')
  assert.equal(current.user.last_name, 'Rao')

  assert.equal(result.user.first_name, 'Ananya')
  assert.equal(result.user.last_name, 'Sharma')

  assert.equal(Object.isFrozen(current.user), true)
  assert.equal(Object.isFrozen(result.user), true)
  assert.equal(Object.isFrozen(result), true)
})

test('logout clears current public identity', () => {
  const current = authenticatedState()

  const result = authReducer(current, {
    type: AUTH_ACTIONS.LOGOUT,
  })

  assertUnauthenticated(result)
  assert.equal(result.user, null)
  assert.equal(result.accessToken, null)
})

test('session invalidation clears current public identity', () => {
  const current = authenticatedState()

  const result = authReducer(current, {
    type: AUTH_ACTIONS.SESSION_INVALIDATED,
    requestId: current.requestId,
  })

  assertUnauthenticated(result)
  assert.equal(result.user, null)
  assert.equal(result.accessToken, null)
})

test('replacement login clears previous public identity', () => {
  const current = authenticatedState()

  const pending = startLogin(
    'replacement-request',
    current,
  )

  assert.equal(
    pending.status,
    AUTH_STATUS.AUTHENTICATING,
  )

  assert.equal(pending.user, null)
  assert.equal(pending.accessToken, null)
  assert.equal(isAuthenticated(pending), false)
})

test('new account cannot inherit previous account names', () => {
  const current = authenticatedState()

  const pending = startLogin(
    'replacement-request',
    current,
  )

  const newUser = validUser({
    user_id: '2',
    first_name: 'Ananya',
    last_name: null,
    email: 'another@example.com',
    role_code: 'citizen',
  })

  const result = authReducer(pending, {
    type: AUTH_ACTIONS.LOGIN_SUCCEEDED,
    requestId: 'replacement-request',
    data: validLogin({
      access_token: 'new.payload.signature',
      user: newUser,
    }),
  })

  assert.deepEqual(result.user, newUser)
  assert.equal(result.user.first_name, 'Ananya')
  assert.equal(result.user.last_name, null)

  assert.equal(
    result.accessToken,
    'new.payload.signature',
  )

  assert.equal(hasRole(result, 'citizen'), true)
  assert.equal(hasRole(result, 'admin'), false)

  assert.equal(current.user.first_name, 'Sita')
  assert.equal(current.user.last_name, 'Rao')
})
