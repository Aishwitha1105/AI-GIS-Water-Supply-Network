
import test from 'node:test'
import assert from 'node:assert/strict'

import {
  USER_ROLES,
  validatePublicUser,
  validateLoginData,
  validateProfileData,
} from '../src/features/auth/sessionValidation.js'

import { ApiError } from '../src/utils/apiError.js'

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

function assertInvalid(callback) {
  assert.throws(callback, error => {
    return (
      error instanceof ApiError &&
      error.code === 'INVALID_SESSION_RESPONSE'
    )
  })
}

test('accepts valid public user', () => {
  const user = validUser()

  assert.deepEqual(validatePublicUser(user), user)
})

for (const role of Object.values(USER_ROLES)) {
  test(`accepts supported role: ${role}`, () => {
    const user = validatePublicUser(
      validUser({ role_code: role }),
    )

    assert.equal(user.role_code, role)
  })
}

test('accepts maximum PostgreSQL bigint user ID', () => {
  const user = validatePublicUser(
    validUser({
      user_id: '9223372036854775807',
    }),
  )

  assert.equal(
    user.user_id,
    '9223372036854775807',
  )
})

const invalidIds = [
  ['missing', undefined],
  ['null', null],
  ['numeric', 1],
  ['zero', '0'],
  ['negative', '-1'],
  ['leading zero', '01'],
  ['decimal', '1.5'],
  ['overflow', '9223372036854775808'],
  ['whitespace', ' 1'],
  ['newline', '1\n'],
]

for (const [name, value] of invalidIds) {
  test(`rejects invalid user ID: ${name}`, () => {
    assertInvalid(() =>
      validatePublicUser(
        validUser({ user_id: value }),
      ),
    )
  })
}

const invalidUsers = [
  ['null user', null],
  ['array user', []],
  ['empty user', {}],
  ['unknown role', validUser({ role_code: 'owner' })],
  ['missing role', validUser({ role_code: undefined })],
  ['inactive user', validUser({ active: false })],
  ['nonboolean active', validUser({ active: 'true' })],
  ['missing email', validUser({ email: undefined })],
  ['invalid email', validUser({ email: 'invalid' })],
  ['oversized email', validUser({
    email: `${'a'.repeat(255)}@example.com`,
  })],
  ['email whitespace', validUser({
    email: ' user@example.com',
  })],
  ['email control character', validUser({
    email: 'user\u0000@example.com',
  })],
  ['missing timestamp', validUser({
    created_at: undefined,
  })],
  ['invalid timestamp', validUser({
    created_at: 'invalid-date',
  })],
  ['impossible date', validUser({
    created_at: '2026-02-30T00:00:00.000Z',
  })],
]

for (const [name, value] of invalidUsers) {
  test(`rejects ${name}`, () => {
    assertInvalid(() => validatePublicUser(value))
  })
}

test('validated user is immutable', () => {
  const user = validatePublicUser(validUser())

  assert.equal(Object.isFrozen(user), true)
})

test('does not retain unexpected user fields', () => {
  const user = validatePublicUser(
    validUser({
      password_hash: 'dummy-value',
      token_version: 1,
      unexpected: true,
    }),
  )

  assert.deepEqual(user, validUser())
  assert.equal('password_hash' in user, false)
  assert.equal('token_version' in user, false)
})

test('role constants are immutable', () => {
  assert.equal(Object.isFrozen(USER_ROLES), true)
})

test('accepts valid login data', () => {
  const session = validateLoginData(validLogin())

  assert.equal(
    session.accessToken,
    'test.payload.signature',
  )

  assert.equal(session.tokenType, 'Bearer')
  assert.deepEqual(session.user, validUser())
})

test('validated login session is immutable', () => {
  const session = validateLoginData(validLogin())

  assert.equal(Object.isFrozen(session), true)
  assert.equal(Object.isFrozen(session.user), true)
})

const invalidLogins = [
  ['null login data', null],
  ['array login data', []],
  ['missing login data', undefined],
  ['missing token', validLogin({
    access_token: undefined,
  })],
  ['empty token', validLogin({
    access_token: '',
  })],
  ['numeric token', validLogin({
    access_token: 123,
  })],
  ['malformed token', validLogin({
    access_token: 'invalid-token',
  })],
  ['empty token segment', validLogin({
    access_token: 'test..signature',
  })],
  ['oversized token', validLogin({
    access_token: `${'a'.repeat(4096)}.b.c`,
  })],
  ['token whitespace', validLogin({
    access_token: ' test.payload.signature',
  })],
  ['token newline', validLogin({
    access_token: 'test.payload.signature\n',
  })],
  ['invalid token type', validLogin({
    token_type: 'Basic',
  })],
  ['missing token type', validLogin({
    token_type: undefined,
  })],
  ['missing login user', validLogin({
    user: undefined,
  })],
  ['inactive login user', validLogin({
    user: validUser({ active: false }),
  })],
]

