
import {
  useEffect,
  useState,
} from 'react'

import { useAuth } from './useAuth.js'

import {
  createNetworkApi,
} from '../api/networkApi.js'

import {
  getNetworkErrorMessage,
} from './useNetworkOverview.js'

const ALLOWED_ROLES = new Set([
  'admin',
  'municipality_officer',
  'field_engineer',
])

const INITIAL_STATE = Object.freeze({
  status: 'idle',
  map: null,
  error: null,
})

export function useNetworkMap(networkId) {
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
    ALLOWED_ROLES.has(role) &&
    typeof networkId === 'string' &&
    networkId.length > 0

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

        const map = await api.getMap(
          networkId,
          { signal },
        )

        if (!active || signal.aborted) {
          return
        }

        setState({
          status: 'success',
          map,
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
          status: 'error',
          map: null,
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
    networkId,
    userId,
    role,
    revision,
  ])

  function retry() {
    setRevision(value => value + 1)
  }

  const matchesNetwork =
    state.map === null ||
    state.map.network.network_id === networkId

  return {
    ...(
      enabled && matchesNetwork
        ? state
        : INITIAL_STATE
    ),
    retry,
  }
}
