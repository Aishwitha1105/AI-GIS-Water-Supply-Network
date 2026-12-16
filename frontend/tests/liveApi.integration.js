import assert from 'node:assert/strict'
import readline from 'node:readline'
import { Writable } from 'node:stream'
import process from 'node:process'

import { createApiClient } from '../src/api/client.js'
import { createAuthApi } from '../src/api/authApi.js'
import { ApiError } from '../src/utils/apiError.js'
import {
  validateLoginData,
  validateProfileData,
} from '../src/features/auth/sessionValidation.js'

import {
  createAuthRuntime,
} from '../src/features/auth/authRuntime.js'
const client = createApiClient({
  baseUrl: 'http://127.0.0.1:5000/api',
  timeoutMs: 15000,
})

const authApi = createAuthApi(client)

let passed = 0
let total = 0
const PUBLIC_USER_FIELDS = Object.freeze([
  'user_id',
  'first_name',
  'last_name',
  'email',
  'role_code',
  'active',
  'created_at',
])

function hasExactPublicUserFields(user) {
  if (
    user === null ||
    typeof user !== 'object' ||
    Array.isArray(user)
  ) {
    return false
  }

  const actual = Object.keys(user).sort()
  const expected = [...PUBLIC_USER_FIELDS].sort()

  return (
    actual.length === expected.length &&
    actual.every(
      (field, index) => field === expected[index],
    )
  )
}

function identitiesMatch(first, second) {
  if (
    !hasExactPublicUserFields(first) ||
    !hasExactPublicUserFields(second)
  ) {
    return false
  }

  return PUBLIC_USER_FIELDS.every(
    field => Object.is(first[field], second[field]),
  )
}
function check(label, condition) {
  total += 1

  assert.equal(Boolean(condition), true, label)

  passed += 1
  console.log(`PASS: ${label}`)
}