for (const [name, value] of invalidLogins) {
  test(`rejects ${name}`, () => {
    assertInvalid(() => validateLoginData(value))
  })
}

test('does not retain unexpected login fields', () => {
  const session = validateLoginData(
    validLogin({
      refresh_token: 'dummy-refresh-token',
      password: 'dummy-password',
    }),
  )

  assert.deepEqual(
    Object.keys(session).sort(),
    ['accessToken', 'tokenType', 'user'].sort(),
  )
})

test('accepts valid profile data', () => {
  const user = validateProfileData({
    user: validUser(),
  })

  assert.deepEqual(user, validUser())
  assert.equal(Object.isFrozen(user), true)
})

test('rejects missing profile user', () => {
  assertInvalid(() => validateProfileData({}))
})

test('rejects invalid profile data', () => {
  assertInvalid(() => validateProfileData(null))
})

test('rejects inactive profile user', () => {
  assertInvalid(() =>
    validateProfileData({
      user: validUser({ active: false }),
    }),
  )
})

const compatibleSessionEmails = [
  [
    'Unicode domain',
    'user@b\u00fccher.example',
  ],
  [
    'Unicode top-level domain',
    'user@example.\u0440\u0444',
  ],
  [
    'quoted ordinary local part',
    '"user"@example.com',
  ],
  [
    'quoted local part with space',
    '"first last"@example.com',
  ],
  [
    'quoted local part with at sign',
    '"user@test"@example.com',
  ],
  [
    'quoted consecutive dots',
    '"first..last"@example.com',
  ],
]

for (const [name, email] of compatibleSessionEmails) {
  test(`public user accepts backend-compatible ${name}`, () => {
    const user = validatePublicUser(
      validUser({ email }),
    )

    assert.equal(user.email, email)
    assert.equal(Object.isFrozen(user), true)
  })

  test(`login response accepts backend-compatible ${name}`, () => {
    const session = validateLoginData(
      validLogin({
        user: validUser({ email }),
      }),
    )

    assert.equal(session.user.email, email)
    assert.equal(Object.isFrozen(session), true)
    assert.equal(Object.isFrozen(session.user), true)
  })

  test(`profile response accepts backend-compatible ${name}`, () => {
    const user = validateProfileData({
      user: validUser({ email }),
    })

    assert.equal(user.email, email)
    assert.equal(Object.isFrozen(user), true)
  })
}

const invalidSessionEmails = [
  [
    'uppercase unnormalized email',
    'USER@EXAMPLE.COM',
  ],
  [
    'leading tab',
    '\tuser@example.com',
  ],
  [
    'trailing newline',
    'user@example.com\n',
  ],
  [
    'trailing space',
    'user@example.com ',
  ],
  [
    'consecutive unquoted dots',
    'first..last@example.com',
  ],
  [
    'missing top-level domain',
    'user@localhost',
  ],
  [
    'Unicode local part',
    'us\u00e9r@example.com',
  ],
  [
    'invalid domain label',
    'user@-example.com',
  ],
  [
    'internal control character',
    'user\u0000@example.com',
  ],
  [
    'multiple unquoted at signs',
    'user@test@example.com',
  ],
]

for (const [name, email] of invalidSessionEmails) {
  test(`session rejects ${name}`, () => {
    assertInvalid(() =>
      validatePublicUser(
        validUser({ email }),
      ),
    )
  })
}

// Stored public user identity validation.

const validStoredIdentities = [
  [
    'full name',
    'Sita',
    'Rao',
  ],
  [
    'optional last name',
    'Sita',
    null,
  ],
  [
    'legacy nullable identity',
    null,
    null,
  ],
  [
    'independently nullable first name',
    null,
    'Rao',
  ],
  [
    'normalized accented names',
    '\u00C9lodie',
    'Garc\u00EDa',
  ],
  [
    'Telugu name',
    '\u0C38\u0C40\u0C24',
    null,
  ],
  [
    'apostrophe and hyphen',
    'Anne-Marie',
    "O'Connor",
  ],
  [
    'internal spaces',
    'Mary Jane',
    'Van Dyke',
  ],
  [
    'permitted zero-width non-joiner',
    'A\u200CB',
    null,
  ],
  [
    'permitted zero-width joiner',
    'A\u200DB',
    null,
  ],
  [
    'maximum first name length',
    'A'.repeat(100),
    null,
  ],
  [
    'maximum last name length',
    'Sita',
    'B'.repeat(100),
  ],
  [
    'supplementary Unicode code points',
    '\u{10400}'.repeat(100),
    null,
  ],
  [
    'backend-compatible numeric content',
    '123',
    '456',
  ],
]

