
import {
  authReducer,
  createInitialAuthState,
} from './sessionState.js'

export function createAuthStore() {
  let state = createInitialAuthState()

  const subscriptions = new Set()

  function getState() {
    return state
  }

  function subscribe(listener) {
    if (typeof listener !== 'function') {
      throw new TypeError(
        'A valid authentication state listener is required',
      )
    }

    const subscription = {
      listener,
    }

    subscriptions.add(subscription)

    return function unsubscribe() {
      subscriptions.delete(subscription)
    }
  }

  function dispatch(action) {
    const nextState = authReducer(
      state,
      action,
    )

    if (Object.is(nextState, state)) {
      return
    }

    state = nextState

    const currentSubscriptions = [
      ...subscriptions,
    ]

    for (const subscription of currentSubscriptions) {
      if (subscriptions.has(subscription)) {
        subscription.listener()
      }
    }
  }

  return Object.freeze({
    getState,
    subscribe,
    dispatch,
  })
}
