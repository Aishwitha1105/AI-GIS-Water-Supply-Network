
import test from 'node:test'
import assert from 'node:assert/strict'

import {
  AUTH_FORM_LIMITS,
  AUTH_FORM_ERROR_CODES,
  validateEmail,
  validateLoginPassword,
  validateRegistrationPassword,
  validatePasswordConfirmation,
} from '../src/features/auth/authFormValidation.js'

const emoji = String.fromCodePoint(0x1F600)

function assertValid(result) {
  assert.equal(result.valid, true)
  assert.equal(result.code, null)
  assert.equal(result.message, null)
  assert.equal(Object.isFrozen(result), true)
}

function assertInvalid(result, expectedCode) {
  assert.equal(result.valid, false)
  assert.equal(result.code, expectedCode)
  assert.equal(typeof result.message, 'string')
  assert.ok(result.message.length > 0)
  assert.equal(Object.isFrozen(result), true)
}

// ==========================================
// 1. Authentication validation constants
// ==========================================

test('authentication form limits are correct', () => {
  assert.equal(AUTH_FORM_LIMITS.EMAIL_MAX_LENGTH, 254)
  assert.equal(AUTH_FORM_LIMITS.EMAIL_LOCAL_MAX_LENGTH, 64)
  assert.equal(AUTH_FORM_LIMITS.PASSWORD_MAX_BYTES, 72)
  assert.equal(
    AUTH_FORM_LIMITS.REGISTRATION_PASSWORD_MIN_LENGTH,
    15,
  )
})

test('authentication validation constants are immutable', () => {
  assert.equal(Object.isFrozen(AUTH_FORM_LIMITS), true)
  assert.equal(Object.isFrozen(AUTH_FORM_ERROR_CODES), true)
})

// ==========================================
// 2. Valid email addresses
// ==========================================

const validEmails = [
  ['ordinary email', 'user@example.com', 'user@example.com'],
  ['uppercase email', 'USER@EXAMPLE.COM', 'user@example.com'],
  ['surrounding spaces', '  user@example.com  ', 'user@example.com'],
  ['plus addressing', 'user+test@example.com', 'user+test@example.com'],
  ['subdomain', 'user@mail.example.com', 'user@mail.example.com'],
  ['dotted local part', 'first.last@example.com', 'first.last@example.com'],
  ['hyphenated domain', 'user@my-domain.com', 'user@my-domain.com'],
  ['numeric local part', '12345@example.com', '12345@example.com'],
  ['punycode domain', 'user@xn--bcher-kva.de', 'user@xn--bcher-kva.de'],
  ['64-character local part', `${'a'.repeat(64)}@example.com`, `${'a'.repeat(64)}@example.com`],
]

for (const [name, input, expected] of validEmails) {
  test(`email accepts ${name}`, () => {
    const result = validateEmail(input)

    assertValid(result)
    assert.equal(result.value, expected)
  })
}

// ==========================================
// 3. Missing and invalid email addresses
// ==========================================

for (const [name, input] of [
  ['undefined', undefined],
  ['null', null],
  ['empty string', ''],
  ['spaces only', '   '],
]) {
  test(`email rejects missing input: ${name}`, () => {
    const result = validateEmail(input)

    assertInvalid(result, 'EMAIL_REQUIRED')
    assert.equal(result.value, null)
  })
}

