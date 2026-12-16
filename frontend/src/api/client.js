
import { validateApiBaseUrl } from '../config/env.js'
import { ApiError } from '../utils/apiError.js'

const ALLOWED_METHODS = new Set([
  'GET',
  'POST',
  'PUT',
  'PATCH',
  'DELETE',
])

function validateEndpoint(endpoint) {
  if (
    typeof endpoint !== 'string' ||
    !/^\/[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_.-]+)*$/.test(endpoint) ||
    endpoint.split('/').some(
      segment => segment === '.' || segment === '..',
    )
  ) {
    throw new ApiError('Invalid API endpoint', {
      code: 'INVALID_API_ENDPOINT',
    })
  }
}

function validateToken(token) {
  if (
    typeof token !== 'string' ||
    token.length > 4096 ||
    !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(token)
  ) {
    throw new ApiError('Invalid access token format', {
      code: 'INVALID_ACCESS_TOKEN_FORMAT',
    })
  }
}

function createRequestUrl(baseUrl, endpoint, query) {
  validateEndpoint(endpoint)

  const url = new URL(baseUrl + endpoint)

  if (query !== undefined) {
    if (
      query === null ||
      typeof query !== 'object' ||
      Array.isArray(query)
    ) {
      throw new ApiError('Invalid API query parameters', {
        code: 'INVALID_API_QUERY',
      })
    }

    for (const [key, value] of Object.entries(query)) {
      if (value === undefined || value === null) {
        continue
      }

      if (
        !/^[A-Za-z0-9_]+$/.test(key) ||
        !['string', 'number', 'boolean'].includes(typeof value) ||
        (typeof value === 'number' && !Number.isFinite(value))
      ) {
        throw new ApiError('Invalid API query parameter', {
          code: 'INVALID_API_QUERY',
        })
      }

      url.searchParams.set(key, String(value))
    }
  }

  return url
}

function readResponseMetadata(response) {
  return {
    requestId: response.headers.get('X-Request-ID'),
    retryAfter: response.headers.get('Retry-After'),
    rateLimit: response.headers.get('RateLimit-Limit'),
    rateLimitRemaining: response.headers.get('RateLimit-Remaining'),
    rateLimitReset: response.headers.get('RateLimit-Reset'),
  }
}

export function createApiClient({
  baseUrl,
  production = false,
  fetchImpl = globalThis.fetch,
  timeoutMs = 15000,
}) {
  const validatedBaseUrl = validateApiBaseUrl(
    baseUrl,
    production,
  )

  if (typeof fetchImpl !== 'function') {
    throw new Error('Fetch implementation is required')
  }

  if (
    !Number.isSafeInteger(timeoutMs) ||
    timeoutMs < 1 ||
    timeoutMs > 120000
  ) {
    throw new Error('Invalid API request timeout')
  }

  async function request(
    endpoint,
    {
      method = 'GET',
      token,
      body,
      query,
      signal,
    } = {},
  ) {
    if (!ALLOWED_METHODS.has(method)) {
      throw new ApiError('Unsupported HTTP method', {
        code: 'INVALID_HTTP_METHOD',
      })
    }

    if (method === 'GET' && body !== undefined) {
      throw new ApiError('GET requests cannot contain a body', {
        code: 'INVALID_REQUEST_BODY',
      })
    }

    const url = createRequestUrl(
      validatedBaseUrl,
      endpoint,
      query,
    )

    const headers = new Headers({
      Accept: 'application/json',
    })

    if (token !== undefined) {
      validateToken(token)
      headers.set('Authorization', `Bearer ${token}`)
    }

    let serializedBody

    if (body !== undefined) {
      try {
        serializedBody = JSON.stringify(body)

        if (serializedBody === undefined) {
          throw new Error('Invalid JSON body')
        }
      } catch {
        throw new ApiError('Request body cannot be serialized', {
          code: 'INVALID_REQUEST_BODY',
        })
      }

      headers.set('Content-Type', 'application/json')
    }

    const controller = new AbortController()
    let timedOut = false

    const cancelRequest = () => {
      controller.abort()
    }

    if (signal?.aborted) {
      throw new ApiError('Request was cancelled', {
        code: 'REQUEST_CANCELLED',
      })
    }

    signal?.addEventListener('abort', cancelRequest, {
      once: true,
    })

    const timer = setTimeout(() => {
      timedOut = true
      controller.abort()
    }, timeoutMs)

    try {
      const response = await fetchImpl(url.toString(), {
        method,
        headers,
        body: serializedBody,
        signal: controller.signal,
        credentials: 'omit',
        cache: 'no-store',
        redirect: 'error',
        referrerPolicy: 'no-referrer',
      })

      const metadata = readResponseMetadata(response)

      const contentType =
        response.headers.get('Content-Type') || ''

      if (
        !contentType.toLowerCase().startsWith('application/json')
      ) {
        throw new ApiError('Unexpected API response format', {
          status: response.status,
          code: 'INVALID_API_RESPONSE',
          requestId: metadata.requestId,
          retryAfter: metadata.retryAfter,
        })
      }

      let payload

      try {
        payload = await response.json()
      } catch (error) {
        if (controller.signal.aborted) {
          throw error
        }

        throw new ApiError('Invalid JSON response from server', {
          status: response.status,
          code: 'INVALID_API_RESPONSE',
          requestId: metadata.requestId,
        })
      }

      if (
        !payload ||
        typeof payload !== 'object' ||
        Array.isArray(payload)
      ) {
        throw new ApiError('Invalid API response structure', {
          status: response.status,
          code: 'INVALID_API_RESPONSE',
          requestId: metadata.requestId,
        })
      }

      const requestId =
        metadata.requestId ||
        (
          typeof payload.requestId === 'string'
            ? payload.requestId
            : null
        )

      if (!response.ok || payload.success !== true) {
        const errorCode =
          typeof payload.error?.code === 'string'
            ? payload.error.code
            : 'API_REQUEST_FAILED'

        const errorMessage =
          response.status >= 500
            ? 'The server could not complete the request'
            : typeof payload.error?.message === 'string'
              ? payload.error.message
              : 'The request could not be completed'

        throw new ApiError(errorMessage, {
          status: response.status,
          code: errorCode,
          requestId,
          details:
            response.status >= 500
              ? null
              : payload.error?.details ?? null,
          retryAfter: metadata.retryAfter,
        })
      }

      if (!Object.hasOwn(payload, 'data')) {
        throw new ApiError('API response data is missing', {
          status: response.status,
          code: 'INVALID_API_RESPONSE',
          requestId,
        })
      }

      return {
        data: payload.data,
        message:
          typeof payload.message === 'string'
            ? payload.message
            : null,
        status: response.status,
        ...metadata,
        requestId,
      }
    } catch (error) {
      if (error instanceof ApiError) {
        throw error
      }

      if (timedOut) {
        throw new ApiError('The request timed out', {
          code: 'REQUEST_TIMEOUT',
        })
      }

      if (controller.signal.aborted) {
        throw new ApiError('Request was cancelled', {
          code: 'REQUEST_CANCELLED',
        })
      }

      throw new ApiError(
        'Unable to communicate with the server',
        {
          code: 'NETWORK_ERROR',
        },
      )
    } finally {
      clearTimeout(timer)

      signal?.removeEventListener(
        'abort',
        cancelRequest,
      )
    }
  }

  return Object.freeze({ request })
}
