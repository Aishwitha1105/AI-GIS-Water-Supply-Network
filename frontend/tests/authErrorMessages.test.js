
import test from 'node:test'
import assert from 'node:assert/strict'

import { ApiError } from '../src/utils/apiError.js'

import {
  AUTH_ERROR_CONTEXT,
  getAuthErrorMessage,
} from '../src/features/auth/authErrorMessages.js'

const INTERNAL_MARKER = 'SYNTHETIC_INTERNAL_SECRET'

function createError(status, code) {
  return new ApiError(INTERNAL_MARKER, {
    status,
    code,
    requestId: 'synthetic-request-id',
    details: {
      internal: INTERNAL_MARKER,
    },
  })
}

function assertMessage(result, expectedMessage) {
  assert.deepEqual(result, {
    message: expectedMessage,
    cancelled: false,
  })

  assert.equal(Object.isFrozen(result), true)

  assert.equal(
    JSON.stringify(result).includes(INTERNAL_MARKER),
    false,
  )
}

// ==========================================
// 1. Authentication error contexts
// ==========================================

test('authentication error contexts are correct', () => {
  assert.deepEqual(AUTH_ERROR_CONTEXT, {
    LOGIN: 'login',
    REGISTRATION: 'registration',
    SESSION: 'session',
  })
})

test('authentication error contexts are immutable', () => {
  assert.equal(
    Object.isFrozen(AUTH_ERROR_CONTEXT),
    true,
  )
})

// ==========================================
// 2. Authentication and authorization errors
// ==========================================

const authenticationCases = [
  [
    'invalid credentials',
    401,
    'INVALID_CREDENTIALS',
    'login',
    'Invalid email or password.',
  ],
  [
    'unknown login unauthorized error',
    401,
    'UNKNOWN_ERROR',
    'login',
    'Invalid email or password.',
  ],
  [
    'registration conflict',
    409,
    'REGISTRATION_CONFLICT',
    'registration',
    'Unable to create an account with the supplied details.',
  ],
  [
    'unknown registration conflict',
    409,
    'UNKNOWN_ERROR',
    'registration',
    'Unable to create an account with the supplied details.',
  ],
  [
    'invalid login email',
    400,
    'INVALID_EMAIL',
    'login',
    'Enter a valid email address.',
  ],
  [
    'invalid registration email',
    400,
    'INVALID_EMAIL',
    'registration',
    'Enter a valid email address.',
  ],
  [
    'forbidden login operation',
    403,
    'FORBIDDEN',
    'login',
    'You do not have permission to perform this action.',
  ],
  [
    'forbidden session operation',
    403,
    'FORBIDDEN',
    'session',
    'You do not have permission to perform this action.',
  ],
]

for (const [
  name,
  status,
  code,
  context,
  expectedMessage,
] of authenticationCases) {
  test(`safe message for ${name}`, () => {
    assertMessage(
      getAuthErrorMessage(
        createError(status, code),
        context,
      ),
      expectedMessage,
    )
  })
}

// ==========================================
// 3. Network and response errors
// ==========================================

const networkCases = [
  [
    'network failure',
    'NETWORK_ERROR',
    'Unable to connect to the server. Check your connection and try again.',
  ],
  [
    'request timeout',
    'REQUEST_TIMEOUT',
    'The request timed out. Please try again.',
  ],
  [
    'invalid session response',
    'INVALID_SESSION_RESPONSE',
    'The server returned an unexpected response. Please try again.',
  ],
  [
    'invalid API response',
    'INVALID_API_RESPONSE',
    'The server returned an unexpected response. Please try again.',
  ],
]

for (const [
  name,
  code,
  expectedMessage,
] of networkCases) {
  test(`safe message for ${name}`, () => {
    assertMessage(
      getAuthErrorMessage(createError(0, code)),
      expectedMessage,
    )
  })
}

// ==========================================
// 4. Rate limiting
// ==========================================

for (const context of Object.values(AUTH_ERROR_CONTEXT)) {
  test(`rate limit message for ${context}`, () => {
    assertMessage(
      getAuthErrorMessage(
        createError(429, 'RATE_LIMITED'),
        context,
      ),
      'Too many attempts. Please try again later.',
    )
  })
}

// ==========================================
// 5. Server errors
// ==========================================

for (const status of [500, 501, 502, 503, 504, 599]) {
  test(`safe server error message for HTTP ${status}`, () => {
    assertMessage(
      getAuthErrorMessage(
        createError(status, 'INTERNAL_ERROR'),
      ),
      'The service is temporarily unavailable. Please try again later.',
    )
  })
}

// ==========================================
// 6. Cancelled requests
// ==========================================