function readCredentials() {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    throw new Error('An interactive terminal is required')
  }

  let muted = false
  let completed = false

  const output = new Writable({
    write(chunk, encoding, callback) {
      if (!muted) {
        process.stdout.write(chunk, encoding, callback)
      } else {
        callback()
      }
    },
  })

  const rl = readline.createInterface({
    input: process.stdin,
    output,
    terminal: true,
    historySize: 0,
  })

  return new Promise((resolve, reject) => {
    rl.on('close', () => {
      if (!completed) {
        muted = false
        process.stdout.write('\n')
        reject(new Error('Credential input cancelled'))
      }
    })

    rl.on('SIGINT', () => {
      rl.close()
    })

    rl.question('Administrator email: ', email => {
      process.stdout.write('Administrator password: ')

      muted = true

      rl.question('', password => {
        muted = false
        completed = true

        process.stdout.write('\n')

        rl.close()

        resolve({
          email: email.trim(),
          password,
        })
      })
    })
  })
}
async function verifyAuthenticationRuntime(
  runtime,
  runtimeUser,
  expectedUser,
) {
  const snapshot = runtime.getSnapshot()

  check(
    'Runtime login succeeds',
    snapshot.isAuthenticated === true &&
      snapshot.isAuthenticating === false &&
      identitiesMatch(runtimeUser, snapshot.user),
  )

  check(
    'Runtime identity matches validated API identity',
    identitiesMatch(snapshot.user, expectedUser),
  )

  check(
    'Runtime identity is immutable',
    Object.isFrozen(snapshot.user),
  )

  check(
    'Runtime recognizes administrator role',
    runtime.hasRole('admin') === true,
  )

  check(
    'Runtime denies unrelated role access',
    runtime.hasRole('citizen') === false &&
      runtime.hasRole('field_engineer') === false &&
      runtime.hasRole('municipality_officer') === false,
  )

  const expectedSnapshotFields = [
    'isAuthenticated',
    'isAuthenticating',
    'status',
    'user',
  ]

  const actualSnapshotFields =
    Object.keys(snapshot).sort()

  check(
    'Runtime public snapshot excludes access token',
    actualSnapshotFields.length ===
      expectedSnapshotFields.length &&
      actualSnapshotFields.every(
        (field, index) =>
          field === expectedSnapshotFields[index],
      ) &&
      hasExactPublicUserFields(snapshot.user),
  )

  const profile = await runtime.request('/auth/me')

  check(
    'Runtime protected profile request succeeds',
    profile.status === 200,
  )

  const profileUser = validateProfileData(profile.data)

  check(
    'Runtime protected profile identity matches session',
    hasExactPublicUserFields(profile.data?.user) &&
      identitiesMatch(profileUser, snapshot.user),
  )

  const network = await runtime.request('/network')

  check(
    'Runtime protected GIS request succeeds',
    network.status === 200 &&
      Array.isArray(network.data?.networks) &&
      network.data.networks.some(
        item =>
          item.network_id === 'custom_network_v1',
      ),
  )

  runtime.logout()

  const loggedOutSnapshot = runtime.getSnapshot()

  check(
    'Runtime logout clears authentication',
    loggedOutSnapshot.isAuthenticated === false &&
      loggedOutSnapshot.isAuthenticating === false,
  )

  check(
    'Runtime logout clears identity',
    loggedOutSnapshot.user === null,
  )

  check(
    'Runtime logout removes administrator access',
    runtime.hasRole('admin') === false,
  )

  let postLogoutRejected = false

  try {
    await runtime.request('/auth/me')
  } catch (error) {
    postLogoutRejected =
      error instanceof ApiError &&
      error.code === 'AUTHENTICATION_REQUIRED'
  }

  check(
    'Post-logout protected request is rejected locally',
    postLogoutRejected,
  )
}
async function run() {
  console.log('LIVE FRONTEND API INTEGRATION TEST')
  console.log('Local development backend only')
  console.log('Credentials and tokens will not be printed')
  console.log('')

  const credentials = await readCredentials()

  if (!credentials.email || !credentials.password) {
    throw new Error('Credentials are required')
  }
const runtime = createAuthRuntime({
  authApi,
  apiClient: client,
})

let login
let runtimeUser

try {
  const initialSnapshot = runtime.getSnapshot()

  check(
    'Runtime initially unauthenticated',
    initialSnapshot.isAuthenticated === false &&
      initialSnapshot.isAuthenticating === false,
  )

  check(
    'Runtime initially contains no identity',
    initialSnapshot.user === null,
  )

  login = await authApi.login(
    credentials.email,
    credentials.password,
  )

  runtimeUser = await runtime.login(
    credentials.email,
    credentials.password,
  )
} catch (error) {
  runtime.logout()

  if (login?.data) {
    login.data.access_token = ''
  }

  throw error
} finally {
  credentials.password = ''
  credentials.email = ''
}
try{
  check(
    'Administrator login returned HTTP 200',
    login.status === 200,
  )

  const token = login.data?.access_token

  check(
    'Access token has expected JWT format',
    typeof token === 'string' &&
      token.length <= 4096 &&
      /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(token),
  )

  check(
    'Token type is Bearer',
    login.data?.token_type === 'Bearer',
  )

  const loginUserId = login.data?.user?.user_id
  const loginUser = login.data?.user

  check(
    'Login response contains exactly seven public user fields',
    hasExactPublicUserFields(loginUser),
  )

  check(
    'Legacy administrator login first name is null',
    loginUser.first_name === null,
  )

  check(
    'Legacy administrator login last name is null',
    loginUser.last_name === null,
  )

  const validatedLogin = validateLoginData(login.data)

  check(
    'Actual login response passes frontend identity validation',
    validatedLogin.accessToken === token &&
      validatedLogin.tokenType === 'Bearer' &&
      identitiesMatch(validatedLogin.user, loginUser),
  )

  check(
    'Validated login identity is immutable',
    Object.isFrozen(validatedLogin.user),
  )

  const profile = await authApi.getProfile(token)
    check(
      'Authenticated profile returned HTTP 200',
      profile.status === 200,
    )

    check(
      'Authenticated role is administrator',
      profile.data?.user?.role_code === 'admin',
    )

    check(
      'Administrator account is active',
      profile.data?.user?.active === true,
    )

    check(
      'Profile identity matches login identity',
      typeof loginUserId === 'string' &&
        profile.data?.user?.user_id === loginUserId,
    )

    const network = await client.request('/network', {
      token,
    })
const profileUser = profile.data?.user

check(
  'Profile response contains exactly seven public user fields',
  hasExactPublicUserFields(profileUser),
)

check(
  'Legacy administrator profile first name is null',
  profileUser.first_name === null,
)

check(
  'Legacy administrator profile last name is null',
  profileUser.last_name === null,
)

const validatedProfile = validateProfileData(profile.data)

check(
  'Actual profile response passes frontend identity validation',
  identitiesMatch(validatedProfile, profileUser),
)

check(
  'Validated profile identity is immutable',
  Object.isFrozen(validatedProfile),
)

check(
  'Complete login and profile identities match',
  identitiesMatch(
    validatedLogin.user,
    validatedProfile,
  ),
)
    check(
      'Authenticated network request returned HTTP 200',
      network.status === 200,
    )

    check(
      'Network inventory contains expected network',
      Array.isArray(network.data?.networks) &&
        network.data.networks.some(
          item => item.network_id === 'custom_network_v1',
        ),
    )

    const overview = await client.request(
      '/network/custom_network_v1/overview',
      { token },
    )

    check(
      'Network overview returned HTTP 200',
      overview.status === 200,
    )

    const expectedCounts = {
      zones: 5,
      nodes: 136,
      pipes: 217,
      pumps: 3,
      tanks: 5,
      sources: 3,
      interzone_connections: 7,
    }

    for (const [key, expected] of Object.entries(expectedCounts)) {
      check(
        `Network ${key} count matches expected value`,
        Number(overview.data?.counts?.[key]) === expected,
      )
    }

    check(
      'Network is explicitly identified as synthetic',
      overview.data?.network?.is_synthetic === true,
    )

    check(
      'Network does not claim live monitoring',
      overview.data?.network?.live_monitoring === false,
    )

    check(
      'Network uses local Cartesian coordinates',
      overview.data?.network?.coordinate_system ===
        'Local Cartesian metres',
    )

    check(
      'API response contains request identifier',
      typeof overview.requestId === 'string' &&
        overview.requestId.length > 0,
    )

    let invalidTokenRejected = false

    try {
      await authApi.getProfile(
        'invalid.payload.signature',
      )
    } catch (error) {
      invalidTokenRejected =
        error instanceof ApiError &&
        error.status === 401 &&
        error.code === 'INVALID_TOKEN'
    }

    check(
      'Backend rejects invalid access token',
      invalidTokenRejected,
    )
    await verifyAuthenticationRuntime(
  runtime,
  runtimeUser,
  validatedLogin.user,
)
  } finally {
  try {
    runtime.logout()
  } finally {
    if (login?.data) {
      login.data.access_token = ''
    }
  }
}

  console.log('')
  console.log(`RESULT: ${passed}/${total} checks passed`)
}

run().catch(error => {
  console.error('INTEGRATION TEST FAILED')

  if (error instanceof ApiError) {
    console.error('HTTP status:', error.status)
    console.error('Error code:', error.code)
    console.error('Request ID:', error.requestId)
  } else if (error.code === 'ERR_ASSERTION') {
    console.error('Failed verification:', error.message)
  } else {
    console.error('Error type:', error.name)
  }

  console.error(`Completed checks: ${passed}/${total}`)

  process.exitCode = 1
})
