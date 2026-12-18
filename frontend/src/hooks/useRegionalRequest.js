
import {
  useEffect,
  useState,
  useCallback,
  useMemo,
} from 'react'

import { useAuth } from './useAuth.js'

import {
  REGIONAL_ROLES,
  getRegionalErrorMessage,
} from '../features/regional/regionalConfig.js'

const IDLE_STATE = Object.freeze({
  status: 'idle',
  data: null,
  error: null,
})

const LOADING_STATE = Object.freeze({
  status: 'loading',
  data: null,
  error: null,
})

export function useRegionalRequest(
  loader,
  selection = null,
  enabled = true,
) {
  const {
    user,
    request,
    isAuthenticated,
  } = useAuth()

  const [revision, setRevision] = useState(0)
  const [result, setResult] = useState(null)

  const userId = user?.user_id
  const role = user?.role_code

  const authorized =
    enabled &&
    isAuthenticated &&
    REGIONAL_ROLES.includes(role)

  const identity = useMemo(
    () => ({
      request,
      loader,
      selection,
      userId,
      role,
      revision,
      authorized,
    }),
    [
      request,
      loader,
      selection,
      userId,
      role,
      revision,
      authorized,
    ],
  )

  useEffect(() => {
    if (!identity.authorized) {
      return
    }

    const controller = new AbortController()
    let active = true

    async function load() {
      try {
        const data = await identity.loader(
          identity.request,
          identity.selection,
          controller.signal,
        )

        if (!active || controller.signal.aborted) {
          return
        }

        setResult({
          identity,
          state: {
            status: 'success',
            data,
            error: null,
          },
        })
      } catch (error) {
        if (!active || controller.signal.aborted) {
          return
        }

        setResult({
          identity,
          state: {
            status: 'error',
            data: null,
            error: getRegionalErrorMessage(error),
          },
        })
      }
    }

    void load()

    return () => {
      active = false
      controller.abort()
    }
  }, [identity])

  const retry = useCallback(() => {
    setRevision(current => current + 1)
  }, [])

  const state = !authorized
    ? IDLE_STATE
    : result?.identity === identity
      ? result.state
      : LOADING_STATE

  return {
    ...state,
    retry,
  }
}
