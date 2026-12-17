
import test from 'node:test'
import assert from 'node:assert/strict'

import {
  MAX_NAME_LENGTH,
  NAME_ERROR_CODES,
  validateFirstName,
  validateLastName,
} from '../src/features/auth/nameValidation.js'

test('name length limit is correct', () => {
  assert.equal(MAX_NAME_LENGTH, 100)
})

const validNames = [
  ['ordinary name', 'Sita', 'Sita'],
  ['surrounding spaces', '  Sita  ', 'Sita'],
  ['Telugu name', '\u0C38\u0C40\u0C24', '\u0C38\u0C40\u0C24'],
  ['accented name', 'Élodie', 'Élodie'],
  ['Unicode normalization', 'E\u0301lodie', 'Élodie'],
  ['apostrophe', "O'Connor", "O'Connor"],
  ['hyphen', 'Mary-Jane', 'Mary-Jane'],
  ['internal spaces', 'Sita Devi', 'Sita Devi'],
  ['allowed joiner', 'A\u200DB', 'A\u200DB'],
  ['allowed non-joiner', 'A\u200CB', 'A\u200CB'],
  ['maximum length', 'A'.repeat(100), 'A'.repeat(100)],
  ['supplementary Unicode letters', '\u{10400}'.repeat(100),
    '\u{10400}'.repeat(100)],
  ['numeric name', '123', '123'],
]

for (const [label, input, expected] of validNames) {
  test(`first name accepts ${label}`, () => {
    assert.deepEqual(validateFirstName(input), {
      valid: true,
      value: expected,
      code: null,
      message: null,
    })
  })

  test(`last name accepts ${label}`, () => {
    assert.deepEqual(validateLastName(input), {
      valid: true,
      value: expected,
      code: null,
      message: null,
    })
  })
}

const missingNames = [
  ['undefined', undefined],
  ['null', null],
  ['empty string', ''],
  ['spaces only', '   '],
]

for (const [label, input] of missingNames) {
  test(`first name rejects ${label}`, () => {
    const result = validateFirstName(input)

    assert.equal(result.valid, false)
    assert.equal(result.value, null)
    assert.equal(
      result.code,
      NAME_ERROR_CODES.INVALID_FIRST_NAME,
    )
    assert.equal(result.message, 'First name is required.')
  })

  test(`last name accepts ${label} as null`, () => {
    assert.deepEqual(validateLastName(input), {
      valid: true,
      value: null,
      code: null,
      message: null,
    })
  })
}

const invalidNames = [
  ['number', 123],
  ['boolean', true],
  ['array', ['Sita']],
  ['object', { name: 'Sita' }],
  ['punctuation only', '@#$'],
  ['emoji only', '\u{1F600}'],
  ['combining mark only', '\u0301'],
  ['joiner only', '\u200D'],
  ['oversized name', 'A'.repeat(101)],
  ['oversized supplementary Unicode name',
    '\u{10400}'.repeat(101)],
  ['null character', 'Si\u0000ta'],
  ['tab', 'Si\tta'],
  ['leading tab', '\tSita'],
  ['newline', 'Si\nta'],
  ['C1 control character', 'Si\u0085ta'],
  ['zero-width space', 'Si\u200Bta'],
  ['bidirectional override', 'Si\u202Eta'],
  ['byte order mark', '\uFEFFSita'],
  ['malformed high surrogate', 'Si\uD800ta'],
  ['malformed low surrogate', 'Si\uDC00ta'],
]

for (const [label, input] of invalidNames) {
  test(`first name rejects ${label}`, () => {
    const result = validateFirstName(input)

    assert.equal(result.valid, false)
    assert.equal(result.value, null)
    assert.equal(
      result.code,
      NAME_ERROR_CODES.INVALID_FIRST_NAME,
    )
    assert.equal(typeof result.message, 'string')
    assert.ok(result.message.length > 0)
  })

  test(`last name rejects ${label}`, () => {
    const result = validateLastName(input)

    assert.equal(result.valid, false)
    assert.equal(result.value, null)
    assert.equal(
      result.code,
      NAME_ERROR_CODES.INVALID_LAST_NAME,
    )
    assert.equal(typeof result.message, 'string')
    assert.ok(result.message.length > 0)
  })
}

test('successful validation result is immutable', () => {
  assert.equal(
    Object.isFrozen(validateFirstName('Sita')),
    true,
  )
})

test('failed validation result is immutable', () => {
  assert.equal(
    Object.isFrozen(validateFirstName('')),
    true,
  )
})

test('optional name result is immutable', () => {
  assert.equal(
    Object.isFrozen(validateLastName('')),
    true,
  )
})

test('name error codes are immutable', () => {
  assert.equal(Object.isFrozen(NAME_ERROR_CODES), true)
})
