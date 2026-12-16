
import test from 'node:test'
import assert from 'node:assert/strict'

import { createServices } from '../src/api/services.js'

const developmentValues = {
  MODE: 'development',
  VITE_API_BASE_URL: 'http://127.0.0.1:5000/api',
}

test('creates validated application services', () => {
  const services = createServices(developmentValues)

  assert.equal(
    services.environment.apiBaseUrl,
    'http://127.0.0.1:5000/api',
  )

  assert.equal(
    typeof services.apiClient.request,
    'function',
  )

  assert.equal(typeof services.authApi.login, 'function')
  assert.equal(typeof services.authApi.register, 'function')
  assert.equal(typeof services.authApi.getProfile, 'function')
})

test('application services are immutable', () => {
  const services = createServices(developmentValues)

  assert.equal(Object.isFrozen(services), true)
  assert.equal(Object.isFrozen(services.environment), true)
  assert.equal(Object.isFrozen(services.apiClient), true)
  assert.equal(Object.isFrozen(services.authApi), true)
})

test('rejects missing API configuration', () => {
  assert.throws(() => {
    createServices({
      MODE: 'development',
    })
  })
})

test('rejects insecure production API configuration', () => {
  assert.throws(() => {
    createServices({
      MODE: 'production',
      VITE_API_BASE_URL: 'http://127.0.0.1:5000/api',
    })
  })
})

test('accepts HTTPS production API configuration', () => {
  const services = createServices({
    MODE: 'production',
    VITE_API_BASE_URL: 'https://example.com/api',
  })

  assert.equal(
    services.environment.apiBaseUrl,
    'https://example.com/api',
  )
})

test('accepts explicit local development build mode', () => {
  const services = createServices({
    MODE: 'local-development',
    VITE_API_BASE_URL: 'http://127.0.0.1:5000/api',
  })

  assert.equal(
    services.environment.apiBaseUrl,
    'http://127.0.0.1:5000/api',
  )
})

test('rejects remote HTTP in local development mode', () => {
  assert.throws(() => {
    createServices({
      MODE: 'local-development',
      VITE_API_BASE_URL: 'http://example.com/api',
    })
  })
})

test('service initialization does not send HTTP requests', () => {
  let requests = 0

  createServices(developmentValues, {
    fetchImpl: async () => {
      requests += 1
      throw new Error('Unexpected HTTP request')
    },
  })

  assert.equal(requests, 0)
})

test('authentication API uses centralized client', async () => {
  let capturedUrl
  let capturedOptions

  const services = createServices(developmentValues, {
    fetchImpl: async (url, options) => {
      capturedUrl = url
      capturedOptions = options

      return new Response(
        JSON.stringify({
          success: true,
          data: {
            user: {
              user_id: '1',
              role_code: 'admin',
              active: true,
            },
          },
        }),
        {
          status: 200,
          headers: {
            'Content-Type': 'application/json',
            'X-Request-ID': 'service-test-request',
          },
        },
      )
    },
  })

  const response = await services.authApi.getProfile(
    'test.payload.signature',
  )

  assert.equal(
    capturedUrl,
    'http://127.0.0.1:5000/api/auth/me',
  )

  assert.equal(capturedOptions.method, 'GET')

  assert.equal(
    capturedOptions.headers.get('Authorization'),
    'Bearer test.payload.signature',
  )

  assert.equal(response.status, 200)
  assert.equal(response.data.user.role_code, 'admin')
  assert.equal(response.requestId, 'service-test-request')
})

test('rejects invalid custom request timeout', () => {
  assert.throws(() => {
    createServices(developmentValues, {
      timeoutMs: 0,
    })
  })
})
