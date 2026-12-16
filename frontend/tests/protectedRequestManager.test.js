
import test from 'node:test'
import assert from 'node:assert/strict'

import {
  createProtectedRequestManager,
} from '../src/features/auth/protectedRequestManager.js'

test('manager starts without pending requests', () => {
  const manager = createProtectedRequestManager()

  assert.equal(manager.pendingCount(), 0)
})

test('manager interface is immutable', () => {
  const manager = createProtectedRequestManager()

  assert.equal(Object.isFrozen(manager), true)
})

test('begin creates a tracked request', () => {
  const manager = createProtectedRequestManager()

  const operation = manager.begin()

  assert.equal(manager.pendingCount(), 1)
  assert.equal(manager.isCurrent(operation), true)
})

test('operation interface is immutable', () => {
  const manager = createProtectedRequestManager()

  const operation = manager.begin()

  assert.equal(Object.isFrozen(operation), true)
})

test('operation exposes valid cancellation signal', () => {
  const manager = createProtectedRequestManager()

  const operation = manager.begin()

  assert.equal(
    operation.signal instanceof AbortSignal,
    true,
  )

  assert.equal(operation.signal.aborted, false)
})

test('multiple requests remain independently active', () => {
  const manager = createProtectedRequestManager()

  const first = manager.begin()
  const second = manager.begin()
  const third = manager.begin()

  assert.equal(manager.pendingCount(), 3)

  assert.equal(manager.isCurrent(first), true)
  assert.equal(manager.isCurrent(second), true)
  assert.equal(manager.isCurrent(third), true)

  assert.notEqual(first.signal, second.signal)
  assert.notEqual(second.signal, third.signal)
})

test('completion removes only matching request', () => {
  const manager = createProtectedRequestManager()

  const first = manager.begin()
  const second = manager.begin()

  assert.equal(manager.complete(first), true)

  assert.equal(manager.pendingCount(), 1)
  assert.equal(manager.isCurrent(first), false)
  assert.equal(manager.isCurrent(second), true)
})

test('successful completion does not abort signal', () => {
  const manager = createProtectedRequestManager()

  const operation = manager.begin()

  manager.complete(operation)

  assert.equal(operation.signal.aborted, false)
})

test('completed request cannot complete again', () => {
  const manager = createProtectedRequestManager()

  const operation = manager.begin()

  assert.equal(manager.complete(operation), true)
  assert.equal(manager.complete(operation), false)
})

test('individual cancellation aborts matching request', () => {
  const manager = createProtectedRequestManager()

  const operation = manager.begin()

  assert.equal(manager.cancel(operation), true)
  assert.equal(operation.signal.aborted, true)
  assert.equal(manager.pendingCount(), 0)
})

test('individual cancellation preserves other requests', () => {
  const manager = createProtectedRequestManager()

  const first = manager.begin()
  const second = manager.begin()

  manager.cancel(first)

  assert.equal(first.signal.aborted, true)
  assert.equal(second.signal.aborted, false)

  assert.equal(manager.isCurrent(second), true)
  assert.equal(manager.pendingCount(), 1)
})

test('cancelled request cannot complete', () => {
  const manager = createProtectedRequestManager()

  const operation = manager.begin()

  manager.cancel(operation)

  assert.equal(manager.complete(operation), false)
})

test('repeated individual cancellation is safe', () => {
  const manager = createProtectedRequestManager()

  const operation = manager.begin()

  assert.equal(manager.cancel(operation), true)
  assert.equal(manager.cancel(operation), false)
})

test('cancelAll aborts every tracked request', () => {
  const manager = createProtectedRequestManager()

  const operations = [
    manager.begin(),
    manager.begin(),
    manager.begin(),
  ]

  manager.cancelAll()

  for (const operation of operations) {
    assert.equal(operation.signal.aborted, true)

    assert.equal(
      manager.isCurrent(operation),
      false,
    )
  }

  assert.equal(manager.pendingCount(), 0)
})

test('cancelAll without pending requests is safe', () => {
  const manager = createProtectedRequestManager()

  assert.doesNotThrow(() => {
    manager.cancelAll()
  })

  assert.equal(manager.pendingCount(), 0)
})

