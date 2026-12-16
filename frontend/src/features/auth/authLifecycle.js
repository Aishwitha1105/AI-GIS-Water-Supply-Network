
import {
  AUTH_ACTIONS,
  AUTH_STATUS,
  isAuthenticated,
} from './sessionState.js'

import {
  createAuthOperations,
} from './authOperations.js'

import {
  createProtectedRequestManager,
} from './protectedRequestManager.js'

import {
  createLoginOperation,
} from './loginOperation.js'

import {
  createLogoutOperation,
} from './logoutOperation.js'

import {
  createAuthenticatedRequests,
} from './authenticatedRequests.js'

import {
  ApiError,
} from '../../utils/apiError.js'

export function createAuthLifecycle({
  authApi,
  apiClient,
  getState,
  dispatch,
}) {
  if (typeof getState !== 'function') {
    throw new Error(
      'A valid authentication state reader is required',
    )
  }

  if (typeof dispatch !== 'function') {
    throw new Error(
      'A valid authentication dispatcher is required',
    )
  }

  const operations = createAuthOperations()

  const protectedRequests =
    createProtectedRequestManager()

  let transitioning = false

  function transitionError() {
    return new ApiError(
      'An authentication transition is in progress.',
      {
        code: 'AUTH_TRANSITION_IN_PROGRESS',
      },
    )
  }

  function lifecycleDispatch(action) {
    dispatch(action)

    if (
      action.type === AUTH_ACTIONS.LOGIN_STARTED ||
      action.type === AUTH_ACTIONS.LOGOUT
    ) {
      protectedRequests.cancelAll()
    }
  }

  function invalidateSession({ requestId }) {
    if (transitioning) {
      return false
    }

    const currentState = getState()

    if (
      !isAuthenticated(currentState) ||
      currentState.requestId !== requestId
    ) {
      return false
    }

    transitioning = true

    try {
      dispatch({
        type: AUTH_ACTIONS.SESSION_INVALIDATED,
        requestId,
      })

      protectedRequests.cancelAll()

      return true
    } finally {
      transitioning = false
    }
  }

  const loginService = createLoginOperation({
    authApi,
    operations,
    dispatch: lifecycleDispatch,
  })

  const logoutService = createLogoutOperation({
    operations,
    dispatch: lifecycleDispatch,
  })

  const requestService =
    createAuthenticatedRequests({
      apiClient,
      getState,
      protectedRequests,
      onSessionInvalid: invalidateSession,
    })

  async function login(email, password) {
    if (transitioning) {
      throw transitionError()
    }

    transitioning = true

    let result

    try {
      result = loginService.login(
        email,
        password,
      )
    } finally {
      transitioning = false
    }

    return result
  }

  function logout() {
    if (transitioning) {
      throw transitionError()
    }

    transitioning = true

    try {
      logoutService.logout()
    } finally {
      transitioning = false
    }
  }

  async function request(
    endpoint,
    options = {},
  ) {
    if (transitioning) {
      throw transitionError()
    }

    return requestService.request(
      endpoint,
      options,
    )
  }

  function cancelPendingRequests() {
    if (transitioning) {
      throw transitionError()
    }

    transitioning = true

    try {
      protectedRequests.cancelAll()
    } finally {
      transitioning = false
    }
  }

  function getStatus() {
    return Object.freeze({
      status: getState().status,
      isAuthenticating:
        getState().status ===
        AUTH_STATUS.AUTHENTICATING,
      pendingLogin:
        operations.hasPendingOperation(),
      pendingProtectedRequests:
        protectedRequests.pendingCount(),
    })
  }

  return Object.freeze({
    login,
    logout,
    request,
    cancelPendingRequests,
    getStatus,
  })
}
