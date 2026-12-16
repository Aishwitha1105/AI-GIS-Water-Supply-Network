
export function createProtectedRequestManager() {
  const pending = new Map()

  function begin(externalSignal) {
    if (
      externalSignal !== undefined &&
      !(externalSignal instanceof AbortSignal)
    ) {
      throw new TypeError(
        'A valid cancellation signal is required',
      )
    }

    const controller = new AbortController()

    const operation = Object.freeze({
      signal: controller.signal,
    })

    function onExternalAbort() {
      cancel(operation)
    }

    function cleanup() {
      externalSignal?.removeEventListener(
        'abort',
        onExternalAbort,
      )
    }

    pending.set(operation, {
      controller,
      cleanup,
    })

    if (externalSignal?.aborted) {
      cancel(operation)
    } else {
      externalSignal?.addEventListener(
        'abort',
        onExternalAbort,
        { once: true },
      )
    }

    return operation
  }

  function complete(operation) {
    const entry = pending.get(operation)

    if (!entry) {
      return false
    }

    pending.delete(operation)

    entry.cleanup()

    return true
  }

  function cancel(operation) {
    const entry = pending.get(operation)

    if (!entry) {
      return false
    }

    pending.delete(operation)

    entry.cleanup()

    entry.controller.abort()

    return true
  }

  function cancelAll() {
    const operations = [...pending.keys()]

    for (const operation of operations) {
      cancel(operation)
    }
  }

  function isCurrent(operation) {
    return pending.has(operation)
  }

  function pendingCount() {
    return pending.size
  }

  return Object.freeze({
    begin,
    complete,
    cancel,
    cancelAll,
    isCurrent,
    pendingCount,
  })
}
