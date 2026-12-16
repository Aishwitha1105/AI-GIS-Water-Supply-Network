
import { createServices } from './services.js'

const services = createServices(import.meta.env)

export const environment = services.environment

export const apiClient = services.apiClient

export const authApi = services.authApi
