
import {
  useEffect,
  useState,
} from 'react'

import { useAuth } from './useAuth.js'

import {
  createNetworkApi,
} from '../api/networkApi.js'

const ALLOWED_ROLES = new Set([
  'admin',
  'municipality_officer',
  'field_engineer',
])

const INITIAL_STATE = Object.freeze({
  status: 'idle',
  networks: [],
  overview: null,
  networkId: null,
  error: null,
})

export function getNetworkErrorMessage(error) {
  if (error?.status === 403) {
    return 'You do not have permission to access network data.'
  }

  if (error?.status === 404) {
    return 'The requested network could not be found.'
  }

  if (error?.status === 429) {
    return 'Too many requests. Please try again later.'
  }

  switch (error?.code) {
    case 'NETWORK_ERROR':
      return 'Unable to connect to the network service.'

    case 'REQUEST_TIMEOUT':
      return 'The network request timed out. Please try again.'

    case 'INVALID_API_RESPONSE':
      return 'The server returned unexpected network data.'

    case 'UNSUPPORTED_COORDINATE_SYSTEM':
      return 'This network coordinate system is not supported.'

    default:
      return 'Unable to load network data. Please try again.'
  }
}

export function useNetworkOverview(
  selectedNetworkId = null,
) {
  const {
    request,
    user,
    isAuthenticated,
  } = useAuth()

  const [state, setState] =
    useState(INITIAL_STATE)

  const [revision, setRevision] =
    useState(0)

  const userId = user?.user_id
  const role = user?.role_code

  const enabled =
    isAuthenticated === true &&
    ALLOWED_ROLES.has(role)

  useEffect(() => {
    if (!enabled) {
      return
    }

    const controller = new AbortController()
    const { signal } = controller

    let active = true

    async function load() {
      setState({
        ...INITIAL_STATE,
        status: 'loading',
      })

      try {
        const api = createNetworkApi(request)

        const result = await api.listNetworks({
          signal,
        })

        if (!active || signal.aborted) {
          return
        }

        const networks = result.networks.filter(
          network =>
            network.is_synthetic === true &&
            network.coordinate_system ===
              'Local Cartesian metres',
        )

        if (networks.length === 0) {
          setState({
            ...INITIAL_STATE,
            status: 'empty',
          })

          return
        }

        const selected = selectedNetworkId
          ? networks.find(
              network =>
                network.network_id ===
                selectedNetworkId,
            )
          : networks[0]

        if (!selected) {
          setState({
            ...INITIAL_STATE,
            status: 'error',
            networks,
            error: 'The selected network is unavailable.',
          })

          return
        }

        const overview = await api.getOverview(
          selected.network_id,
          { signal },
        )

        if (!active || signal.aborted) {
          return
        }

        setState({
          status: 'success',
          networks,
          overview,
          networkId: selected.network_id,
          error: null,
        })
      } catch (error) {
        if (
          !active ||
          signal.aborted ||
          error?.code === 'REQUEST_CANCELLED'
        ) {
          return
        }

        setState({
          ...INITIAL_STATE,
          status: 'error',
          error: getNetworkErrorMessage(error),
        })
      }
    }

    void load()

    return () => {
      active = false
      controller.abort()
    }
  }, [
    enabled,
    request,
    userId,
    role,
    selectedNetworkId,
    revision,
  ])

  function retry() {
    setRevision(value => value + 1)
  }

  return {
    ...(enabled ? state : INITIAL_STATE),
    retry,
  }
}