test('repeated cancelAll is safe', () => {
  const manager = createProtectedRequestManager()

  manager.begin()
  manager.begin()

  manager.cancelAll()
  manager.cancelAll()

  assert.equal(manager.pendingCount(), 0)
})

test('new requests can begin after cancelAll', () => {
  const manager = createProtectedRequestManager()

  const oldOperation = manager.begin()

  manager.cancelAll()

  const newOperation = manager.begin()

  assert.equal(oldOperation.signal.aborted, true)
  assert.equal(newOperation.signal.aborted, false)

  assert.equal(
    manager.isCurrent(newOperation),
    true,
  )
})

test('cancelAll does not abort completed requests', () => {
  const manager = createProtectedRequestManager()

  const completed = manager.begin()
  const pending = manager.begin()

  manager.complete(completed)

  manager.cancelAll()

  assert.equal(completed.signal.aborted, false)
  assert.equal(pending.signal.aborted, true)
})

test('external cancellation aborts tracked request', () => {
  const manager = createProtectedRequestManager()

  const controller = new AbortController()

  const operation = manager.begin(
    controller.signal,
  )

  controller.abort()

  assert.equal(operation.signal.aborted, true)
  assert.equal(manager.pendingCount(), 0)
})

test('already aborted external signal is handled', () => {
  const manager = createProtectedRequestManager()

  const controller = new AbortController()

  controller.abort()

  const operation = manager.begin(
    controller.signal,
  )

  assert.equal(operation.signal.aborted, true)

  assert.equal(
    manager.isCurrent(operation),
    false,
  )

  assert.equal(manager.pendingCount(), 0)
})

test('external abort after completion has no effect', () => {
  const manager = createProtectedRequestManager()

  const controller = new AbortController()

  const operation = manager.begin(
    controller.signal,
  )

  manager.complete(operation)

  controller.abort()

  assert.equal(operation.signal.aborted, false)
  assert.equal(manager.pendingCount(), 0)
})

test('internal cancellation does not abort external signal', () => {
  const manager = createProtectedRequestManager()

  const controller = new AbortController()

  const operation = manager.begin(
    controller.signal,
  )

  manager.cancel(operation)

  assert.equal(operation.signal.aborted, true)
  assert.equal(controller.signal.aborted, false)
})

test('invalid external signal is rejected', () => {
  const manager = createProtectedRequestManager()

  for (const signal of [
    null,
    {},
    true,
    'invalid',
  ]) {
    assert.throws(
      () => manager.begin(signal),
      TypeError,
    )
  }

  assert.equal(manager.pendingCount(), 0)
})

test('copied operation cannot cancel original request', () => {
  const manager = createProtectedRequestManager()

  const operation = manager.begin()

  const copied = {
    ...operation,
  }

  assert.equal(manager.cancel(copied), false)

  assert.equal(
    manager.isCurrent(operation),
    true,
  )

  assert.equal(operation.signal.aborted, false)
})

test('invalid operation values are handled safely', () => {
  const manager = createProtectedRequestManager()

  for (const operation of [
    null,
    undefined,
    {},
    123,
  ]) {
    assert.equal(
      manager.isCurrent(operation),
      false,
    )

    assert.equal(
      manager.complete(operation),
      false,
    )

    assert.equal(
      manager.cancel(operation),
      false,
    )
  }
})

test('independent managers do not share requests', () => {
  const firstManager =
    createProtectedRequestManager()

  const secondManager =
    createProtectedRequestManager()

  const first = firstManager.begin()
  const second = secondManager.begin()

  firstManager.cancelAll()

  assert.equal(first.signal.aborted, true)
  assert.equal(second.signal.aborted, false)

  assert.equal(firstManager.pendingCount(), 0)
  assert.equal(secondManager.pendingCount(), 1)
})

test('completed requests are released from tracking', () => {
  const manager = createProtectedRequestManager()

  for (let index = 0; index < 1000; index += 1) {
    const operation = manager.begin()

    manager.complete(operation)
  }

  assert.equal(manager.pendingCount(), 0)
})

test('cancelled requests are released from tracking', () => {
  const manager = createProtectedRequestManager()

  for (let index = 0; index < 1000; index += 1) {
    manager.begin()
  }

  assert.equal(manager.pendingCount(), 1000)

  manager.cancelAll()

  assert.equal(manager.pendingCount(), 0)
})
