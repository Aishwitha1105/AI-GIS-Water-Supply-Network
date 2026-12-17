
import { useState } from 'react'

import {
  describe,
  it,
  expect,
  vi,
} from 'vitest'

import {
  render,
  screen,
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

import UnauthorizedPage from '../src/pages/UnauthorizedPage.jsx'

import NotFoundPage from '../src/pages/NotFoundPage.jsx'

import {
  ROUTES,
} from '../src/routes/routeConfig.js'

const MISSING_ROUTE = '/nonexistent-page'

const PREVIOUS_ROUTE = '/previous-page'

const ROLE_CASES = [
  ['admin', ROUTES.ADMIN_DASHBOARD],
  ['municipality_officer', ROUTES.OFFICER_DASHBOARD],
  ['field_engineer', ROUTES.ENGINEER_DASHBOARD],
  ['citizen', ROUTES.CITIZEN_DASHBOARD],
]

const INVALID_USERS = [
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
  ['object role', { role_code: { role: 'admin' } }],
  ['external URL role', {
    role_code: 'https://example.com',
  }],
]

function createGuestSession() {
  return {
    status: 'unauthenticated',
    isAuthenticated: false,
    isAuthenticating: false,
    user: null,
  }
}

function createAuthenticatedSession(role) {
  return {
    status: 'authenticated',
    isAuthenticated: true,
    isAuthenticating: false,
    user: {
      user_id: '1',
      email: 'routing-test@example.com',
      role_code: role,
      active: true,
    },
  }
}

function createInvalidSession(user) {
  return {
    status: 'authenticated',
    isAuthenticated: true,
    isAuthenticating: false,
    user,
  }
}

function LocationProbe() {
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
        Test history back
      </button>
    </div>
  )
}

function TestApplication({
  initialSession,
  initialEntries,
  logoutSpy,
}) {
  const [session, setSession] =
    useState(initialSession)

  function logout() {
    logoutSpy()

    setSession(createGuestSession())
  }

  return (
    <AuthContext.Provider
      value={{
        ...session,
        logout,
      }}
    >
      <MemoryRouter
        initialEntries={initialEntries}
        initialIndex={initialEntries.length - 1}
      >
        <Routes>
          <Route
            path={ROUTES.LOGIN}
            element={<h1>Test login</h1>}
          />

          <Route
            path={ROUTES.UNAUTHORIZED}
            element={<UnauthorizedPage />}
          />

          <Route
            path={PREVIOUS_ROUTE}
            element={<h1>Previous page</h1>}
          />

          {ROLE_CASES.map(([role, path]) => (
            <Route
              key={role}
              path={path}
              element={
                <h1>{role} test dashboard</h1>
              }
            />
          ))}

          <Route
            path="*"
            element={<NotFoundPage />}
          />
        </Routes>

        <LocationProbe />
      </MemoryRouter>
    </AuthContext.Provider>
  )
}

function renderErrorPage(
  path,
  session = createGuestSession(),
) {
  const logoutSpy = vi.fn()

  const rendered = render(
    <TestApplication
      initialSession={session}
      initialEntries={[
        PREVIOUS_ROUTE,
        path,
      ]}
      logoutSpy={logoutSpy}
    />,
  )

  return {
    ...rendered,
    logoutSpy,
  }
}

async function expectDestination(
  path,
  heading,
  navigationType = 'REPLACE',
) {
  expect(
    await screen.findByRole('heading', {
      name: heading,
      level: 1,
    }),
  ).toBeTruthy()

  expect(
    screen.getByTestId('current-location')
      .textContent,
  ).toBe(path)

  expect(
    screen.getByTestId('navigation-type')
      .textContent,
  ).toBe(navigationType)
}

async function expectPreviousPage() {
  fireEvent.click(
    screen.getByRole('button', {
      name: 'Test history back',
    }),
  )

  await expectDestination(
    PREVIOUS_ROUTE,
    'Previous page',
    'POP',
  )
}

describe('UnauthorizedPage rendering', () => {
  it('renders the accessible page heading', () => {
    renderErrorPage(ROUTES.UNAUTHORIZED)

    expect(
      screen.getByRole('heading', {
        name: 'Access denied',
        level: 1,
      }),
    ).toBeTruthy()

    expect(
      screen.getByRole('main'),
    ).toBeTruthy()

    expect(
      screen.getByRole('region', {
        name: 'Access denied',
      }),
    ).toBeTruthy()
  })

  it('renders the correct description', () => {
    renderErrorPage(ROUTES.UNAUTHORIZED)

    expect(
      screen.getByText(
        'You do not have permission to access this page.',
      ),
    ).toBeTruthy()
  })

  it('renders the correct Unicode status message', () => {
    renderErrorPage(ROUTES.UNAUTHORIZED)

    expect(
      screen.getByText(
        '403 \u2014 Forbidden',
      ),
    ).toBeTruthy()
  })

  it('hides the decorative icon from assistive technology', () => {
    const { container } = renderErrorPage(
      ROUTES.UNAUTHORIZED,
    )

    const icon = container.querySelector(
      '.route-status-icon',
    )

    expect(icon).not.toBeNull()

    expect(
      icon.getAttribute('aria-hidden'),
    ).toBe('true')

    expect(
      icon.querySelector('svg')
        .getAttribute('focusable'),
    ).toBe('false')
  })
})

