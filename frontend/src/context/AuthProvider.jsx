
import {
  useEffect,
  useMemo,
  useSyncExternalStore,
} from 'react'

import { AuthContext } from './AuthContext.js'

export default function AuthProvider({
  children,
  runtime,
}) {
  const snapshot = useSyncExternalStore(
    runtime.subscribe,
    runtime.getSnapshot,
  )

  useEffect(() => {
    return () => {
      runtime.logout()
    }
  }, [runtime])

  const value = useMemo(
    () =>
      Object.freeze({
        status: snapshot.status,
        user: snapshot.user,
        isAuthenticated:
          snapshot.isAuthenticated,
        isAuthenticating:
          snapshot.isAuthenticating,
        hasRole: runtime.hasRole,
        login: runtime.login,
        logout: runtime.logout,
        request: runtime.request,
      }),
    [snapshot, runtime],
  )

  return (
    <AuthContext.Provider value={value}>
      {children}
    </AuthContext.Provider>
  )
}
