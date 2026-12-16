
import test from 'node:test'
import assert from 'node:assert/strict'

import {
  createAuthStore,
} from '../src/features/auth/authStore.js'

import {
  AUTH_ACTIONS,
  AUTH_STATUS,
  createInitialAuthState,
  isAuthenticated,
} from '../src/features/auth/sessionState.js'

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

function beginLogin(
  store,
  requestId = 'auth-1',
) {
  store.dispatch({
    type: AUTH_ACTIONS.LOGIN_STARTED,
    requestId,
  })
}

function completeLogin(
  store,
  requestId = 'auth-1',
) {
  store.dispatch({
    type: AUTH_ACTIONS.LOGIN_SUCCEEDED,
    requestId,
    data: validData,
  })
}

function login(store) {
  beginLogin(store)
  completeLogin(store)
}

test('store starts with unauthenticated state', () => {
  const store = createAuthStore()

  assert.deepEqual(
    store.getState(),
    createInitialAuthState(),
  )
})

test('store interface is immutable', () => {
  const store = createAuthStore()

  assert.equal(
    Object.isFrozen(store),
    true,
  )
})

test('initial state snapshot is immutable', () => {
  const store = createAuthStore()

  assert.equal(
    Object.isFrozen(store.getState()),
    true,
  )
})

test('unchanged state snapshot retains identity', () => {
  const store = createAuthStore()

  assert.equal(
    store.getState(),
    store.getState(),
  )
})

test('dispatch updates authentication state synchronously', () => {
  const store = createAuthStore()

  beginLogin(store)

  assert.equal(
    store.getState().status,
    AUTH_STATUS.AUTHENTICATING,
  )

  assert.equal(
    store.getState().requestId,
    'auth-1',
  )
})

test('successful login establishes authenticated state', () => {
  const store = createAuthStore()

  login(store)

  assert.equal(
    isAuthenticated(store.getState()),
    true,
  )

  assert.equal(
    store.getState().accessToken,
    validData.access_token,
  )

  assert.deepEqual(
    store.getState().user,
    publicUser,
  )
})

test('logout clears authentication state synchronously', () => {
  const store = createAuthStore()

  login(store)

  store.dispatch({
    type: AUTH_ACTIONS.LOGOUT,
  })

  assert.deepEqual(
    store.getState(),
    createInitialAuthState(),
  )
})

test('session invalidation clears current session', () => {
  const store = createAuthStore()

  login(store)

  store.dispatch({
    type: AUTH_ACTIONS.SESSION_INVALIDATED,
    requestId: 'auth-1',
  })

  assert.deepEqual(
    store.getState(),
    createInitialAuthState(),
  )
})

test('subscription rejects invalid listeners', () => {
  const store = createAuthStore()

  for (const listener of [
    undefined,
    null,
    {},
    [],
    true,
    123,
    'invalid',
  ]) {
    assert.throws(
      () => store.subscribe(listener),
      TypeError,
    )
  }
})

test('subscribing does not immediately notify listener', () => {
  const store = createAuthStore()

  let calls = 0

  const unsubscribe = store.subscribe(() => {
    calls += 1
  })

  assert.equal(calls, 0)
  assert.equal(typeof unsubscribe, 'function')

  unsubscribe()
})

test('state changes notify subscribed listener', () => {
  const store = createAuthStore()

  let calls = 0

  const unsubscribe = store.subscribe(() => {
    calls += 1
  })

  beginLogin(store)

  assert.equal(calls, 1)

  completeLogin(store)

  assert.equal(calls, 2)

  unsubscribe()
})

test('listener observes updated state immediately', () => {
  const store = createAuthStore()

  let observedState

  const unsubscribe = store.subscribe(() => {
    observedState = store.getState()
  })

  beginLogin(store)

  assert.equal(
    observedState,
    store.getState(),
  )

  assert.equal(
    observedState.status,
    AUTH_STATUS.AUTHENTICATING,
  )

  unsubscribe()
})

test('unknown action preserves snapshot without notification', () => {
  const store = createAuthStore()

  const previousState = store.getState()

  let calls = 0

  const unsubscribe = store.subscribe(() => {
    calls += 1
  })

  store.dispatch({
    type: 'UNKNOWN_ACTION',
  })

  assert.equal(
    store.getState(),
    previousState,
  )

  assert.equal(calls, 0)

  unsubscribe()
})

test('outdated session invalidation does not notify listeners', () => {
  const store = createAuthStore()

  login(store)

  const previousState = store.getState()

  let calls = 0

  const unsubscribe = store.subscribe(() => {
    calls += 1
  })

  store.dispatch({
    type: AUTH_ACTIONS.SESSION_INVALIDATED,
    requestId: 'old-session',
  })

  assert.equal(
    store.getState(),
    previousState,
  )

  assert.equal(calls, 0)

  unsubscribe()
})

test('multiple subscribers receive state notifications', () => {
  const store = createAuthStore()

  let firstCalls = 0
  let secondCalls = 0

  const unsubscribeFirst = store.subscribe(() => {
    firstCalls += 1
  })

  const unsubscribeSecond = store.subscribe(() => {
    secondCalls += 1
  })

  beginLogin(store)

  assert.equal(firstCalls, 1)
  assert.equal(secondCalls, 1)

  unsubscribeFirst()
  unsubscribeSecond()
})

