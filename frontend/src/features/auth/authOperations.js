
export function createAuthOperations() {
  let sequence = 0
  let currentOperation = null

  function cancel() {
    const previousOperation = currentOperation

    currentOperation = null

    if (previousOperation !== null) {
      previousOperation.controller.abort()
    }
  }

  function begin() {
    if (sequence >= Number.MAX_SAFE_INTEGER) {
      throw new Error(
        'Authentication operation identifier limit reached',
      )
    }

    cancel()

    sequence += 1

    const controller = new AbortController()

    const operation = Object.freeze({
      requestId: `auth-${sequence}`,
      signal: controller.signal,
    })

    currentOperation = {
      operation,
      controller,
    }

    return operation
  }

  function isCurrent(operation) {
    return (
      currentOperation !== null &&
      currentOperation.operation === operation &&
      !currentOperation.controller.signal.aborted
    )
  }

  function complete(operation) {
    if (!isCurrent(operation)) {
      return false
    }

    currentOperation = null

    return true
  }

  function hasPendingOperation() {
    return currentOperation !== null
  }

  return Object.freeze({
    begin,
    cancel,
    isCurrent,
    complete,
    hasPendingOperation,
  })
}
