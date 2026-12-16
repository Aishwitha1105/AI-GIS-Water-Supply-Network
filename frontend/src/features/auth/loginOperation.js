
import { AUTH_ACTIONS } from './sessionState.js'

import {
  validateLoginData,
} from './sessionValidation.js'

import { ApiError } from '../../utils/apiError.js'

function cancelledLogin() {
  return new ApiError(
    'The login operation was cancelled.',
    {
      code: 'REQUEST_CANCELLED',
    },
  )
}

export function createLoginOperation({
  authApi,
  operations,
  dispatch,
}) {
  if (
    !authApi ||
    typeof authApi.login !== 'function'
  ) {
    throw new Error(
      'A valid authentication API is required',
    )
  }

  if (
    !operations ||
    typeof operations.begin !== 'function' ||
    typeof operations.isCurrent !== 'function' ||
    typeof operations.complete !== 'function'
  ) {
    throw new Error(
      'A valid authentication operation manager is required',
    )
  }

  if (typeof dispatch !== 'function') {
    throw new Error(
      'A valid authentication dispatcher is required',
    )
  }

  async function login(email, password) {
    const operation = operations.begin()

    const { requestId, signal } = operation

    dispatch({
      type: AUTH_ACTIONS.LOGIN_STARTED,
      requestId,
    })

    try {
      const response = await authApi.login(
        email,
        password,
        { signal },
      )

      if (!operations.isCurrent(operation)) {
        throw cancelledLogin()
      }

      const session = validateLoginData(
        response?.data,
      )

      dispatch({
        type: AUTH_ACTIONS.LOGIN_SUCCEEDED,
        requestId,
        data: {
          access_token: session.accessToken,
          token_type: session.tokenType,
          user: session.user,
        },
      })

      return session.user
    } catch (error) {
      if (!operations.isCurrent(operation)) {
        throw cancelledLogin()
      }

      dispatch({
        type: AUTH_ACTIONS.LOGIN_FAILED,
        requestId,
      })

      if (error instanceof ApiError) {
        throw error
      }

      throw new ApiError(
        'The login operation could not be completed.',
        {
          code: 'LOGIN_OPERATION_FAILED',
        },
      )
    } finally {
      operations.complete(operation)
    }
  }

  return Object.freeze({
    login,
  })
}
