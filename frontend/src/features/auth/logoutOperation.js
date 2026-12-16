
import { AUTH_ACTIONS } from './sessionState.js'

export function createLogoutOperation({
  operations,
  dispatch,
}) {
  if (
    !operations ||
    typeof operations.cancel !== 'function'
  ) {
    throw new Error(
      'A valid authentication operation manager is required',
    )
  }

  if (typeof dispatch !== 'function') {
    throw new Error(
      'A valid authentication dispatcher is required',
    )
  }

  function logout() {
    operations.cancel()

    dispatch({
      type: AUTH_ACTIONS.LOGOUT,
    })
  }

  return Object.freeze({
    logout,
  })
}