test('unsubscribe prevents future notifications', () => {
  const store = createAuthStore()

  let calls = 0

  const unsubscribe = store.subscribe(() => {
    calls += 1
  })

  beginLogin(store)

  assert.equal(calls, 1)

  unsubscribe()

  completeLogin(store)

  assert.equal(calls, 1)
})

test('repeated unsubscribe is safe', () => {
  const store = createAuthStore()

  let calls = 0

  const unsubscribe = store.subscribe(() => {
    calls += 1
  })

  unsubscribe()
  unsubscribe()
  unsubscribe()

  beginLogin(store)

  assert.equal(calls, 0)
})

test('unsubscribing one listener preserves other subscriptions', () => {
  const store = createAuthStore()

  let firstCalls = 0
  let secondCalls = 0

  const unsubscribeFirst = store.subscribe(() => {
    firstCalls += 1
  })

  const unsubscribeSecond = store.subscribe(() => {
    secondCalls += 1
  })

  unsubscribeFirst()

  beginLogin(store)

  assert.equal(firstCalls, 0)
  assert.equal(secondCalls, 1)

  unsubscribeSecond()
})

test('same listener can have independent subscriptions', () => {
  const store = createAuthStore()

  let calls = 0

  function listener() {
    calls += 1
  }

  const unsubscribeFirst =
    store.subscribe(listener)

  const unsubscribeSecond =
    store.subscribe(listener)

  beginLogin(store)

  assert.equal(calls, 2)

  unsubscribeFirst()

  completeLogin(store)

  assert.equal(calls, 3)

  unsubscribeSecond()
})

test('listener can unsubscribe itself during notification', () => {
  const store = createAuthStore()

  let calls = 0

  const unsubscribe = store.subscribe(() => {
    calls += 1
    unsubscribe()
  })

  beginLogin(store)
  completeLogin(store)

  assert.equal(calls, 1)
})

test('removed listener is skipped during notification', () => {
  const store = createAuthStore()

  let secondCalls = 0
  let unsubscribeSecond

  const unsubscribeFirst = store.subscribe(() => {
    unsubscribeSecond()
  })

  unsubscribeSecond = store.subscribe(() => {
    secondCalls += 1
  })

  beginLogin(store)

  assert.equal(secondCalls, 0)

  unsubscribeFirst()
})

test('new subscription waits until next state change', () => {
  const store = createAuthStore()

  let secondCalls = 0
  let unsubscribeSecond

  const unsubscribeFirst = store.subscribe(() => {
    if (!unsubscribeSecond) {
      unsubscribeSecond = store.subscribe(() => {
        secondCalls += 1
      })
    }
  })

  beginLogin(store)

  assert.equal(secondCalls, 0)

  completeLogin(store)

  assert.equal(secondCalls, 1)

  unsubscribeFirst()
  unsubscribeSecond()
})

test('invalid reducer action preserves existing state', () => {
  const store = createAuthStore()

  const previousState = store.getState()

  let calls = 0

  const unsubscribe = store.subscribe(() => {
    calls += 1
  })

  assert.throws(
    () => store.dispatch({
      type: AUTH_ACTIONS.LOGIN_STARTED,
      requestId: '',
    }),
    /login request identifier/,
  )

  assert.equal(
    store.getState(),
    previousState,
  )

  assert.equal(calls, 0)

  unsubscribe()
})

test('state transitions preserve previous snapshots', () => {
  const store = createAuthStore()

  const initialState = store.getState()

  beginLogin(store)

  const pendingState = store.getState()

  completeLogin(store)

  assert.equal(
    initialState.status,
    AUTH_STATUS.UNAUTHENTICATED,
  )

  assert.equal(
    pendingState.status,
    AUTH_STATUS.AUTHENTICATING,
  )

  assert.equal(
    pendingState.accessToken,
    null,
  )

  assert.equal(
    store.getState().status,
    AUTH_STATUS.AUTHENTICATED,
  )
})

test('independent stores do not share authentication state', () => {
  const first = createAuthStore()
  const second = createAuthStore()

  login(first)

  assert.equal(
    isAuthenticated(first.getState()),
    true,
  )

  assert.equal(
    isAuthenticated(second.getState()),
    false,
  )
})

test('independent stores do not share subscriptions', () => {
  const first = createAuthStore()
  const second = createAuthStore()

  let firstCalls = 0
  let secondCalls = 0

  const unsubscribeFirst = first.subscribe(() => {
    firstCalls += 1
  })

  const unsubscribeSecond = second.subscribe(() => {
    secondCalls += 1
  })

  beginLogin(first)

  assert.equal(firstCalls, 1)
  assert.equal(secondCalls, 0)

  unsubscribeFirst()
  unsubscribeSecond()
})

test('repeated subscription cleanup prevents retained listeners', () => {
  const store = createAuthStore()

  let calls = 0

  for (let index = 0; index < 1000; index += 1) {
    const unsubscribe = store.subscribe(() => {
      calls += 1
    })

    unsubscribe()
  }

  beginLogin(store)
  completeLogin(store)

  assert.equal(calls, 0)
})
