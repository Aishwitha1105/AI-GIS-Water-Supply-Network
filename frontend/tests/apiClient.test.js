import test from 'node:test'
import assert from 'node:assert/strict'
import { createApiClient } from '../src/api/client.js'
import { ApiError } from '../src/utils/apiError.js'
const baseUrl = 'http://127.0.0.1:5000/api'
const token = 'test.header.signature'
function json(payload, status = 200, headers = {}) {
  return new Response(JSON.stringify(payload), {
    status, headers: { 'Content-Type': 'application/json', ...headers },
  })
}
function client(fetchImpl, options = {}) {
  return createApiClient({ baseUrl, fetchImpl, ...options })
}
function rejectsCode(promise, code, status = 0) {
  return assert.rejects(promise, error =>
    error instanceof ApiError && error.code === code && error.status === status)
}
test('GET constructs safe request and preserves metadata', async () => {
  const api = client(async (url, options) => {
    assert.equal(url, baseUrl + '/network?zone_id=A&active=true&page=2')
    assert.equal(options.method, 'GET')
    assert.equal(options.headers.get('Authorization'), `Bearer ${token}`)
    assert.equal(options.headers.get('Accept'), 'application/json')
    assert.equal(options.credentials, 'omit')
    assert.equal(options.cache, 'no-store')
    assert.equal(options.redirect, 'error')
    assert.equal(options.referrerPolicy, 'no-referrer')
    assert.equal(options.body, undefined)
    return json({ success: true, data: { count: 1 }, requestId: 'test-id' }, 200,
      { 'X-Request-ID': 'test-id', 'RateLimit-Remaining': '119' })
  })
  const result = await api.request('/network', { token, query: { zone_id: 'A', active: true, page: 2, omitted: null } })
  assert.deepEqual(result.data, { count: 1 })
  assert.equal(result.requestId, 'test-id')
  assert.equal(result.rateLimitRemaining, '119')
})
test('POST serializes JSON without authorization when absent', async () => {
  const api = client(async (url, options) => {
    assert.equal(url, baseUrl + '/auth/register')
    assert.equal(options.method, 'POST')
    assert.equal(options.headers.get('Content-Type'), 'application/json')
    assert.equal(options.headers.has('Authorization'), false)
    assert.deepEqual(JSON.parse(options.body), { email: 'test@example.com', password: 'synthetic-test-value' })
    return json({ success: true, data: {}, message: 'Created' }, 201)
  })
  const result = await api.request('/auth/register', { method: 'POST', body: { email: 'test@example.com', password: 'synthetic-test-value' } })
  assert.equal(result.status, 201)
  assert.equal(result.message, 'Created')
})

const neverFetch = () => assert.fail('Invalid request reached fetch')
for (const endpoint of ['https://example.com/api', '//example.com', '/network/../auth', '/network/%2e%2e', '/network?x=1', '/network#x', '/network\n']) {
  test(`rejects unsafe endpoint ${JSON.stringify(endpoint)}`, async () => {
    await rejectsCode(client(neverFetch).request(endpoint), 'INVALID_API_ENDPOINT')
  })
}
for (const [name, options, code] of [
  ['method', { method: 'TRACE' }, 'INVALID_HTTP_METHOD'],
  ['GET body', { body: {} }, 'INVALID_REQUEST_BODY'],
  ['token', { token: 'invalid token' }, 'INVALID_ACCESS_TOKEN_FORMAT'],
  ['oversized token', { token: 'a'.repeat(4097) }, 'INVALID_ACCESS_TOKEN_FORMAT'],
  ['query array', { query: [] }, 'INVALID_API_QUERY'],
  ['query object value', { query: { x: {} } }, 'INVALID_API_QUERY'],
  ['query nonfinite number', { query: { x: Infinity } }, 'INVALID_API_QUERY'],
  ['query key', { query: { 'bad-key': 1 } }, 'INVALID_API_QUERY'],
  ['unserializable body', { method: 'POST', body: { x: 1n } }, 'INVALID_REQUEST_BODY'],
]) {
  test(`rejects invalid ${name}`, async () => {
    await rejectsCode(client(neverFetch).request('/network', options), code)
  })
}
for (const [status, code] of [[401, 'INVALID_CREDENTIALS'], [401, 'TOKEN_EXPIRED'], [401, 'TOKEN_REVOKED'], [403, 'ACCESS_DENIED'], [429, 'RATE_LIMIT_EXCEEDED'], [503, 'DATABASE_TIMEOUT']]) {
  test(`preserves HTTP ${status} ${code}`, async () => {
    const api = client(async () => json({ success: false, error: { code, message: 'Test error', details: { sample: true } }, requestId: 'test-id' }, status, { 'Retry-After': '60' }))
    await assert.rejects(api.request('/network'), error => {
      assert.ok(error instanceof ApiError)
      assert.equal(error.status, status)
      assert.equal(error.code, code)
      assert.equal(error.requestId, 'test-id')
      assert.equal(error.retryAfter, '60')
      assert.equal(error.isSessionInvalid, ['TOKEN_EXPIRED', 'TOKEN_REVOKED'].includes(code))
      assert.equal(error.isForbidden, status === 403)
      assert.equal(error.isRateLimited, status === 429)
      assert.equal(error.isServerError, status >= 500)
      assert.equal(error.message, status >= 500 ? 'The server could not complete the request' : 'Test error')
      assert.deepEqual(error.details, status >= 500 ? null : { sample: true })
      return true
    })
  })
}
for (const [name, makeResponse] of [
  ['non JSON', () => new Response('html')],
  ['malformed JSON', () => new Response('{', { headers: { 'Content-Type': 'application/json' } })],
  ['array response', () => json([])],
  ['missing data', () => json({ success: true })],
]) {
  test(`rejects ${name}`, async () => {
    await rejectsCode(client(async () => makeResponse()).request('/network'), 'INVALID_API_RESPONSE', 200)
  })
}
test('network failure does not retry POST', async () => {
  let calls = 0
  const api = client(async () => { calls++; throw new TypeError('mock network failure') })
  await rejectsCode(api.request('/auth/login', { method: 'POST', body: {} }), 'NETWORK_ERROR')
  assert.equal(calls, 1)
})
function waitingFetch(url, { signal }) {
  return new Promise((resolve, reject) => {
    if (signal.aborted) reject(signal.reason)
    else signal.addEventListener('abort', () => reject(signal.reason), { once: true })
  })
}
test('request timeout', async () => {
  await rejectsCode(client(waitingFetch, { timeoutMs: 20 }).request('/network'), 'REQUEST_TIMEOUT')
})
test('already cancelled request never reaches fetch', async () => {
  const controller = new AbortController()
  controller.abort()
  await rejectsCode(client(neverFetch).request('/network', { signal: controller.signal }), 'REQUEST_CANCELLED')
})
test('in-flight cancellation', async () => {
  const controller = new AbortController()
  const pending = client(waitingFetch).request('/network', { signal: controller.signal })
  controller.abort()
  await rejectsCode(pending, 'REQUEST_CANCELLED')
})