for (const context of Object.values(AUTH_ERROR_CONTEXT)) {
  test(`cancelled request is suppressed for ${context}`, () => {
    const result = getAuthErrorMessage(
      createError(0, 'REQUEST_CANCELLED'),
      context,
    )

    assert.deepEqual(result, {
      message: null,
      cancelled: true,
    })

    assert.equal(Object.isFrozen(result), true)
  })
}

// ==========================================
// 7. Session invalidation
// ==========================================

const sessionInvalidationCodes = [
  'AUTHENTICATION_REQUIRED',
  'INVALID_AUTHORIZATION_HEADER',
  'INVALID_TOKEN',
  'TOKEN_EXPIRED',
  'TOKEN_REVOKED',
  'ACCOUNT_UNAVAILABLE',
]

for (const code of sessionInvalidationCodes) {
  test(`safe session invalidation message for ${code}`, () => {
    assertMessage(
      getAuthErrorMessage(
        createError(401, code),
        'session',
      ),
      'Your session has ended. Please sign in again.',
    )
  })
}

test('unknown unauthorized session error uses fallback', () => {
  assertMessage(
    getAuthErrorMessage(
      createError(401, 'UNKNOWN_ERROR'),
      'session',
    ),
    'Something went wrong. Please try again.',
  )
})

test('invalid credentials do not imply session invalidation', () => {
  assertMessage(
    getAuthErrorMessage(
      createError(401, 'INVALID_CREDENTIALS'),
      'session',
    ),
    'Something went wrong. Please try again.',
  )
})

test('session invalidation code requires unauthorized status', () => {
  assertMessage(
    getAuthErrorMessage(
      createError(400, 'TOKEN_EXPIRED'),
      'session',
    ),
    'Something went wrong. Please try again.',
  )
})

// ==========================================
// 8. Context-specific fallback messages
// ==========================================

const fallbackCases = [
  [
    'login',
    'Unable to sign in. Please try again.',
  ],
  [
    'registration',
    'Unable to create an account. Please try again.',
  ],
  [
    'session',
    'Something went wrong. Please try again.',
  ],
  [
    'unknown-context',
    'Something went wrong. Please try again.',
  ],
]

for (const [context, expectedMessage] of fallbackCases) {
  test(`ordinary error fallback for ${context}`, () => {
    assertMessage(
      getAuthErrorMessage(
        new Error(INTERNAL_MARKER),
        context,
      ),
      expectedMessage,
    )
  })

  test(`unknown API error fallback for ${context}`, () => {
    assertMessage(
      getAuthErrorMessage(
        createError(400, 'UNKNOWN_ERROR'),
        context,
      ),
      expectedMessage,
    )
  })
}

test('default error context is login', () => {
  assertMessage(
    getAuthErrorMessage(new Error(INTERNAL_MARKER)),
    'Unable to sign in. Please try again.',
  )
})

// ==========================================
// 9. Invalid error inputs
// ==========================================

for (const [name, input] of [
  ['undefined', undefined],
  ['null', null],
  ['string', INTERNAL_MARKER],
  ['number', 12345],
  ['boolean', false],
  ['plain object', {}],
  ['array', []],
]) {
  test(`safe fallback for invalid error input: ${name}`, () => {
    assertMessage(
      getAuthErrorMessage(input),
      'Unable to sign in. Please try again.',
    )
  })
}

test('plain objects cannot impersonate API errors', () => {
  assertMessage(
    getAuthErrorMessage({
      status: 401,
      code: 'TOKEN_EXPIRED',
      message: INTERNAL_MARKER,
      isSessionInvalid: true,
    }),
    'Unable to sign in. Please try again.',
  )
})

// ==========================================
// 10. Error precedence
// ==========================================

test('server status takes precedence over invalid email code', () => {
  assertMessage(
    getAuthErrorMessage(
      createError(500, 'INVALID_EMAIL'),
    ),
    'The service is temporarily unavailable. Please try again later.',
  )
})

test('rate limiting takes precedence over invalid email code', () => {
  assertMessage(
    getAuthErrorMessage(
      createError(429, 'INVALID_EMAIL'),
    ),
    'Too many attempts. Please try again later.',
  )
})

test('forbidden status takes precedence over network code', () => {
  assertMessage(
    getAuthErrorMessage(
      createError(403, 'NETWORK_ERROR'),
    ),
    'You do not have permission to perform this action.',
  )
})

test('registration conflict does not affect login context', () => {
  assertMessage(
    getAuthErrorMessage(
      createError(409, 'REGISTRATION_CONFLICT'),
      'login',
    ),
    'Unable to sign in. Please try again.',
  )
})

// ==========================================
// 11. Sensitive information protection
// ==========================================

