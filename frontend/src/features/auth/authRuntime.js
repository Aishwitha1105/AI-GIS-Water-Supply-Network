
import {
  createAuthStore,
} from './authStore.js'

import {
  createAuthLifecycle,
} from './authLifecycle.js'

import {
  AUTH_STATUS,
  isAuthenticated,
  hasRole,
} from './sessionState.js'

import {
  ApiError,
} from '../../utils/apiError.js'

export function createAuthRuntime({
  authApi,
  apiClient,
} = {}) {
  const store = createAuthStore()

  let dispatching = false

  let previousState = null
  let publicSnapshot = null

  function dispatch(action) {
    dispatching = true

    try {
      store.dispatch(action)
    } finally {
      dispatching = false
    }
  }

  const lifecycle = createAuthLifecycle({
    authApi,
    apiClient,
    getState: store.getState,
    dispatch,
  })

  function ensureOperationAllowed() {
    if (dispatching) {
      throw new ApiError(
        'An authentication transition is in progress.',
        {
          code: 'AUTH_TRANSITION_IN_PROGRESS',
        },
      )
    }
  }

  function getSnapshot() {
    const state = store.getState()

    if (state !== previousState) {
      publicSnapshot = Object.freeze({
        status: state.status,
        user: state.user,
        isAuthenticated: isAuthenticated(state),
        isAuthenticating:
          state.status === AUTH_STATUS.AUTHENTICATING,
      })

      previousState = state
    }

    return publicSnapshot
  }

  async function login(email, password) {
    ensureOperationAllowed()

    return lifecycle.login(
      email,
      password,
    )
  }

  function logout() {
    ensureOperationAllowed()

    lifecycle.logout()
  }

  async function request(
    endpoint,
    options = {},
  ) {
    ensureOperationAllowed()

    return lifecycle.request(
      endpoint,
      options,
    )
  }

  function userHasRole(...roles) {
    return hasRole(
      store.getState(),
      ...roles,
    )
  }

  function cancelPendingRequests() {
    ensureOperationAllowed()

    lifecycle.cancelPendingRequests()
  }

  return Object.freeze({
    getSnapshot,
    subscribe: store.subscribe,
    login,
    logout,
    request,
    hasRole: userHasRole,
    cancelPendingRequests,
  })
}
