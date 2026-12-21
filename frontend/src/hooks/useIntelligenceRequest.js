
import {
  useEffect,
  useState,
  useMemo,
  useCallback,
} from 'react'

import { useAuth } from './useAuth.js'

import {
  STAFF_ROLES,
} from '../features/intelligence/intelligenceValidation.js'

const IDLE = Object.freeze({
  status: 'idle',
  data: null,
  error: null,
})

const LOADING = Object.freeze({
  status: 'loading',
  data: null,
  error: null,
})

function getErrorMessage(error) {
  if (error?.status === 403) {
    return 'You do not have access to this information.'
  }

  if (error?.status === 404) {
    return 'The selected research data is unavailable.'
  }

  if (error?.status === 429) {
    return 'Too many requests. Please wait before retrying.'
  }

  if (error?.code === 'INVALID_API_RESPONSE') {
    return 'The server returned incompatible research data.'
  }

  return 'Unable to retrieve the requested information.'
}

export function useIntelligenceRequest(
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
    STAFF_ROLES.includes(role)

  const identity = useMemo(
    () => ({
      loader,
      selection,
      request,
      userId,
      role,
      revision,
      authorized,
    }),
    [
      loader,
      selection,
      request,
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
            error: getErrorMessage(error),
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
    ? IDLE
    : result?.identity === identity
      ? result.state
      : LOADING

  return {
    ...state,
    retry,
  }
}