const invalidEmails = [
  ['number', 12345],
  ['boolean', true],
  ['object', {}],
  ['array', []],
  ['missing at sign', 'user.example.com'],
  ['multiple at signs', 'user@@example.com'],
  ['missing local part', '@example.com'],
  ['missing domain', 'user@'],
  ['internal space', 'first last@example.com'],
  ['domain space', 'user@exam ple.com'],
  ['leading local dot', '.user@example.com'],
  ['trailing local dot', 'user.@example.com'],
  ['consecutive local dots', 'first..last@example.com'],
  ['localhost domain', 'user@localhost'],
  ['leading domain hyphen', 'user@-example.com'],
  ['trailing domain hyphen', 'user@example-.com'],
  ['domain underscore', 'user@exam_ple.com'],
  ['empty domain label', 'user@example..com'],
  ['trailing domain dot', 'user@example.com.'],
  ['numeric top-level domain', 'user@example.123'],
  ['single-character top-level domain', 'user@example.c'],
  ['oversized local part', `${'a'.repeat(65)}@example.com`],
  ['oversized domain label', `user@${'a'.repeat(64)}.com`],
  ['non-ASCII local part', '\u00E9@example.com'],
]

for (const [name, input] of invalidEmails) {
  test(`email rejects ${name}`, () => {
    const result = validateEmail(input)

    assertInvalid(result, 'EMAIL_INVALID')
    assert.equal(result.value, null)
  })
}

// ==========================================
// 4. Email length boundaries
// ==========================================

const maximumEmail =
  `${'a'.repeat(64)}@` +
  `${'b'.repeat(63)}.` +
  `${'c'.repeat(63)}.` +
  `${'d'.repeat(57)}.com`

test('email accepts exactly 254 characters', () => {
  assert.equal(maximumEmail.length, 254)

  const result = validateEmail(maximumEmail)

  assertValid(result)
  assert.equal(result.value, maximumEmail)
})

test('email rejects 255 characters', () => {
  const oversizedEmail = maximumEmail.replace(
    '.com',
    'd.com',
  )

  assert.equal(oversizedEmail.length, 255)

  assertInvalid(
    validateEmail(oversizedEmail),
    'EMAIL_TOO_LONG',
  )
})

// ==========================================
// 5. Email control-character rejection
// ==========================================

for (const code of [0, 9, 10, 13, 31, 127, 128, 159]) {
  test(`email rejects control character ${code}`, () => {
    const input =
      'user' + String.fromCharCode(code) + '@example.com'

    assertInvalid(validateEmail(input), 'EMAIL_INVALID')
  })
}

// ==========================================
// 6. Login password validation
// ==========================================

const validLoginPasswords = [
  ['ordinary password', 'ExamplePassword123'],
  ['short existing password', 'abc'],
  ['single character', 'a'],
  ['surrounding spaces', '  ExamplePassword  '],
  ['whitespace-only input', '   '],
  ['72 ASCII bytes', 'a'.repeat(72)],
  ['72 Unicode bytes', emoji.repeat(18)],
]

for (const [name, password] of validLoginPasswords) {
  test(`login password accepts ${name}`, () => {
    const result = validateLoginPassword(password)

    assertValid(result)
    assert.equal(Object.hasOwn(result, 'value'), false)
  })
}

for (const [name, password] of [
  ['undefined', undefined],
  ['null', null],
  ['empty string', ''],
]) {
  test(`login password rejects missing input: ${name}`, () => {
    assertInvalid(
      validateLoginPassword(password),
      'PASSWORD_REQUIRED',
    )
  })
}

for (const [name, password] of [
  ['number', 12345],
  ['boolean', false],
  ['object', {}],
  ['array', []],
]) {
  test(`login password rejects invalid type: ${name}`, () => {
    assertInvalid(
      validateLoginPassword(password),
      'PASSWORD_INVALID',
    )
  })
}

for (const [name, password] of [
  ['73 ASCII bytes', 'a'.repeat(73)],
  ['76 Unicode bytes', emoji.repeat(19)],
  ['72 ASCII bytes plus space', 'a'.repeat(72) + ' '],
]) {
  test(`login password rejects ${name}`, () => {
    assertInvalid(
      validateLoginPassword(password),
      'PASSWORD_TOO_LONG',
    )
  })
}

for (const code of [0, 9, 10, 13, 31, 127]) {
  test(`login password rejects control character ${code}`, () => {
    assertInvalid(
      validateLoginPassword(
        'ExamplePassword' + String.fromCharCode(code),
      ),
      'PASSWORD_INVALID',
    )
  })
}

