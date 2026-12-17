
import {
  describe,
  expect,
  test,
} from 'vitest'

import {
  render,
  screen,
  waitFor,
} from '@testing-library/react'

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

import PublicRoute from '../src/routes/PublicRoute.jsx'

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

function renderPublicRoute({
  path = '/login',
  isAuthenticated = false,
  isAuthenticating = false,
  user = null,
} = {}) {
  return render(
    <AuthContext.Provider
      value={{
        isAuthenticated,
        isAuthenticating,
        user,
      }}
    >
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route element={<PublicRoute />}>
            <Route
              path="/login"
              element={<h1>Login page</h1>}
            />

            <Route
              path="/register"
              element={<h1>Registration page</h1>}
            />
          </Route>

          <Route
            path="/admin/dashboard"
            element={<h1>Administrator dashboard</h1>}
          />

          <Route
            path="/officer/dashboard"
            element={<h1>Officer dashboard</h1>}
          />

          <Route
            path="/engineer/dashboard"
            element={<h1>Engineer dashboard</h1>}
          />

          <Route
            path="/citizen/dashboard"
            element={<h1>Citizen dashboard</h1>}
          />

          <Route
            path="/unauthorized"
            element={<h1>Access denied</h1>}
          />
        </Routes>

        <NavigationProbe />
      </MemoryRouter>
    </AuthContext.Provider>,
  )
}

async function expectDestination(
  path,
  heading,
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
  })
}

function expectPublicPagesHidden() {
  expect(
    screen.queryByRole('heading', {
      name: 'Login page',
    }),
  ).toBeNull()

  expect(
    screen.queryByRole('heading', {
      name: 'Registration page',
    }),
  ).toBeNull()
}

function expectReplaceNavigation() {
  expect(
    screen.getByTestId(
      'navigation-type',
    ).textContent,
  ).toBe('REPLACE')
}

const publicPages = [
  {
    path: '/login',
    heading: 'Login page',
  },
  {
    path: '/register',
    heading: 'Registration page',
  },
]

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

describe('PublicRoute', () => {
  for (const { path, heading } of publicPages) {
    test(`allows unauthenticated access to ${path}`, async () => {
      renderPublicRoute({
        path,
      })

      await expectDestination(
        path,
        heading,
      )

      expect(
        screen.getByTestId(
          'navigation-type',
        ).textContent,
      ).toBe('POP')
    })
  }

  test('allows login page during authentication', async () => {
    renderPublicRoute({
      path: '/login',
      isAuthenticated: false,
      isAuthenticating: true,
    })

    await expectDestination(
      '/login',
      'Login page',
    )
  })

  test('does not authenticate a user from role information alone', async () => {
    renderPublicRoute({
      path: '/login',
      isAuthenticated: false,
      user: {
        role_code: 'admin',
      },
    })

    await expectDestination(
      '/login',
      'Login page',
    )
  })

  for (const {
    role,
    destination,
    heading,
  } of supportedRoles) {
    for (const { path } of publicPages) {
      test(`redirects ${role} from ${path} to own dashboard`, async () => {
        renderPublicRoute({
          path,
          isAuthenticated: true,
          user: {
            role_code: role,
          },
        })

        await expectDestination(
          destination,
          heading,
        )

        expectPublicPagesHidden()
        expectReplaceNavigation()
      })
    }
  }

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
    for (const { path } of publicPages) {
      test(`rejects authenticated ${description} at ${path}`, async () => {
        renderPublicRoute({
          path,
          isAuthenticated: true,
          user,
        })

        await expectDestination(
          '/unauthorized',
          'Access denied',
        )

        expectPublicPagesHidden()
        expectReplaceNavigation()
      })
    }
  }
})
