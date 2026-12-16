
export function validateApiBaseUrl(value, production = false) {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new Error('VITE_API_BASE_URL is required')
  }

  if (value !== value.trim()) {
    throw new Error('API base URL contains unexpected whitespace')
  }

  let url

  try {
    url = new URL(value)
  } catch {
    throw new Error('Invalid API base URL')
  }

  if (!['http:', 'https:'].includes(url.protocol)) {
    throw new Error('Unsupported API URL protocol')
  }

  if (url.username || url.password) {
    throw new Error('API URL must not contain credentials')
  }

  if (value.includes('?') || value.includes('#')) {
    throw new Error('API URL must not contain a query or fragment')
  }

  if (url.pathname !== '/api') {
    throw new Error('API base URL must end with /api')
  }

  if (production && url.protocol !== 'https:') {
    throw new Error('Production API connections require HTTPS')
  }

  if (!production && url.protocol === 'http:') {
    const localHosts = [
      'localhost',
      '127.0.0.1',
      '[::1]',
    ]

    if (!localHosts.includes(url.hostname)) {
      throw new Error('HTTP API connections must remain local')
    }
  }

  return url.origin + '/api'
}

export function createEnvironment(values) {
  return Object.freeze({
    apiBaseUrl: validateApiBaseUrl(
      values.VITE_API_BASE_URL,
      values.MODE === 'production',
    ),
  })
}
