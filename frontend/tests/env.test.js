
import test from 'node:test'
import assert from 'node:assert/strict'

import {
  validateApiBaseUrl,
  createEnvironment,
} from '../src/config/env.js'

const validDevelopmentUrls = [
  'http://127.0.0.1:5000/api',
  'http://localhost:5000/api',
  'http://[::1]:5000/api',
  'https://example.com/api',
]

for (const url of validDevelopmentUrls) {
  test(`accepts valid development URL: ${url}`, () => {
    assert.equal(
      validateApiBaseUrl(url),
      url,
    )
  })
}

const invalidUrls = [
  undefined,
  null,
  '',
  '   ',
  'not-a-url',
  '/api',
  'ftp://localhost/api',
  'file:///api',
  'http://example.com/api',
  'http://localhost:5000',
  'http://localhost:5000/api/',
  'http://localhost:5000/other',
  'http://localhost:5000/api?debug=true',
  'http://localhost:5000/api#fragment',
  'http://user:password@localhost:5000/api',
  ' http://localhost:5000/api',
  'http://localhost:5000/api ',
]

for (const url of invalidUrls) {
  test(`rejects invalid API URL: ${String(url)}`, () => {
    assert.throws(() => {
      validateApiBaseUrl(url)
    })
  })
}

test('production rejects HTTP API URLs', () => {
  assert.throws(() => {
    validateApiBaseUrl(
      'http://127.0.0.1:5000/api',
      true,
    )
  }, /HTTPS/)
})

test('production accepts HTTPS API URLs', () => {
  assert.equal(
    validateApiBaseUrl(
      'https://example.com/api',
      true,
    ),
    'https://example.com/api',
  )
})

test('creates validated environment configuration', () => {
  const environment = createEnvironment({
    VITE_API_BASE_URL: 'http://127.0.0.1:5000/api',
    MODE: 'development',
  })

  assert.deepEqual(environment, {
    apiBaseUrl: 'http://127.0.0.1:5000/api',
  })
})

test('environment configuration is immutable', () => {
  const environment = createEnvironment({
    VITE_API_BASE_URL: 'http://localhost:5000/api',
    MODE: 'development',
  })

  assert.equal(Object.isFrozen(environment), true)

  assert.throws(() => {
    environment.apiBaseUrl = 'https://example.com/api'
  }, TypeError)
})

test('production environment rejects insecure API URL', () => {
  assert.throws(() => {
    createEnvironment({
      VITE_API_BASE_URL: 'http://localhost:5000/api',
      MODE: 'production',
    })
  }, /HTTPS/)
})

test('environment rejects missing API configuration', () => {
  assert.throws(() => {
    createEnvironment({
      MODE: 'development',
    })
  }, /required/)
})