for (
  const [name, first_name, last_name]
  of validStoredIdentities
) {
  test(`public user accepts identity: ${name}`, () => {
    const input = validUser({
      first_name,
      last_name,
    })

    const user = validatePublicUser(input)

    assert.deepEqual(user, input)
    assert.equal(Object.isFrozen(user), true)
  })

  test(`login preserves identity: ${name}`, () => {
    const input = validUser({
      first_name,
      last_name,
    })

    const session = validateLoginData(
      validLogin({ user: input }),
    )

    assert.deepEqual(session.user, input)
    assert.equal(Object.isFrozen(session), true)
    assert.equal(Object.isFrozen(session.user), true)
  })

  test(`profile preserves identity: ${name}`, () => {
    const input = validUser({
      first_name,
      last_name,
    })

    const user = validateProfileData({
      user: input,
    })

    assert.deepEqual(user, input)
    assert.equal(Object.isFrozen(user), true)
  })
}

const invalidStoredNames = [
  ['undefined value', undefined],
  ['numeric value', 123],
  ['boolean value', true],
  ['array value', []],
  ['object value', {}],
  ['empty string', ''],
  ['whitespace only', '   '],
  ['leading whitespace', ' Sita'],
  ['trailing whitespace', 'Sita '],
  ['non-NFC Unicode', 'E\u0301lodie'],
  ['null control character', 'Si\u0000ta'],
  ['tab control character', 'Si\tta'],
  ['newline control character', 'Si\nta'],
  ['C1 control character', 'Si\u0085ta'],
  ['zero-width space', 'Si\u200Bta'],
  ['bidirectional override', 'Si\u202Eta'],
  ['byte order mark', 'Si\uFEFFta'],
  ['unpaired high surrogate', 'A\uD800'],
  ['unpaired low surrogate', 'A\uDC00'],
  ['oversized name', 'A'.repeat(101)],
  [
    'oversized supplementary Unicode name',
    '\u{10400}'.repeat(101),
  ],
  ['punctuation only', '---'],
  ['symbol only', '***'],
  ['emoji only', '\u{1F600}'],
  ['combining mark only', '\u0301'],
  ['zero-width joiner only', '\u200D'],
  ['zero-width non-joiner only', '\u200C'],
]

for (const field of ['first_name', 'last_name']) {
  for (const [name, value] of invalidStoredNames) {
    test(`public user rejects ${field}: ${name}`, () => {
      assertInvalid(() =>
        validatePublicUser(
          validUser({ [field]: value }),
        ),
      )
    })

    test(`login rejects ${field}: ${name}`, () => {
      assertInvalid(() =>
        validateLoginData(
          validLogin({
            user: validUser({ [field]: value }),
          }),
        ),
      )
    })

    test(`profile rejects ${field}: ${name}`, () => {
      assertInvalid(() =>
        validateProfileData({
          user: validUser({ [field]: value }),
        }),
      )
    })
  }
}

for (const field of ['first_name', 'last_name']) {
  test(`public user rejects missing ${field}`, () => {
    const input = validUser()

    delete input[field]

    assertInvalid(() => validatePublicUser(input))
  })

  test(`login rejects missing ${field}`, () => {
    const input = validUser()

    delete input[field]

    assertInvalid(() =>
      validateLoginData(
        validLogin({ user: input }),
      ),
    )
  })

  test(`profile rejects missing ${field}`, () => {
    const input = validUser()

    delete input[field]

    assertInvalid(() =>
      validateProfileData({ user: input }),
    )
  })

  test(`public user rejects inherited ${field}`, () => {
    const input = validUser()
    const value = input[field]

    delete input[field]

    Object.setPrototypeOf(input, {
      [field]: value,
    })

    assertInvalid(() => validatePublicUser(input))
  })
}

test('public user retains exactly seven permitted fields', () => {
  const user = validatePublicUser(
    validUser({
      password_hash: 'dummy-password-hash',
      token_version: 1,
      unexpected: true,
    }),
  )

  assert.deepEqual(
    Object.keys(user).sort(),
    [
      'user_id',
      'first_name',
      'last_name',
      'email',
      'role_code',
      'active',
      'created_at',
    ].sort(),
  )

  assert.deepEqual(user, validUser())
  assert.equal(Object.isFrozen(user), true)
})

test('validated identity is independent of input mutation', () => {
  const input = validUser()

  const user = validatePublicUser(input)

  input.first_name = 'Changed'
  input.last_name = 'Changed'

  assert.equal(user.first_name, 'Sita')
  assert.equal(user.last_name, 'Rao')
})

test('validated identity fields cannot be modified', () => {
  const user = validatePublicUser(validUser())

  assert.throws(() => {
    user.first_name = 'Changed'
  }, TypeError)

  assert.throws(() => {
    user.last_name = 'Changed'
  }, TypeError)

  assert.equal(user.first_name, 'Sita')
  assert.equal(user.last_name, 'Rao')
})

test('login and profile preserve identical public identity', () => {
  const input = validUser({
    first_name: '\u00C9lodie',
    last_name: 'Garc\u00EDa',
  })

  const session = validateLoginData(
    validLogin({ user: input }),
  )

  const profile = validateProfileData({
    user: input,
  })

  assert.deepEqual(session.user, profile)
  assert.deepEqual(profile, input)
})
