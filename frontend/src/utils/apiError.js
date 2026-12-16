
export class ApiError extends Error {
  constructor(
    message,
    {
      status = 0,
      code = 'API_ERROR',
      requestId = null,
      details = null,
      retryAfter = null,
    } = {},
  ) {
    super(message)

    this.name = 'ApiError'
    this.status = status
    this.code = code
    this.requestId = requestId
    this.details = details
    this.retryAfter = retryAfter
  }

  get isUnauthorized() {
    return this.status === 401
  }

  get isForbidden() {
    return this.status === 403
  }

  get isRateLimited() {
    return this.status === 429
  }

  get isServerError() {
    return this.status >= 500 && this.status <= 599
  }

  get isSessionInvalid() {
    return (
      this.status === 401 &&
      [
        'AUTHENTICATION_REQUIRED',
        'INVALID_AUTHORIZATION_HEADER',
        'INVALID_TOKEN',
        'TOKEN_EXPIRED',
        'TOKEN_REVOKED',
        'ACCOUNT_UNAVAILABLE',
      ].includes(this.code)
    )
  }
}