test('error results expose only approved fields', () => {
  const errors = [
    createError(401, 'INVALID_CREDENTIALS'),
    createError(409, 'REGISTRATION_CONFLICT'),
    createError(500, 'INTERNAL_ERROR'),
    createError(0, 'NETWORK_ERROR'),
    createError(0, 'REQUEST_CANCELLED'),
    new Error(INTERNAL_MARKER),
    null,
  ]

  for (const error of errors) {
    const result = getAuthErrorMessage(error)

    assert.deepEqual(
      Object.keys(result),
      ['message', 'cancelled'],
    )

    assert.equal(Object.isFrozen(result), true)

    assert.equal(
      JSON.stringify(result).includes(INTERNAL_MARKER),
      false,
    )
  }
})

test('raw error metadata is not exposed', () => {
  const error = new ApiError(INTERNAL_MARKER, {
    status: 500,
    code: 'INTERNAL_ERROR',
    requestId: 'synthetic-private-request-id',
    retryAfter: '120',
    details: {
      password: INTERNAL_MARKER,
      token: INTERNAL_MARKER,
      database: INTERNAL_MARKER,
    },
  })

  const result = getAuthErrorMessage(error)
  const serialized = JSON.stringify(result)

  assert.equal(serialized.includes(INTERNAL_MARKER), false)
  assert.equal(
    serialized.includes('synthetic-private-request-id'),
    false,
  )

  for (const field of [
    'stack',
    'details',
    'status',
    'code',
    'requestId',
    'retryAfter',
    'password',
    'token',
  ]) {
    assert.equal(Object.hasOwn(result, field), false)
  }
})

test('error message mapping does not mutate the original error', () => {
  const error = createError(401, 'INVALID_CREDENTIALS')

  const original = {
    message: error.message,
    status: error.status,
    code: error.code,
    requestId: error.requestId,
    details: error.details,
  }

  getAuthErrorMessage(error)

  assert.equal(error.message, original.message)
  assert.equal(error.status, original.status)
  assert.equal(error.code, original.code)
  assert.equal(error.requestId, original.requestId)
  assert.equal(error.details, original.details)
})

test('invalid registration password returns safe policy message', () => {
  assertMessage(
    getAuthErrorMessage(
      createError(400, 'INVALID_PASSWORD'),
      'registration',
    ),
    'Password must contain at least 15 characters, must not exceed 72 UTF-8 bytes, and must not contain only whitespace or unsupported control characters.',
  )
})

test('invalid password does not impose registration policy on login', () => {
  assertMessage(
    getAuthErrorMessage(
      createError(400, 'INVALID_PASSWORD'),
      'login',
    ),
    'Unable to sign in. Please try again.',
  )
})

test('invalid password in session context uses safe fallback', () => {
  assertMessage(
    getAuthErrorMessage(
      createError(400, 'INVALID_PASSWORD'),
      'session',
    ),
    'Something went wrong. Please try again.',
  )
})

test('actual backend rate limit code returns safe message', () => {
  assertMessage(
    getAuthErrorMessage(
      createError(429, 'RATE_LIMIT_EXCEEDED'),
      'login',
    ),
    'Too many attempts. Please try again later.',
  )
})

test('actual backend authentication service busy code returns safe message', () => {
  assertMessage(
    getAuthErrorMessage(
      createError(503, 'AUTH_SERVICE_BUSY'),
      'registration',
    ),
    'The service is temporarily unavailable. Please try again later.',
  )
})

const registrationNameErrors = [
  [
    'INVALID_FIRST_NAME',
    'Enter a valid first name.',
  ],
  [
    'INVALID_LAST_NAME',
    'Enter a valid last name or leave it empty.',
  ],
]

for (const [code, expectedMessage] of registrationNameErrors) {
  test(`safe registration message for ${code}`, () => {
    const error = new ApiError(
      'Synthetic backend validation error',
      {
        status: 400,
        code,
      },
    )

    const result = getAuthErrorMessage(
      error,
      AUTH_ERROR_CONTEXT.REGISTRATION,
    )

    assert.deepEqual(result, {
      message: expectedMessage,
      cancelled: false,
    })
  })

  test(`${code} uses safe login fallback`, () => {
    const error = new ApiError(
      'Synthetic backend validation error',
      {
        status: 400,
        code,
      },
    )

    const result = getAuthErrorMessage(
      error,
      AUTH_ERROR_CONTEXT.LOGIN,
    )

    assert.deepEqual(result, {
      message: 'Unable to sign in. Please try again.',
      cancelled: false,
    })
  })

  test(`${code} uses safe session fallback`, () => {
    const error = new ApiError(
      'Synthetic backend validation error',
      {
        status: 400,
        code,
      },
    )

    const result = getAuthErrorMessage(
      error,
      AUTH_ERROR_CONTEXT.SESSION,
    )

    assert.deepEqual(result, {
      message: 'Something went wrong. Please try again.',
      cancelled: false,
    })
  })
}
