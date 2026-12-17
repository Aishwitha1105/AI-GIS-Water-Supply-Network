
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

import ProtectedRoute from '../src/routes/ProtectedRoute.jsx'

const protectedPages = [
  {
    path: '/admin/dashboard',
    heading: 'Administrator dashboard',
    role: 'admin',
  },
  {
    path: '/officer/dashboard',
    heading: 'Officer dashboard',
    role: 'municipality_officer',
  },
  {
    path: '/engineer/dashboard',
    heading: 'Engineer dashboard',
    role: 'field_engineer',
  },
  {
    path: '/citizen/dashboard',
    heading: 'Citizen dashboard',
    role: 'citizen',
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

        <Route element={<ProtectedRoute />}>
          {protectedPages.map(({ path, heading }) => (
            <Route
              key={path}
              path={path}
              element={<h1>{heading}</h1>}
            />
          ))}
        </Route>
      </Routes>

      <NavigationProbe />
    </>
  )
}

function renderProtectedRoute({
  path = '/admin/dashboard',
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
        <TestRoutes />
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

function expectProtectedPagesHidden() {
  for (const { heading } of protectedPages) {
    expect(
      screen.queryByRole('heading', {
        name: heading,
      }),
    ).toBeNull()
  }
}

function expectReplaceNavigation() {
  expect(
    screen.getByTestId(
      'navigation-type',
    ).textContent,
  ).toBe('REPLACE')
}

function SessionTransitionHarness() {
  const [
    isAuthenticated,
    setIsAuthenticated,
  ] = useState(true)

  return (
    <AuthContext.Provider
      value={{
        isAuthenticated,
        isAuthenticating: false,
        user: isAuthenticated
          ? { role_code: 'admin' }
          : null,
      }}
    >
      <MemoryRouter
        initialEntries={['/admin/dashboard']}
      >
        <button
          type="button"
          onClick={() => setIsAuthenticated(false)}
        >
          End session
        </button>

        <TestRoutes />
      </MemoryRouter>
    </AuthContext.Provider>
  )
}

describe('ProtectedRoute', () => {
  for (const {
    path,
    heading,
    role,
  } of protectedPages) {
    test(`redirects unauthenticated access to ${path}`, async () => {
      renderProtectedRoute({
        path,
      })

      await expectDestination(
        '/login',
        'Login page',
      )

      expectProtectedPagesHidden()
      expectReplaceNavigation()
    })

    test(`allows authenticated ${role} at ${path}`, async () => {
      renderProtectedRoute({
        path,
        isAuthenticated: true,
        user: {
          role_code: role,
        },
      })

      await expectDestination(
        path,
        heading,
      )

      expect(
        screen.queryByRole('heading', {
          name: 'Login page',
        }),
      ).toBeNull()

      expect(
        screen.getByTestId(
          'navigation-type',
        ).textContent,
      ).toBe('POP')
    })

    test(`blocks access during authentication at ${path}`, async () => {
      renderProtectedRoute({
        path,
        isAuthenticated: false,
        isAuthenticating: true,
      })

      await expectDestination(
        '/login',
        'Login page',
      )

      expectProtectedPagesHidden()
      expectReplaceNavigation()
    })

    test(`rejects role information without authentication at ${path}`, async () => {
      renderProtectedRoute({
        path,
        isAuthenticated: false,
        user: {
          role_code: role,
        },
      })

      await expectDestination(
        '/login',
        'Login page',
      )

      expectProtectedPagesHidden()
      expectReplaceNavigation()
    })
  }

  test('removes protected content when authentication ends', async () => {
    render(
      <SessionTransitionHarness />,
    )

    await expectDestination(
      '/admin/dashboard',
      'Administrator dashboard',
    )

    fireEvent.click(
      screen.getByRole('button', {
        name: 'End session',
      }),
    )

    await expectDestination(
      '/login',
      'Login page',
    )

    expectProtectedPagesHidden()
    expectReplaceNavigation()
  })

  test('delegates role authorization to the next route guard', async () => {
    renderProtectedRoute({
      path: '/admin/dashboard',
      isAuthenticated: true,
      user: {
        role_code: 'citizen',
      },
    })

    await expectDestination(
      '/admin/dashboard',
      'Administrator dashboard',
    )

    expect(
      screen.getByTestId(
        'navigation-type',
      ).textContent,
    ).toBe('POP')
  })

  test('does not infer authentication from a populated user object', async () => {
    renderProtectedRoute({
      isAuthenticated: false,
      user: {
        user_id: '1',
        email: 'test@example.com',
        role_code: 'admin',
        active: true,
      },
    })

    await expectDestination(
      '/login',
      'Login page',
    )

    expectProtectedPagesHidden()
    expectReplaceNavigation()
  })

  test('keeps the login destination outside the protected route', async () => {
    renderProtectedRoute({
      path: '/login',
      isAuthenticated: false,
    })

    await expectDestination(
      '/login',
      'Login page',
    )

    expectProtectedPagesHidden()

    expect(
      screen.getByTestId(
        'navigation-type',
      ).textContent,
    ).toBe('POP')
  })
})
