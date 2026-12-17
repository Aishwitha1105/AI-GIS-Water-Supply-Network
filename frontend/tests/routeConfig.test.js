
import test from 'node:test'
import assert from 'node:assert/strict'

import {
  USER_ROLES,
} from '../src/features/auth/sessionValidation.js'

import {
  ROUTES,
  ROLE_DASHBOARD_ROUTES,
  isKnownRole,
  getDashboardRoute,
} from '../src/routes/routeConfig.js'

const expectedRoutes = {
  ROOT: '/',
  LOGIN: '/login',
  REGISTER: '/register',
  ADMIN_DASHBOARD: '/admin/dashboard',
  OFFICER_DASHBOARD: '/officer/dashboard',
  ENGINEER_DASHBOARD: '/engineer/dashboard',
  CITIZEN_DASHBOARD: '/citizen/dashboard',
  PROFILE: '/profile',
  UNAUTHORIZED: '/unauthorized',
  NOT_FOUND: '*',
}

const expectedRoleRoutes = [
  {
    role: 'admin',
    route: '/admin/dashboard',
  },
  {
    role: 'municipality_officer',
    route: '/officer/dashboard',
  },
  {
    role: 'field_engineer',
    route: '/engineer/dashboard',
  },
  {
    role: 'citizen',
    route: '/citizen/dashboard',
  },
]

test('route configuration contains expected paths', () => {
  assert.deepEqual(
    ROUTES,
    expectedRoutes,
  )
})

test('route paths are unique', () => {
  const paths = Object.values(ROUTES)

  assert.equal(
    new Set(paths).size,
    paths.length,
  )
})

test('route configuration is immutable', () => {
  assert.equal(
    Object.isFrozen(ROUTES),
    true,
  )

  assert.throws(() => {
    ROUTES.LOGIN = '/unexpected'
  }, TypeError)

  assert.equal(
    ROUTES.LOGIN,
    '/login',
  )
})

test('role dashboard configuration is immutable', () => {
  assert.equal(
    Object.isFrozen(ROLE_DASHBOARD_ROUTES),
    true,
  )

  assert.throws(() => {
    ROLE_DASHBOARD_ROUTES.admin = '/unexpected'
  }, TypeError)

  assert.equal(
    ROLE_DASHBOARD_ROUTES.admin,
    '/admin/dashboard',
  )
})

test('all supported roles have dashboard mappings', () => {
  assert.deepEqual(
    Object.keys(ROLE_DASHBOARD_ROUTES).sort(),
    Object.values(USER_ROLES).sort(),
  )
})

test('dashboard mappings contain exactly four roles', () => {
  assert.equal(
    Object.keys(ROLE_DASHBOARD_ROUTES).length,
    4,
  )
})

test('each role has a distinct dashboard', () => {
  const dashboards =
    Object.values(ROLE_DASHBOARD_ROUTES)

  assert.equal(
    new Set(dashboards).size,
    dashboards.length,
  )
})

for (const { role, route } of expectedRoleRoutes) {
  test(`recognizes supported role: ${role}`, () => {
    assert.equal(
      isKnownRole(role),
      true,
    )
  })

  test(`returns correct dashboard for ${role}`, () => {
    assert.equal(
      getDashboardRoute(role),
      route,
    )
  })

  test(`stores correct dashboard mapping for ${role}`, () => {
    assert.equal(
      ROLE_DASHBOARD_ROUTES[role],
      route,
    )
  })
}

const invalidRoles = [
  ['undefined', undefined],
  ['null', null],
  ['empty string', ''],
  ['whitespace only', '   '],
  ['unknown role', 'unknown'],
  ['uppercase administrator', 'ADMIN'],
  ['uppercase citizen', 'CITIZEN'],
  ['leading whitespace', ' admin'],
  ['trailing whitespace', 'citizen '],
  ['unsupported super administrator', 'super_admin'],
  ['unsupported officer alias', 'officer'],
  ['unsupported engineer alias', 'engineer'],
  ['constructor property', 'constructor'],
  ['prototype property', 'prototype'],
  ['prototype accessor', '__proto__'],
  ['inherited toString property', 'toString'],
  ['inherited valueOf property', 'valueOf'],
  ['inherited hasOwnProperty', 'hasOwnProperty'],
  ['numeric value', 123],
  ['boolean true', true],
  ['boolean false', false],
  ['plain object', {}],
  ['role object', { role_code: 'admin' }],
  ['empty array', []],
  ['role array', ['admin']],
  ['boxed string', Object('admin')],
  ['symbol', Symbol('admin')],
  ['bigint', 1n],
  ['function', () => 'admin'],
  ['null character', 'admin\u0000'],
  ['newline character', 'admin\n'],
  ['external URL', 'https://example.com'],
  ['dashboard path', '/admin/dashboard'],
]

for (const [description, role] of invalidRoles) {
  test(`rejects invalid role: ${description}`, () => {
    assert.equal(
      isKnownRole(role),
      false,
    )
  })

  test(`invalid role uses unauthorized route: ${description}`, () => {
    assert.equal(
      getDashboardRoute(role),
      ROUTES.UNAUTHORIZED,
    )
  })
}

test('role validation does not coerce object input', () => {
  const maliciousRole = {
    toString() {
      throw new Error(
        'Role input must not be coerced',
      )
    },
  }

  assert.equal(
    isKnownRole(maliciousRole),
    false,
  )

  assert.equal(
    getDashboardRoute(maliciousRole),
    ROUTES.UNAUTHORIZED,
  )
})

test('invalid role checks preserve route configuration', () => {
  const originalMappings = {
    ...ROLE_DASHBOARD_ROUTES,
  }

  for (const [, role] of invalidRoles) {
    isKnownRole(role)
    getDashboardRoute(role)
  }

  assert.deepEqual(
    ROLE_DASHBOARD_ROUTES,
    originalMappings,
  )
})

test('dashboard destinations are internal application paths', () => {
  for (const route of Object.values(
    ROLE_DASHBOARD_ROUTES,
  )) {
    assert.equal(
      route.startsWith('/'),
      true,
    )

    assert.equal(
      route.startsWith('//'),
      false,
    )

    assert.equal(
      route.endsWith('/dashboard'),
      true,
    )
  }
})
