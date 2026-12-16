
import {
  validateLoginData,
  validateProfileData,
} from './sessionValidation.js'

export const AUTH_STATUS = Object.freeze({
  UNAUTHENTICATED: 'unauthenticated',
  AUTHENTICATING: 'authenticating',
  AUTHENTICATED: 'authenticated',
})

export const AUTH_ACTIONS = Object.freeze({
  LOGIN_STARTED: 'LOGIN_STARTED',
  LOGIN_SUCCEEDED: 'LOGIN_SUCCEEDED',
  LOGIN_FAILED: 'LOGIN_FAILED',
  PROFILE_UPDATED: 'PROFILE_UPDATED',
  LOGOUT: 'LOGOUT',
  SESSION_INVALIDATED: 'SESSION_INVALIDATED',
})

export function createInitialAuthState() {
  return Object.freeze({
    status: AUTH_STATUS.UNAUTHENTICATED,
    user: null,
    accessToken: null,
    requestId: null,
  })
}

function isValidRequestId(value) {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= 128 &&
    value.trim() === value
  )
}

function isCurrentLogin(state, action) {
  return (
    state.status === AUTH_STATUS.AUTHENTICATING &&
    state.requestId === action.requestId
  )
}

function isCurrentSession(state, action) {
  return (
    state.status === AUTH_STATUS.AUTHENTICATED &&
    state.requestId === action.requestId
  )
}

export function authReducer(state, action) {
  switch (action.type) {
    case AUTH_ACTIONS.LOGIN_STARTED: {
      if (!isValidRequestId(action.requestId)) {
        throw new Error(
          'A valid login request identifier is required',
        )
      }

      return Object.freeze({
        status: AUTH_STATUS.AUTHENTICATING,
        user: null,
        accessToken: null,
        requestId: action.requestId,
      })
    }

    case AUTH_ACTIONS.LOGIN_SUCCEEDED: {
      if (!isCurrentLogin(state, action)) {
        return state
      }

      try {
        const session = validateLoginData(action.data)

        return Object.freeze({
          status: AUTH_STATUS.AUTHENTICATED,
          user: session.user,
          accessToken: session.accessToken,
          requestId: state.requestId,
        })
      } catch {
        return createInitialAuthState()
      }
    }

    case AUTH_ACTIONS.LOGIN_FAILED: {
      if (!isCurrentLogin(state, action)) {
        return state
      }

      return createInitialAuthState()
    }

    case AUTH_ACTIONS.PROFILE_UPDATED: {
      if (!isCurrentSession(state, action)) {
        return state
      }

      try {
        const user = validateProfileData(action.data)

        if (
          user.user_id !== state.user.user_id ||
          user.role_code !== state.user.role_code
        ) {
          return createInitialAuthState()
        }

        return Object.freeze({
          ...state,
          user,
        })
      } catch {
        return createInitialAuthState()
      }
    }

    case AUTH_ACTIONS.LOGOUT: {
      return createInitialAuthState()
    }

    case AUTH_ACTIONS.SESSION_INVALIDATED: {
      if (!isCurrentSession(state, action)) {
        return state
      }

      return createInitialAuthState()
    }

    default:
      return state
  }
}

export function isAuthenticated(state) {
  return (
    state.status === AUTH_STATUS.AUTHENTICATED &&
    state.user !== null &&
    typeof state.accessToken === 'string' &&
    state.accessToken.length > 0
  )
}

export function hasRole(state, ...roles) {
  return (
    isAuthenticated(state) &&
    roles.includes(state.user.role_code)
  )
}
