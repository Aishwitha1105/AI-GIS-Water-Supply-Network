
import { createEnvironment } from '../config/env.js'
import { createApiClient } from './client.js'
import { createAuthApi } from './authApi.js'

export function createServices(values, options = {}) {
  const environment = createEnvironment(values)

  const apiClient = createApiClient({
    baseUrl: environment.apiBaseUrl,
    production: values.MODE === 'production',
    fetchImpl: options.fetchImpl,
    timeoutMs: options.timeoutMs,
  })

  const authApi = createAuthApi(apiClient)

  return Object.freeze({
    environment,
    apiClient,
    authApi,
  })
}
