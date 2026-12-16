
import test from 'node:test'
import assert from 'node:assert/strict'

import {
  createAuthOperations,
} from '../src/features/auth/authOperations.js'

test('operation manager starts without pending operations', () => {
  const operations = createAuthOperations()

  assert.equal(
    operations.hasPendingOperation(),
    false,
  )
})

test('operation manager interface is immutable', () => {
  const operations = createAuthOperations()

  assert.equal(
    Object.isFrozen(operations),
    true,
  )
})

test('begin creates an active operation', () => {
  const operations = createAuthOperations()
  const operation = operations.begin()

  assert.equal(
    operations.hasPendingOperation(),
    true,
  )

  assert.equal(
    operations.isCurrent(operation),
    true,
  )

  assert.equal(operation.requestId, 'auth-1')
  assert.equal(operation.signal.aborted, false)
})

test('operation object is immutable', () => {
  const operations = createAuthOperations()
  const operation = operations.begin()

  assert.equal(
    Object.isFrozen(operation),
    true,
  )
})

test('operation exposes a valid cancellation signal', () => {
  const operations = createAuthOperations()
  const operation = operations.begin()

  assert.equal(
    operation.signal instanceof AbortSignal,
    true,
  )

  assert.equal(
    Object.hasOwn(operation, 'controller'),
    false,
  )
})

test('new operation cancels previous operation', () => {
  const operations = createAuthOperations()

  const first = operations.begin()
  const second = operations.begin()

  assert.equal(first.signal.aborted, true)
  assert.equal(second.signal.aborted, false)

  assert.equal(
    operations.isCurrent(first),
    false,
  )

  assert.equal(
    operations.isCurrent(second),
    true,
  )
})

test('operation identifiers are not reused', () => {
  const operations = createAuthOperations()

  const first = operations.begin()
  operations.cancel()

  const second = operations.begin()
  operations.complete(second)

  const third = operations.begin()

  assert.equal(first.requestId, 'auth-1')
  assert.equal(second.requestId, 'auth-2')
  assert.equal(third.requestId, 'auth-3')
})

test('cancel aborts the active operation', () => {
  const operations = createAuthOperations()
  const operation = operations.begin()

  operations.cancel()

  assert.equal(operation.signal.aborted, true)

  assert.equal(
    operations.hasPendingOperation(),
    false,
  )

  assert.equal(
    operations.isCurrent(operation),
    false,
  )
})

test('cancel without an operation is safe', () => {
  const operations = createAuthOperations()

  assert.doesNotThrow(() => {
    operations.cancel()
  })

  assert.equal(
    operations.hasPendingOperation(),
    false,
  )
})

test('repeated cancellation is safe', () => {
  const operations = createAuthOperations()
  const operation = operations.begin()

  operations.cancel()
  operations.cancel()

  assert.equal(operation.signal.aborted, true)

  assert.equal(
    operations.hasPendingOperation(),
    false,
  )
})

test('cancellation dispatches an abort event', () => {
  const operations = createAuthOperations()
  const operation = operations.begin()

  let abortCount = 0

  operation.signal.addEventListener(
    'abort',
    () => {
      abortCount += 1
    },
  )

  operations.cancel()
  operations.cancel()

  assert.equal(abortCount, 1)
})

test('complete finishes the current operation', () => {
  const operations = createAuthOperations()
  const operation = operations.begin()

  assert.equal(
    operations.complete(operation),
    true,
  )

  assert.equal(
    operations.hasPendingOperation(),
    false,
  )

  assert.equal(
    operations.isCurrent(operation),
    false,
  )
})

test('successful completion does not abort signal', () => {
  const operations = createAuthOperations()
  const operation = operations.begin()

  operations.complete(operation)

  assert.equal(operation.signal.aborted, false)
})

test('outdated completion preserves newer operation', () => {
  const operations = createAuthOperations()

  const first = operations.begin()
  const second = operations.begin()

  assert.equal(
    operations.complete(first),
    false,
  )

  assert.equal(
    operations.isCurrent(second),
    true,
  )

  assert.equal(second.signal.aborted, false)
})

test('cancelled operation cannot complete', () => {
  const operations = createAuthOperations()
  const operation = operations.begin()

  operations.cancel()

  assert.equal(
    operations.complete(operation),
    false,
  )
})

test('completed operation cannot complete again', () => {
  const operations = createAuthOperations()
  const operation = operations.begin()

  assert.equal(
    operations.complete(operation),
    true,
  )

  assert.equal(
    operations.complete(operation),
    false,
  )
})

test('copied operation is not treated as current', () => {
  const operations = createAuthOperations()
  const operation = operations.begin()

  const copiedOperation = {
    ...operation,
  }

  assert.equal(
    operations.isCurrent(copiedOperation),
    false,
  )

  assert.equal(
    operations.complete(copiedOperation),
    false,
  )

  assert.equal(
    operations.isCurrent(operation),
    true,
  )
})

test('invalid operation values are rejected safely', () => {
  const operations = createAuthOperations()
  const current = operations.begin()

  for (const value of [
    null,
    undefined,
    '',
    123,
    {},
  ]) {
    assert.equal(
      operations.isCurrent(value),
      false,
    )

    assert.equal(
      operations.complete(value),
      false,
    )
  }

  assert.equal(
    operations.isCurrent(current),
    true,
  )
})

test('independent managers do not share operations', () => {
  const firstManager = createAuthOperations()
  const secondManager = createAuthOperations()

  const first = firstManager.begin()
  const second = secondManager.begin()

  assert.equal(
    firstManager.isCurrent(second),
    false,
  )

  assert.equal(
    secondManager.isCurrent(first),
    false,
  )

  firstManager.cancel()

  assert.equal(first.signal.aborted, true)
  assert.equal(second.signal.aborted, false)

  assert.equal(
    secondManager.isCurrent(second),
    true,
  )
})

test('cancel after completion does not abort finished operation', () => {
  const operations = createAuthOperations()
  const operation = operations.begin()

  operations.complete(operation)
  operations.cancel()

  assert.equal(operation.signal.aborted, false)
})