for (const code of [128, 159]) {
  test(`login password accepts backend-supported character ${code}`, () => {
    assertValid(
      validateLoginPassword(
        'ExamplePassword' + String.fromCharCode(code),
      ),
    )
  })
}

for (const code of [128, 159]) {
  test(`registration password accepts backend-supported character ${code}`, () => {
    assertValid(
      validateRegistrationPassword(
        'ExamplePassword123' + String.fromCharCode(code),
      ),
    )
  })
}

for (const code of [0, 9, 10, 13, 31, 127]) {
  test(`registration password rejects control character ${code}`, () => {
    assertInvalid(
      validateRegistrationPassword(
        'ExamplePassword123' + String.fromCharCode(code),
      ),
      'PASSWORD_INVALID',
    )
  })
}


// ==========================================
// 7. Registration password validation
// ==========================================

const validRegistrationPasswords = [
  ['ordinary password', 'ExamplePassword123'],
  ['exactly 15 characters', 'a'.repeat(15)],
  ['72 ASCII bytes', 'a'.repeat(72)],
  ['15 Unicode code points', emoji.repeat(15)],
  ['72 Unicode bytes', emoji.repeat(18)],
  ['surrounding spaces', '  ExamplePassword123  '],
  ['no composition requirement', 'a'.repeat(20)],
]

for (const [name, password] of validRegistrationPasswords) {
  test(`registration password accepts ${name}`, () => {
    assertValid(validateRegistrationPassword(password))
  })
}

const invalidRegistrationPasswords = [
  ['undefined', undefined, 'PASSWORD_REQUIRED'],
  ['null', null, 'PASSWORD_REQUIRED'],
  ['empty string', '', 'PASSWORD_REQUIRED'],
  ['number', 12345, 'PASSWORD_INVALID'],
  ['boolean', true, 'PASSWORD_INVALID'],
  ['object', {}, 'PASSWORD_INVALID'],
  ['14 characters', 'a'.repeat(14), 'PASSWORD_TOO_SHORT'],
  ['14 Unicode code points', emoji.repeat(14), 'PASSWORD_TOO_SHORT'],
  ['spaces only', ' '.repeat(15), 'PASSWORD_WHITESPACE_ONLY'],
  ['Unicode whitespace only', '\u00A0'.repeat(15), 'PASSWORD_WHITESPACE_ONLY'],
  ['73 ASCII bytes', 'a'.repeat(73), 'PASSWORD_TOO_LONG'],
  ['76 Unicode bytes', emoji.repeat(19), 'PASSWORD_TOO_LONG'],
  ['control character', 'a'.repeat(15) + String.fromCharCode(10), 'PASSWORD_INVALID'],
]

for (const [name, password, expectedCode] of invalidRegistrationPasswords) {
  test(`registration password rejects ${name}`, () => {
    assertInvalid(
      validateRegistrationPassword(password),
      expectedCode,
    )
  })
}

// ==========================================
// 8. Password confirmation
// ==========================================

const matchingPasswords = [
  ['ordinary password', 'ExamplePassword123'],
  ['password with spaces', '  ExamplePassword123  '],
  ['Unicode password', emoji.repeat(15)],
]

for (const [name, password] of matchingPasswords) {
  test(`password confirmation accepts matching ${name}`, () => {
    assertValid(
      validatePasswordConfirmation(password, password),
    )
  })
}

