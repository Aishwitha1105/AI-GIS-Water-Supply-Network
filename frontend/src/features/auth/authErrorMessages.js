
import { ApiError } from '../../utils/apiError.js'

export const AUTH_ERROR_CONTEXT = Object.freeze({
  LOGIN: 'login',
  REGISTRATION: 'registration',
  SESSION: 'session',
})

const MESSAGES = Object.freeze({
  DEFAULT:
    'Something went wrong. Please try again.',

  LOGIN_FAILED:
    'Unable to sign in. Please try again.',

  REGISTRATION_FAILED:
    'Unable to create an account. Please try again.',

  INVALID_CREDENTIALS:
    'Invalid email or password.',

  INVALID_EMAIL:
    'Enter a valid email address.',

  REGISTRATION_CONFLICT:
    'Unable to create an account with the supplied details.',

  NETWORK_ERROR:
    'Unable to connect to the server. Check your connection and try again.',

  REQUEST_TIMEOUT:
    'The request timed out. Please try again.',

  RATE_LIMITED:
    'Too many attempts. Please try again later.',

  SESSION_ENDED:
    'Your session has ended. Please sign in again.',

  FORBIDDEN:
    'You do not have permission to perform this action.',

  SERVER_ERROR:
    'The service is temporarily unavailable. Please try again later.',

  INVALID_RESPONSE:
    'The server returned an unexpected response. Please try again.',
    INVALID_PASSWORD:
    'Password must contain at least 15 characters, must not exceed 72 UTF-8 bytes, and must not contain only whitespace or unsupported control characters.',
})

function createResult(message, cancelled = false) {
  return Object.freeze({
    message,
    cancelled,
  })
}

function getFallbackMessage(context) {
  switch (context) {
    case AUTH_ERROR_CONTEXT.LOGIN:
      return MESSAGES.LOGIN_FAILED

    case AUTH_ERROR_CONTEXT.REGISTRATION:
      return MESSAGES.REGISTRATION_FAILED

    default:
      return MESSAGES.DEFAULT
  }
}

export function getAuthErrorMessage(
  error,
  context = AUTH_ERROR_CONTEXT.LOGIN,
) {
  if (!(error instanceof ApiError)) {
    return createResult(getFallbackMessage(context))
  }

  if (error.code === 'REQUEST_CANCELLED') {
    return createResult(null, true)
  }

  if (error.status >= 500 && error.status <= 599) {
    return createResult(MESSAGES.SERVER_ERROR)
  }

  if (error.status === 429) {
    return createResult(MESSAGES.RATE_LIMITED)
  }

  if (error.isSessionInvalid) {
    return createResult(MESSAGES.SESSION_ENDED)
  }

  if (error.status === 403) {
    return createResult(MESSAGES.FORBIDDEN)
  }

  if (
    context === AUTH_ERROR_CONTEXT.LOGIN &&
    error.status === 401
  ) {
    return createResult(MESSAGES.INVALID_CREDENTIALS)
  }

  if (
    context === AUTH_ERROR_CONTEXT.REGISTRATION &&
    error.status === 409
  ) {
    return createResult(MESSAGES.REGISTRATION_CONFLICT)
  }

  switch (error.code) {
    case 'INVALID_FIRST_NAME':
  if (context === AUTH_ERROR_CONTEXT.REGISTRATION) {
    return createResult(
      'Enter a valid first name.',
    )
  }

  return createResult(getFallbackMessage(context))

case 'INVALID_LAST_NAME':
  if (context === AUTH_ERROR_CONTEXT.REGISTRATION) {
    return createResult(
      'Enter a valid last name or leave it empty.',
    )
  }

  return createResult(getFallbackMessage(context))
    case 'INVALID_EMAIL':
      return createResult(MESSAGES.INVALID_EMAIL)

    case 'NETWORK_ERROR':
      return createResult(MESSAGES.NETWORK_ERROR)

    case 'REQUEST_TIMEOUT':
      return createResult(MESSAGES.REQUEST_TIMEOUT)

    case 'INVALID_SESSION_RESPONSE':
    case 'INVALID_API_RESPONSE':
      return createResult(MESSAGES.INVALID_RESPONSE)
    case 'INVALID_PASSWORD':
      if (context === AUTH_ERROR_CONTEXT.REGISTRATION) {
        return createResult(MESSAGES.INVALID_PASSWORD)
      }

      return createResult(getFallbackMessage(context))
    default:
      return createResult(getFallbackMessage(context))
  }
}