describe('UnauthorizedPage guest recovery', () => {
  it('provides a login link for guests', () => {
    renderErrorPage(ROUTES.UNAUTHORIZED)

    expect(
      screen.getByRole('link', {
        name: 'Return to sign in',
      }).getAttribute('href'),
    ).toBe(ROUTES.LOGIN)
  })

  it('does not provide a dashboard link to guests', () => {
    renderErrorPage(ROUTES.UNAUTHORIZED)

    expect(
      screen.queryByRole('link', {
        name: 'Return to dashboard',
      }),
    ).toBeNull()
  })

  it('does not provide a sign-out button to guests', () => {
    renderErrorPage(ROUTES.UNAUTHORIZED)

    expect(
      screen.queryByRole('button', {
        name: 'Sign out',
      }),
    ).toBeNull()
  })

  it('navigates guests to login and replaces history', async () => {
    renderErrorPage(ROUTES.UNAUTHORIZED)

    fireEvent.click(
      screen.getByRole('link', {
        name: 'Return to sign in',
      }),
    )

    await expectDestination(
      ROUTES.LOGIN,
      'Test login',
    )

    await expectPreviousPage()
  })
})

describe('UnauthorizedPage authenticated recovery', () => {
  for (const [role, path] of ROLE_CASES) {
    it(`provides the correct dashboard link for ${role}`, () => {
      renderErrorPage(
        ROUTES.UNAUTHORIZED,
        createAuthenticatedSession(role),
      )

      expect(
        screen.getByRole('link', {
          name: 'Return to dashboard',
        }).getAttribute('href'),
      ).toBe(path)

      expect(
        screen.queryByRole('link', {
          name: 'Return to sign in',
        }),
      ).toBeNull()
    })

    it(`returns ${role} to their own dashboard`, async () => {
      const { logoutSpy } = renderErrorPage(
        ROUTES.UNAUTHORIZED,
        createAuthenticatedSession(role),
      )

      fireEvent.click(
        screen.getByRole('link', {
          name: 'Return to dashboard',
        }),
      )

      await expectDestination(
        path,
        `${role} test dashboard`,
      )

      expect(logoutSpy).not.toHaveBeenCalled()

      await expectPreviousPage()
    })

    it(`signs out ${role} and replaces history`, async () => {
      const { logoutSpy } = renderErrorPage(
        ROUTES.UNAUTHORIZED,
        createAuthenticatedSession(role),
      )

      const button = screen.getByRole(
        'button',
        { name: 'Sign out' },
      )

      expect(
        button.getAttribute('type'),
      ).toBe('button')

      fireEvent.click(button)

      expect(logoutSpy).toHaveBeenCalledTimes(1)

      await expectDestination(
        ROUTES.LOGIN,
        'Test login',
      )

      await expectPreviousPage()
    })
  }
})

describe('UnauthorizedPage invalid role recovery', () => {
  for (const [label, user] of INVALID_USERS) {
    it(`prevents dashboard recovery for ${label}`, () => {
      renderErrorPage(
        ROUTES.UNAUTHORIZED,
        createInvalidSession(user),
      )

      expect(
        screen.queryByRole('link', {
          name: 'Return to dashboard',
        }),
      ).toBeNull()

      expect(
        screen.queryByRole('link', {
          name: 'Return to sign in',
        }),
      ).toBeNull()

      expect(
        screen.getByRole('button', {
          name: 'Sign out',
        }),
      ).toBeTruthy()
    })
  }

  it('allows an invalid-role user to sign out safely', async () => {
    const { logoutSpy } = renderErrorPage(
      ROUTES.UNAUTHORIZED,
      createInvalidSession({
        role_code: 'unknown',
      }),
    )

    fireEvent.click(
      screen.getByRole('button', {
        name: 'Sign out',
      }),
    )

    expect(logoutSpy).toHaveBeenCalledTimes(1)

    await expectDestination(
      ROUTES.LOGIN,
      'Test login',
    )

    await expectPreviousPage()
  })

  it('does not infer authentication from role information', () => {
    renderErrorPage(
      ROUTES.UNAUTHORIZED,
      {
        ...createGuestSession(),
        user: { role_code: 'admin' },
      },
    )

    expect(
      screen.getByRole('link', {
        name: 'Return to sign in',
      }).getAttribute('href'),
    ).toBe(ROUTES.LOGIN)

    expect(
      screen.queryByRole('link', {
        name: 'Return to dashboard',
      }),
    ).toBeNull()
  })
})

