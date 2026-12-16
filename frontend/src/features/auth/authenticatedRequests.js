
import {
  isAuthenticated,
} from './sessionState.js'

import {
  createProtectedRequestManager,
} from './protectedRequestManager.js'

import {
  ApiError,
} from '../../utils/apiError.js'

function authenticationRequired() {
  return new ApiError(
    'Authentication is required.',
    {
      status: 401,
      code: 'AUTHENTICATION_REQUIRED',
    },
  )
}

function cancelledRequest() {
  return new ApiError(
    'The authenticated request was cancelled.',
    {
      code: 'REQUEST_CANCELLED',
    },
  )
}

export function createAuthenticatedRequests({
  apiClient,
  getState,
  protectedRequests = createProtectedRequestManager(),
  onSessionInvalid = () => {},
}) {
  if (
    !apiClient ||
    typeof apiClient.request !== 'function'
  ) {
    throw new Error(
      'A valid API client is required',
    )
  }

  if (typeof getState !== 'function') {
    throw new Error(
      'A valid authentication state reader is required',
    )
  }

  if (
    !protectedRequests ||
    typeof protectedRequests.begin !== 'function' ||
    typeof protectedRequests.complete !== 'function' ||
    typeof protectedRequests.isCurrent !== 'function' ||
    typeof protectedRequests.cancelAll !== 'function'
  ) {
    throw new Error(
      'A valid protected request manager is required',
    )
  }

  if (typeof onSessionInvalid !== 'function') {
    throw new Error(
      'A valid session invalidation handler is required',
    )
  }

  function isCurrentSession(session) {
    const currentState = getState()

    return (
      isAuthenticated(currentState) &&
      currentState.requestId === session.requestId &&
      currentState.accessToken === session.accessToken &&
      currentState.user.user_id === session.user.user_id &&
      currentState.user.role_code === session.user.role_code
    )
  }

  async function request(
    endpoint,
    options = {},
  ) {
    const session = getState()

    if (!isAuthenticated(session)) {
      throw authenticationRequired()
    }

    if (
      options === null ||
      typeof options !== 'object' ||
      Array.isArray(options)
    ) {
      throw new ApiError(
        'Invalid authenticated request options.',
        {
          code: 'INVALID_REQUEST_OPTIONS',
        },
      )
    }

    if (Object.hasOwn(options, 'token')) {
      throw new ApiError(
        'Access tokens are managed internally.',
        {
          code: 'TOKEN_OVERRIDE_NOT_ALLOWED',
        },
      )
    }

    const {
      method,
      body,
      query,
      signal,
    } = options

    if (
      signal !== undefined &&
      !(signal instanceof AbortSignal)
    ) {
      throw new ApiError(
        'Invalid authenticated request cancellation signal.',
        {
          code: 'INVALID_REQUEST_OPTIONS',
        },
      )
    }

    if (signal?.aborted) {
      throw cancelledRequest()
    }

    const operation = protectedRequests.begin(signal)

    function isActiveRequest() {
      return (
        !operation.signal.aborted &&
        protectedRequests.isCurrent(operation) &&
        isCurrentSession(session)
      )
    }

    try {
      if (!isActiveRequest()) {
        throw cancelledRequest()
      }

      const response = await apiClient.request(
        endpoint,
        {
          method,
          body,
          query,
          signal: operation.signal,
          token: session.accessToken,
        },
      )

      if (!isActiveRequest()) {
        throw cancelledRequest()
      }

      return response
    } catch (error) {
      if (!isActiveRequest()) {
        throw cancelledRequest()
      }

      if (error instanceof ApiError) {
        if (error.isSessionInvalid) {
          protectedRequests.complete(operation)

          onSessionInvalid(
            Object.freeze({
              requestId: session.requestId,
              code: error.code,
            }),
          )
        }

        throw error
      }

      throw new ApiError(
        'The authenticated request could not be completed.',
        {
          code: 'AUTHENTICATED_REQUEST_FAILED',
        },
      )
    } finally {
      protectedRequests.complete(operation)
    }
  }

  return Object.freeze({
    request,
  })
}
