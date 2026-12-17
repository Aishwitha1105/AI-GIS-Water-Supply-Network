
import {
  describe,
  expect,
  test,
} from 'vitest'

import {
  render,
  screen,
  fireEvent,
} from '@testing-library/react'

import {
  useState,
} from 'react'

import {
  MemoryRouter,
  Routes,
  Route,
  Link,
  useLocation,
} from 'react-router'

import {
  AuthContext,
} from '../src/context/AuthContext.js'

import {
  useAuth,
} from '../src/hooks/useAuth.js'

function CounterProbe() {
  const [count, setCount] = useState(0)

  return (
    <button
      type="button"
      onClick={() => setCount(count + 1)}
    >
      Count: {count}
    </button>
  )
}

function LocationProbe() {
  const location = useLocation()

  return (
    <p data-testid="current-location">
      {location.pathname}
    </p>
  )
}

function AuthProbe() {
  const { isAuthenticated, user } = useAuth()

  return (
    <div>
      <p>
        {isAuthenticated
          ? 'Authenticated'
          : 'Unauthenticated'}
      </p>

      <p>
        {user?.role_code ?? 'No role'}
      </p>
    </div>
  )
}

describe('React testing environment', () => {
  test('provides a browser-like DOM', () => {
    expect(typeof window).toBe('object')

    expect(
      typeof document.createElement,
    ).toBe('function')
  })

  test('renders React JSX successfully', () => {
    render(
      <h1>Water Network Test Environment</h1>,
    )

    expect(
      screen.getByRole('heading', {
        name: 'Water Network Test Environment',
      }),
    ).toBeTruthy()
  })

  test('supports React state and user interaction', () => {
    render(<CounterProbe />)

    const button = screen.getByRole('button', {
      name: 'Count: 0',
    })

    fireEvent.click(button)

    expect(button.textContent).toBe(
      'Count: 1',
    )
  })

  test('supports MemoryRouter initial location', () => {
    render(
      <MemoryRouter initialEntries={['/login']}>
        <LocationProbe />
      </MemoryRouter>,
    )

    expect(
      screen.getByTestId(
        'current-location',
      ).textContent,
    ).toBe('/login')
  })

  test('supports React Router route matching', () => {
    render(
      <MemoryRouter
        initialEntries={['/admin/dashboard']}
      >
        <Routes>
          <Route
            path="/login"
            element={<h1>Login</h1>}
          />

          <Route
            path="/admin/dashboard"
            element={<h1>Administrator</h1>}
          />
        </Routes>
      </MemoryRouter>,
    )

    expect(
      screen.getByRole('heading', {
        name: 'Administrator',
      }),
    ).toBeTruthy()

    expect(
      screen.queryByRole('heading', {
        name: 'Login',
      }),
    ).toBeNull()
  })

  test('supports navigation through React Router links', async () => {
    render(
      <MemoryRouter initialEntries={['/login']}>
        <Routes>
          <Route
            path="/login"
            element={
              <Link to="/register">
                Create account
              </Link>
            }
          />

          <Route
            path="/register"
            element={<h1>Registration</h1>}
          />
        </Routes>

        <LocationProbe />
      </MemoryRouter>,
    )

    fireEvent.click(
      screen.getByRole('link', {
        name: 'Create account',
      }),
    )

    expect(
      await screen.findByRole('heading', {
        name: 'Registration',
      }),
    ).toBeTruthy()

    expect(
      screen.getByTestId(
        'current-location',
      ).textContent,
    ).toBe('/register')
  })

  test('supports unauthenticated context', () => {
    render(
      <AuthContext.Provider
        value={{
          isAuthenticated: false,
          user: null,
        }}
      >
        <AuthProbe />
      </AuthContext.Provider>,
    )

    expect(
      screen.getByText('Unauthenticated'),
    ).toBeTruthy()

    expect(
      screen.getByText('No role'),
    ).toBeTruthy()
  })

  test('supports authenticated context', () => {
    render(
      <AuthContext.Provider
        value={{
          isAuthenticated: true,
          user: {
            role_code: 'admin',
          },
        }}
      >
        <AuthProbe />
      </AuthContext.Provider>,
    )

    expect(
      screen.getByText('Authenticated'),
    ).toBeTruthy()

    expect(
      screen.getByText('admin'),
    ).toBeTruthy()
  })

  test('cleans up previously rendered components', () => {
    expect(
      document.body.childElementCount,
    ).toBe(0)
  })
})