describe('NotFoundPage rendering', () => {
  it('renders the accessible page heading', () => {
    renderErrorPage(MISSING_ROUTE)

    expect(
      screen.getByRole('heading', {
        name: 'Page not found',
        level: 1,
      }),
    ).toBeTruthy()

    expect(
      screen.getByRole('main'),
    ).toBeTruthy()

    expect(
      screen.getByRole('region', {
        name: 'Page not found',
      }),
    ).toBeTruthy()
  })

  it('renders the correct description', () => {
    renderErrorPage(MISSING_ROUTE)

    expect(
      screen.getByText(
        'The requested page could not be found.',
      ),
    ).toBeTruthy()
  })

  it('renders the correct Unicode status message', () => {
    renderErrorPage(MISSING_ROUTE)

    expect(
      screen.getByText(
        '404 \u2014 Not found',
      ),
    ).toBeTruthy()
  })

  it('hides the decorative icon from assistive technology', () => {
    const { container } = renderErrorPage(
      MISSING_ROUTE,
    )

    const icon = container.querySelector(
      '.route-status-icon-neutral',
    )

    expect(icon).not.toBeNull()

    expect(
      icon.getAttribute('aria-hidden'),
    ).toBe('true')

    expect(
      icon.querySelector('svg')
        .getAttribute('focusable'),
    ).toBe('false')
  })
})

describe('NotFoundPage guest recovery', () => {
  it('provides the correct login recovery link', () => {
    renderErrorPage(MISSING_ROUTE)

    expect(
      screen.getByRole('link', {
        name: 'Return to sign in',
      }).getAttribute('href'),
    ).toBe(ROUTES.LOGIN)
  })

  it('does not provide workspace recovery to guests', () => {
    renderErrorPage(MISSING_ROUTE)

    expect(
      screen.queryByRole('link', {
        name: 'Return to workspace',
      }),
    ).toBeNull()

    expect(
      screen.queryByRole('link', {
        name: 'Resolve access issue',
      }),
    ).toBeNull()
  })

  it('returns guests to login and replaces history', async () => {
    renderErrorPage(MISSING_ROUTE)

    fireEvent.click(
      screen.getByRole('link', {
        name: 'Return to sign in',
      }),
    )

    await expectDestination(
      ROUTES.LOGIN,
      'Test login',
    )

    await expectPreviousPage()
  })

  it('does not infer authentication from role information', () => {
    renderErrorPage(
      MISSING_ROUTE,
      {
        ...createGuestSession(),
        user: { role_code: 'admin' },
      },
    )

    expect(
      screen.getByRole('link', {
        name: 'Return to sign in',
      }).getAttribute('href'),
    ).toBe(ROUTES.LOGIN)
  })
})

describe('NotFoundPage authenticated recovery', () => {
  for (const [role, path] of ROLE_CASES) {
    it(`provides the correct workspace link for ${role}`, () => {
      renderErrorPage(
        MISSING_ROUTE,
        createAuthenticatedSession(role),
      )

      expect(
        screen.getByRole('link', {
          name: 'Return to workspace',
        }).getAttribute('href'),
      ).toBe(path)

      expect(
        screen.queryByRole('link', {
          name: 'Resolve access issue',
        }),
      ).toBeNull()
    })

    it(`returns ${role} to their workspace and replaces history`, async () => {
      const { logoutSpy } = renderErrorPage(
        MISSING_ROUTE,
        createAuthenticatedSession(role),
      )

      fireEvent.click(
        screen.getByRole('link', {
          name: 'Return to workspace',
        }),
      )

      await expectDestination(
        path,
        `${role} test dashboard`,
      )

      expect(logoutSpy).not.toHaveBeenCalled()

      await expectPreviousPage()
    })
  }
})

describe('NotFoundPage invalid role recovery', () => {
  for (const [label, user] of INVALID_USERS) {
    it(`provides safe recovery for ${label}`, () => {
      renderErrorPage(
        MISSING_ROUTE,
        createInvalidSession(user),
      )

      expect(
        screen.getByRole('link', {
          name: 'Resolve access issue',
        }).getAttribute('href'),
      ).toBe(ROUTES.UNAUTHORIZED)

      expect(
        screen.queryByRole('link', {
          name: 'Return to workspace',
        }),
      ).toBeNull()

      expect(
        screen.queryByRole('link', {
          name: 'Return to sign in',
        }),
      ).toBeNull()
    })
  }

  it('supports complete recovery through access denial and logout', async () => {
    const { logoutSpy } = renderErrorPage(
      MISSING_ROUTE,
      createInvalidSession({
        role_code: 'unknown',
      }),
    )

    fireEvent.click(
      screen.getByRole('link', {
        name: 'Resolve access issue',
      }),
    )

    await expectDestination(
      ROUTES.UNAUTHORIZED,
      'Access denied',
    )

    expect(
      screen.queryByRole('link', {
        name: 'Return to dashboard',
      }),
    ).toBeNull()

    fireEvent.click(
      screen.getByRole('button', {
        name: 'Sign out',
      }),
    )

    expect(logoutSpy).toHaveBeenCalledTimes(1)

    await expectDestination(
      ROUTES.LOGIN,
      'Test login',
    )

    await expectPreviousPage()
  })
})