const invalidConfirmations = [
  ['empty confirmation', 'ExamplePassword123', '', 'PASSWORD_CONFIRMATION_REQUIRED'],
  ['null confirmation', 'ExamplePassword123', null, 'PASSWORD_CONFIRMATION_REQUIRED'],
  ['undefined confirmation', 'ExamplePassword123', undefined, 'PASSWORD_CONFIRMATION_REQUIRED'],
  ['numeric confirmation', 'ExamplePassword123', 12345, 'PASSWORD_CONFIRMATION_INVALID'],
  ['object confirmation', 'ExamplePassword123', {}, 'PASSWORD_CONFIRMATION_INVALID'],
  ['invalid original password type', 12345, 'ExamplePassword123', 'PASSWORD_CONFIRMATION_INVALID'],
  ['different password', 'ExamplePassword123', 'DifferentPassword123', 'PASSWORD_CONFIRMATION_MISMATCH'],
  ['case mismatch', 'ExamplePassword123', 'examplePassword123', 'PASSWORD_CONFIRMATION_MISMATCH'],
  ['additional space', 'ExamplePassword123', 'ExamplePassword123 ', 'PASSWORD_CONFIRMATION_MISMATCH'],
  ['removed spaces', '  ExamplePassword123  ', 'ExamplePassword123', 'PASSWORD_CONFIRMATION_MISMATCH'],
  ['Unicode normalization mismatch', '\u00E9', 'e\u0301', 'PASSWORD_CONFIRMATION_MISMATCH'],
]

for (const [name, password, confirmation, expectedCode] of invalidConfirmations) {
  test(`password confirmation rejects ${name}`, () => {
    assertInvalid(
      validatePasswordConfirmation(password, confirmation),
      expectedCode,
    )
  })
}

// ==========================================
// 9. Validation result safety
// ==========================================

test('password validation results never return credentials', () => {
  const password = 'SyntheticPassword123'

  const results = [
    validateLoginPassword(password),
    validateLoginPassword(''),
    validateRegistrationPassword(password),
    validateRegistrationPassword('short'),
    validatePasswordConfirmation(password, password),
    validatePasswordConfirmation(password, 'different'),
  ]

  for (const result of results) {
    assert.deepEqual(
      Object.keys(result),
      ['valid', 'code', 'message'],
    )

    assert.equal(Object.isFrozen(result), true)
    assert.equal(
      JSON.stringify(result).includes(password),
      false,
    )
  }
})

test('password confirmation does not replace registration validation', () => {
  assertValid(validatePasswordConfirmation('abc', 'abc'))

  assertInvalid(
    validateRegistrationPassword('abc'),
    'PASSWORD_TOO_SHORT',
  )
})

test('email validation returns only the expected result fields', () => {
  for (const result of [
    validateEmail('user@example.com'),
    validateEmail('invalid-email'),
  ]) {
    assert.deepEqual(
      Object.keys(result),
      ['valid', 'value', 'code', 'message'],
    )
  }
})

const backendCompatibleEmailCases = [
  [
    'Unicode domain',
    'user@b\u00fccher.example',
    'user@b\u00fccher.example',
  ],
  [
    'Unicode top-level domain',
    'user@example.\u0440\u0444',
    'user@example.\u0440\u0444',
  ],
  [
    'quoted ordinary local part',
    '"user"@example.com',
    '"user"@example.com',
  ],
  [
    'quoted local part with space',
    '"first last"@example.com',
    '"first last"@example.com',
  ],
  [
    'quoted local part with at sign',
    '"user@test"@example.com',
    '"user@test"@example.com',
  ],
  [
    'quoted consecutive dots',
    '"first..last"@example.com',
    '"first..last"@example.com',
  ],
  [
    'leading tab normalization',
    '\tuser@example.com',
    'user@example.com',
  ],
  [
    'trailing newline normalization',
    'user@example.com\n',
    'user@example.com',
  ],
]

for (const [
  name,
  input,
  expectedEmail,
] of backendCompatibleEmailCases) {
  test(`email accepts backend-compatible ${name}`, () => {
    const result = validateEmail(input)

    assert.equal(result.valid, true)
    assert.equal(result.value, expectedEmail)
    assert.equal(result.code, null)
    assert.equal(result.message, null)
    assert.equal(Object.isFrozen(result), true)
  })
}
