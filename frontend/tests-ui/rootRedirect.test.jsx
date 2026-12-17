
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
  MemoryRouter,
  Routes,
  Route,
  useLocation,
  useNavigationType,
  useNavigate,
} from 'react-router'

import {
  AuthContext,
} from '../src/context/AuthContext.js'

import RootRedirect from '../src/routes/RootRedirect.jsx'

const supportedRoles = [
  {
    role: 'admin',
    destination: '/admin/dashboard',
    heading: 'Administrator dashboard',
  },
  {
    role: 'municipality_officer',
    destination: '/officer/dashboard',
    heading: 'Officer dashboard',
  },
  {
    role: 'field_engineer',
    destination: '/engineer/dashboard',
    heading: 'Engineer dashboard',
  },
  {
    role: 'citizen',
    destination: '/citizen/dashboard',
    heading: 'Citizen dashboard',
  },
]

function NavigationProbe() {
  const location = useLocation()
  const navigationType = useNavigationType()
  const navigate = useNavigate()

  return (
    <div>
      <p data-testid="current-location">
        {location.pathname}
      </p>

      <p data-testid="navigation-type">
        {navigationType}
      </p>

      <button
        type="button"
        onClick={() => navigate(-1)}
      >
        Go back
      </button>
    </div>
  )
}

function renderRootRedirect({
  isAuthenticated = false,
  isAuthenticating = false,
  user = null,
  initialEntries = ['/'],
} = {}) {
  return render(
    <AuthContext.Provider
      value={{
        isAuthenticated,
        isAuthenticating,
        user,
      }}
    >
      <MemoryRouter
        initialEntries={initialEntries}
        initialIndex={initialEntries.length - 1}
      >
        <Routes>
          <Route
            path="/"
            element={<RootRedirect />}
          />

          <Route
            path="/login"
            element={<h1>Login page</h1>}
          />

          <Route
            path="/unauthorized"
            element={<h1>Access denied</h1>}
          />

          <Route
            path="/previous-page"
            element={<h1>Previous page</h1>}
          />

          {supportedRoles.map(
            ({ destination, heading }) => (
              <Route
                key={destination}
                path={destination}
                element={<h1>{heading}</h1>}
              />
            ),
          )}
        </Routes>

        <NavigationProbe />
      </MemoryRouter>
    </AuthContext.Provider>,
  )
}

async function expectDestination(
  path,
  heading,
  navigationType = 'REPLACE',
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

describe('RootRedirect unauthenticated access', () => {
  test('redirects an unauthenticated user to login', async () => {
    renderRootRedirect()

    await expectDestination(
      '/login',
      'Login page',
    )

    expectDashboardsHidden()
  })

  test('redirects to login while authentication is in progress', async () => {
    renderRootRedirect({
      isAuthenticating: true,
    })

    await expectDestination(
      '/login',
      'Login page',
    )

    expectDashboardsHidden()
  })

  for (const { role } of supportedRoles) {
    test(`does not authenticate a user from ${role} role information`, async () => {
      renderRootRedirect({
        isAuthenticated: false,
        user: {
          role_code: role,
        },
      })

      await expectDestination(
        '/login',
        'Login page',
      )

      expectDashboardsHidden()
    })
  }
})

describe('RootRedirect authenticated access', () => {
  for (const {
    role,
    destination,
    heading,
  } of supportedRoles) {
    test(`redirects ${role} to own dashboard`, async () => {
      renderRootRedirect({
        isAuthenticated: true,
        user: {
          role_code: role,
        },
      })

      await expectDestination(
        destination,
        heading,
      )

      expect(
        screen.queryByRole('heading', {
          name: 'Login page',
        }),
      ).toBeNull()

      expect(
        screen.queryByRole('heading', {
          name: 'Access denied',
        }),
      ).toBeNull()

      for (const otherRole of supportedRoles) {
        if (otherRole.role !== role) {
          expect(
            screen.queryByRole('heading', {
              name: otherRole.heading,
            }),
          ).toBeNull()
        }
      }
    })
  }
})

describe('RootRedirect invalid authenticated users', () => {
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
      renderRootRedirect({
        isAuthenticated: true,
        user,
      })

      await expectDestination(
        '/unauthorized',
        'Access denied',
      )

      expectDashboardsHidden()

      expect(
        screen.queryByRole('heading', {
          name: 'Login page',
        }),
      ).toBeNull()
    })
  }
})

describe('RootRedirect navigation history', () => {
  const historyScenarios = [
    {
      description: 'unauthenticated user',
      isAuthenticated: false,
      user: null,
      destination: '/login',
      heading: 'Login page',
    },
    ...supportedRoles.map(
      ({ role, destination, heading }) => ({
        description: role,
        isAuthenticated: true,
        user: {
          role_code: role,
        },
        destination,
        heading,
      }),
    ),
    {
      description: 'authenticated invalid role',
      isAuthenticated: true,
      user: {
        role_code: 'unknown',
      },
      destination: '/unauthorized',
      heading: 'Access denied',
    },
  ]

  for (const {
    description,
    isAuthenticated,
    user,
    destination,
    heading,
  } of historyScenarios) {
    test(`replaces root history entry for ${description}`, async () => {
      renderRootRedirect({
        isAuthenticated,
        user,
        initialEntries: [
          '/previous-page',
          '/',
        ],
      })

      await expectDestination(
        destination,
        heading,
      )

      fireEvent.click(
        screen.getByRole('button', {
          name: 'Go back',
        }),
      )

      await expectDestination(
        '/previous-page',
        'Previous page',
        'POP',
      )
    })
  }
})
