
import {
  describe,
  expect,
  test,
} from 'vitest'

import {
  render,
  screen,
  waitFor,
  fireEvent,
} from '@testing-library/react'

import {
  useState,
} from 'react'

import {
  MemoryRouter,
  Routes,
  Route,
  useLocation,
  useNavigationType,
} from 'react-router'

import {
  AuthContext,
} from '../src/context/AuthContext.js'

import RoleRoute from '../src/routes/RoleRoute.jsx'

const supportedRoles = [
  {
    role: 'admin',
    path: '/admin/dashboard',
    heading: 'Administrator dashboard',
  },
  {
    role: 'municipality_officer',
    path: '/officer/dashboard',
    heading: 'Officer dashboard',
  },
  {
    role: 'field_engineer',
    path: '/engineer/dashboard',
    heading: 'Engineer dashboard',
  },
  {
    role: 'citizen',
    path: '/citizen/dashboard',
    heading: 'Citizen dashboard',
  },
]

function NavigationProbe() {
  const location = useLocation()
  const navigationType = useNavigationType()

  return (
    <div>
      <p data-testid="current-location">
        {location.pathname}
      </p>

      <p data-testid="navigation-type">
        {navigationType}
      </p>
    </div>
  )
}

function TestRoutes() {
  return (
    <>
      <Routes>
        <Route
          path="/login"
          element={<h1>Login page</h1>}
        />

        <Route
          path="/unauthorized"
          element={<h1>Access denied</h1>}
        />

        {supportedRoles.map(
          ({ role, path, heading }) => (
            <Route
              key={role}
              element={
                <RoleRoute
                  allowedRoles={[role]}
                />
              }
            >
              <Route
                path={path}
                element={<h1>{heading}</h1>}
              />
            </Route>
          ),
        )}
      </Routes>

      <NavigationProbe />
    </>
  )
}

function renderRoleRoute({
  path = '/admin/dashboard',
  isAuthenticated = true,
  user = null,
} = {}) {
  return render(
    <AuthContext.Provider
      value={{
        isAuthenticated,
        isAuthenticating: false,
        user,
      }}
    >
      <MemoryRouter initialEntries={[path]}>
        <TestRoutes />
      </MemoryRouter>
    </AuthContext.Provider>,
  )
}

function renderCustomRoleRoute({
  allowedRoles,
  user = { role_code: 'admin' },
  isAuthenticated = true,
}) {
  return render(
    <AuthContext.Provider
      value={{
        isAuthenticated,
        isAuthenticating: false,
        user,
      }}
    >
      <MemoryRouter
        initialEntries={['/test-workspace']}
      >
        <Routes>
          <Route
            path="/login"
            element={<h1>Login page</h1>}
          />

          <Route
            path="/unauthorized"
            element={<h1>Access denied</h1>}
          />

          <Route
            element={
              <RoleRoute
                allowedRoles={allowedRoles}
              />
            }
          >
            <Route
              path="/test-workspace"
              element={<h1>Test workspace</h1>}
            />
          </Route>
        </Routes>

        <NavigationProbe />
      </MemoryRouter>
    </AuthContext.Provider>,
  )
}

async function expectDestination(
  path,
  heading,
  navigationType,
) {
  expect(
    await screen.findByRole('heading', {
      name: heading,
    }),
  ).toBeTruthy()

  await waitFor(() => {
    expect(
      screen.getByTestId(
        'current-location',
      ).textContent,
    ).toBe(path)

    expect(
      screen.getByTestId(
        'navigation-type',
      ).textContent,
    ).toBe(navigationType)
  })
}

function expectDashboardsHidden() {
  for (const { heading } of supportedRoles) {
    expect(
      screen.queryByRole('heading', {
        name: heading,
      }),
    ).toBeNull()
  }
}

function expectCustomWorkspaceHidden() {
  expect(
    screen.queryByRole('heading', {
      name: 'Test workspace',
    }),
  ).toBeNull()
}

function RoleTransitionHarness() {
  const [role, setRole] = useState('admin')

  return (
    <AuthContext.Provider
      value={{
        isAuthenticated: true,
        isAuthenticating: false,
        user: {
          role_code: role,
        },
      }}
    >
      <MemoryRouter
        initialEntries={['/admin/dashboard']}
      >
        <button
          type="button"
          onClick={() => setRole('citizen')}
        >
          Change simulated role
        </button>

        <TestRoutes />
      </MemoryRouter>
    </AuthContext.Provider>
  )
}

describe('RoleRoute authorization matrix', () => {
  for (const { role: currentRole } of supportedRoles) {
    for (const {
      role: requiredRole,
      path,
      heading,
    } of supportedRoles) {
      test(`${currentRole} accessing ${path}`, async () => {
        renderRoleRoute({
          path,
          user: {
            role_code: currentRole,
          },
        })

        if (currentRole === requiredRole) {
          await expectDestination(
            path,
            heading,
            'POP',
          )

          expect(
            screen.queryByRole('heading', {
              name: 'Access denied',
            }),
          ).toBeNull()
        } else {
          await expectDestination(
            '/unauthorized',
            'Access denied',
            'REPLACE',
          )

          expectDashboardsHidden()
        }
      })
    }
  }

  for (const { path } of supportedRoles) {
    test(`rejects unauthenticated access to ${path}`, async () => {
      renderRoleRoute({
        path,
        isAuthenticated: false,
      })

      await expectDestination(
        '/login',
        'Login page',
        'REPLACE',
      )

      expectDashboardsHidden()
    })
  }
})

describe('RoleRoute invalid user handling', () => {
  const invalidUsers = [
    ['missing user', null],
    ['missing role', {}],
    ['undefined role', { role_code: undefined }],
    ['null role', { role_code: null }],
    ['empty role', { role_code: '' }],
    ['unknown role', { role_code: 'unknown' }],
    ['uppercase role', { role_code: 'ADMIN' }],
    ['constructor role', { role_code: 'constructor' }],
    ['prototype role', { role_code: '__proto__' }],
    ['numeric role', { role_code: 123 }],
    ['array role', { role_code: ['admin'] }],
    ['object role', { role_code: {} }],
    ['external URL role', {
      role_code: 'https://example.com',
    }],
  ]

  for (const [description, user] of invalidUsers) {
    test(`rejects authenticated ${description}`, async () => {
      renderRoleRoute({
        user,
      })

      await expectDestination(
        '/unauthorized',
        'Access denied',
        'REPLACE',
      )

      expectDashboardsHidden()
    })
  }
})

describe('RoleRoute allowed role configuration', () => {
  const invalidConfigurations = [
    ['undefined configuration', undefined],
    ['null configuration', null],
    ['empty array', []],
    ['string instead of array', 'admin'],
    ['plain object', {}],
    ['unknown role', ['unknown']],
    ['uppercase role', ['ADMIN']],
    ['null role', [null]],
    ['numeric role', [123]],
    ['constructor role', ['constructor']],
    ['prototype role', ['__proto__']],
    ['mixed valid and invalid roles', [
      'admin',
      'unknown',
    ]],

    ['sparse array', new Array(2)],
    ['valid role followed by empty position',
      Object.assign(new Array(2), {
        0: 'admin',
      }),
    ],
    ['empty position followed by valid role',
      Object.assign(new Array(2), {
        1: 'admin',
      }),
    ],
    ['valid role with explicit undefined', [
      'admin',
      undefined,
    ]],

  ]

  for (const [
    description,
    allowedRoles,
  ] of invalidConfigurations) {
    test(`rejects ${description}`, async () => {
      renderCustomRoleRoute({
        allowedRoles,
      })

      await expectDestination(
        '/unauthorized',
        'Access denied',
        'REPLACE',
      )

      expectCustomWorkspaceHidden()
    })
  }

  const sharedRoles = [
    'admin',
    'municipality_officer',
  ]

  for (const { role } of supportedRoles) {
    test(`shared workspace authorization for ${role}`, async () => {
      renderCustomRoleRoute({
        allowedRoles: sharedRoles,
        user: {
          role_code: role,
        },
      })

      if (sharedRoles.includes(role)) {
        await expectDestination(
          '/test-workspace',
          'Test workspace',
          'POP',
        )
      } else {
        await expectDestination(
          '/unauthorized',
          'Access denied',
          'REPLACE',
        )

        expectCustomWorkspaceHidden()
      }
    })
  }

  test('authentication takes priority over role configuration', async () => {
    renderCustomRoleRoute({
      allowedRoles: null,
      isAuthenticated: false,
    })

    await expectDestination(
      '/login',
      'Login page',
      'REPLACE',
    )

    expectCustomWorkspaceHidden()
  })
})

describe('RoleRoute session and role transitions', () => {
  test('role information alone cannot grant access', async () => {
    renderRoleRoute({
      isAuthenticated: false,
      user: {
        role_code: 'admin',
      },
    })

    await expectDestination(
      '/login',
      'Login page',
      'REPLACE',
    )

    expectDashboardsHidden()
  })

  test('removes protected workspace after simulated role change', async () => {
    render(
      <RoleTransitionHarness />,
    )

    await expectDestination(
      '/admin/dashboard',
      'Administrator dashboard',
      'POP',
    )

    fireEvent.click(
      screen.getByRole('button', {
        name: 'Change simulated role',
      }),
    )

    await expectDestination(
      '/unauthorized',
      'Access denied',
      'REPLACE',
    )

    expectDashboardsHidden()
  })
})
