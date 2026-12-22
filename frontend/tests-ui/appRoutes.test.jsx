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
  waitFor,
  within,
} from '@testing-library/react'

import {
  MemoryRouter,
  useLocation,
  useNavigationType,
  useNavigate,
} from 'react-router'

import {
  AuthContext,
} from '../src/context/AuthContext.js'

import App from '../src/App.jsx'

const ROLE_CASES = [
  {
    role: 'admin',
    label: 'Administrator',
    path: '/admin/dashboard',
  },
  {
    role: 'municipality_officer',
    label: 'Municipality Officer',
    path: '/officer/dashboard',
  },
  {
    role: 'field_engineer',
    label: 'Field Engineer',
    path: '/engineer/dashboard',
  },
  {
    role: 'citizen',
    label: 'Citizen',
    path: '/citizen/dashboard',
  },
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
  ['object role', { role_code: {} }],
  ['external URL role', {
    role_code: 'https://example.com',
  }],
]

const TEST_EMAIL = 'routing-test@example.com'

const TEST_PASSWORD = 'Test-only-password-2026!'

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
      first_name: 'Test',
      last_name: 'User',
      email: TEST_EMAIL,
      role_code: role,
      active: true,
      created_at: '2025-01-01T00:00:00.000Z',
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

      <p data-testid="current-search">
        {location.search}
      </p>

      <p data-testid="current-hash">
        {location.hash}
      </p>

      <button
        type="button"
        onClick={() => navigate(-1)}
      >
        Test history back
      </button>

      <button
        type="button"
        onClick={() => navigate(1)}
      >
        Test history forward
      </button>
    </div>
  )
}

const simulatedRequest = async (endpoint, options = {}, signedInUser) => {
  if (options.signal?.aborted) {
    throw new Error('Simulated request cancelled')
  }

  if (endpoint === '/network') {
    return {
      status: 200,
      data: {
        networks: [],
        count: 0,
      },
    }
  }

  // Return exactly the authenticated fixture's own public profile.
  // No request parameter is allowed to choose another identity.
  if (endpoint === '/account/profile' &&
      options.method === 'GET' && signedInUser?.active === true) {
    return { status: 200, data: { user: { ...signedInUser } } }
  }

  throw new Error(
    `Unexpected simulated API request: ${endpoint}`,
  )
}

function TestApplication({
  initialSession,
  initialEntries,
  loginRole,
  loginSpy,
  logoutSpy,
  registrationOperation,
}) {
  const [session, setSession] =
    useState(initialSession)

  async function login(email, password) {
    loginSpy(email, password)

    if (!loginRole) {
      throw new Error(
        'Unexpected simulated login',
      )
    }

    setSession(
      createAuthenticatedSession(loginRole),
    )
  }

  function logout() {
    logoutSpy()

    setSession(createGuestSession())
  }

  function hasRole(role) {
    return (
      session.isAuthenticated &&
      session.user?.role_code === role
    )
  }

  return (
    <AuthContext.Provider
  value={{
    ...session,
    login,
    logout,
    hasRole,
    request: (endpoint, options) => simulatedRequest(endpoint, options, session.user),
  }}
>
      <MemoryRouter
        initialEntries={initialEntries}
        initialIndex={initialEntries.length - 1}
      >
        <App
          registrationOperation={
            registrationOperation
          }
        />

        <NavigationProbe />
      </MemoryRouter>
    </AuthContext.Provider>
  )
}

function renderApplication({
  path = '/',
  session = createGuestSession(),
  initialEntries = [path],
  loginRole = null,
} = {}) {
  const loginSpy = vi.fn()
  const logoutSpy = vi.fn()

  const registrationOperation = {
    register: vi.fn(async () => {
      throw new Error(
        'Unexpected simulated registration',
      )
    }),
  }

  const rendered = render(
    <TestApplication
      initialSession={session}
      initialEntries={initialEntries}
      loginRole={loginRole}
      loginSpy={loginSpy}
      logoutSpy={logoutSpy}
      registrationOperation={
        registrationOperation
      }
    />,
  )

  return {
    ...rendered,
    loginSpy,
    logoutSpy,
    registrationOperation,
  }
}


// Expected route, role and navigation contracts are independent of the
// application's configuration so a misconfigured role menu cannot pass.
const DASHBOARD_DESTINATIONS = Object.freeze({
  '/admin/dashboard': {
    role: 'Administrator',
    required: ['User Management', 'Pipeline Risk & Inspection', 'Water Allocation'],
    forbidden: ['Staff Application', 'Track Requests'],
  },
  '/officer/dashboard': {
    role: 'Municipality Officer',
    required: ['My Jurisdiction', 'Water Allocation', 'Groundwater & ENSO Analysis'],
    forbidden: ['User Management', 'Pipeline Risk & Inspection', 'Staff Application'],
  },
  '/engineer/dashboard': {
    role: 'Field Engineer',
    required: ['My Jurisdiction', 'Pipeline Risk & Inspection', 'Water Monitoring'],
    forbidden: ['User Management', 'Water Allocation', 'Groundwater & ENSO Analysis'],
  },
  '/citizen/dashboard': {
    role: 'Citizen',
    required: ['Water Information', 'Track Requests', 'Staff Application'],
    forbidden: ['User Management', 'Pipeline Risk & Inspection', 'Water Allocation'],
  },
})

async function expectDestination(
  path,
  heading,
  navigationType = 'REPLACE',
) {
  const dashboard = heading === 'Signed in successfully'
    ? DASHBOARD_DESTINATIONS[path]
    : undefined

  const destinationHeading = await screen.findByRole('heading', {
    name: dashboard ? 'Overview' : heading,
    level: 1,
    exact: true,
  })
  expect(destinationHeading).toBeTruthy()

  if (dashboard) {
    const header = destinationHeading.closest('header')
    expect(header).not.toBeNull()
    expect(within(header).getAllByText(dashboard.role, { exact: true }).length)
      .toBeGreaterThan(0)

    const navigation = screen.getByRole('navigation', { name: 'Workspace navigation' })
    expect(within(navigation).getByRole('button', { name: 'Overview', exact: true })
      .getAttribute('aria-current')).toBe('page')
    for (const label of dashboard.required) {
      expect(within(navigation).getByRole('button', { name: label, exact: true })).toBeTruthy()
    }
    for (const label of dashboard.forbidden) {
      expect(within(navigation).queryByRole('button', { name: label, exact: true })).toBeNull()
    }
  }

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



function expectSessionHidden() {
  expect(screen.queryByRole('heading', { name: 'Overview', level: 1, exact: true }))
    .toBeNull()
  expect(screen.queryByRole('navigation', { name: 'Workspace navigation' }))
    .toBeNull()

  expect(
    screen.queryByRole('button', {
      name: 'Open my profile',
    }),
  ).toBeNull()

  expect(
    screen.queryByText(TEST_EMAIL, {
      exact: true,
    }),
  ).toBeNull()

  expect(
    screen.queryByRole('heading', {
      name: 'Signed in successfully',
    }),
  ).toBeNull()
}


function expectPublicPagesHidden() {
  expect(
    screen.queryByRole('heading', {
      name: 'Welcome back',
    }),
  ).toBeNull()

  expect(
    screen.queryByRole('heading', {
      name: 'Create an account',
    }),
  ).toBeNull()
}


async function expectSessionDetails(roleLabel) {
  expect(
    screen.getByRole('button', {
      name: 'Sign out',
    }),
  ).toBeTruthy()

  fireEvent.click(
    screen.getByRole('button', {
      name: 'Open my profile',
    }),
  )

  // Profile data is loaded asynchronously by the lazy workspace and GET API.
  const profile = await screen.findByRole('region', {
    name: 'My profile and account security',
  })
  expect(within(profile).getByRole('heading', {
    name: 'My profile', level: 2, exact: true,
  })).toBeTruthy()
  expect(await within(profile).findByText(TEST_EMAIL, { exact: true })).toBeTruthy()

  const roleTerm = within(profile).getByText('Account role', { exact: true })
  expect(roleTerm.nextElementSibling?.textContent).toBe(roleLabel)
  expect(within(profile).getByText('Active', { exact: true })).toBeTruthy()
}


describe('AppRoutes guest navigation', () => {
  it('redirects the root URL to the actual login page', async () => {
    renderApplication()

    await expectDestination(
      '/login',
      'Welcome back',
    )

    expectSessionHidden()
  })

  it('renders the actual login page directly', async () => {
    renderApplication({
      path: '/login',
    })

    await expectDestination(
      '/login',
      'Welcome back',
      'POP',
    )

    expect(
      screen.getByLabelText('Email address'),
    ).toBeTruthy()

    expect(
      screen.getByLabelText('Password', {
        exact: true,
      }),
    ).toBeTruthy()
  })

  it('renders the actual registration page directly', async () => {
    renderApplication({
      path: '/register',
    })

    await expectDestination(
      '/register',
      'Create an account',
      'POP',
    )

    expect(
      screen.getByLabelText('First name'),
    ).toBeTruthy()

    expect(
      screen.getByLabelText('Email address'),
    ).toBeTruthy()

    expect(
      screen.getByLabelText(
        'Confirm password',
        { exact: true },
      ),
    ).toBeTruthy()
  })

  for (const { role, path } of ROLE_CASES) {
    it(`redirects a guest away from the ${role} dashboard`, async () => {
      renderApplication({ path })

      await expectDestination(
        '/login',
        'Welcome back',
      )

      expectSessionHidden()
    })
  }

  it('renders the unauthorized page for a guest', async () => {
    renderApplication({
      path: '/unauthorized',
    })

    await expectDestination(
      '/unauthorized',
      'Access denied',
      'POP',
    )

    expectSessionHidden()
  })

  it('renders the not-found page for an unknown URL', async () => {
    renderApplication({
      path: '/unknown-application-page',
    })

    await expectDestination(
      '/unknown-application-page',
      'Page not found',
      'POP',
    )

    expectSessionHidden()
  })

  it('does not expose the reserved profile route before implementation', async () => {
    renderApplication({
      path: '/profile',
    })

    await expectDestination(
      '/profile',
      'Page not found',
      'POP',
    )

    expectSessionHidden()
  })
})

describe('AppRoutes public page navigation', () => {
  it('navigates from login to registration using the actual button', async () => {
    renderApplication({
      path: '/login',
    })

    fireEvent.click(
      screen.getByRole('button', {
        name: 'Create an account',
      }),
    )

    await expectDestination(
      '/register',
      'Create an account',
      'PUSH',
    )
  })

  it('navigates from registration to login using the actual button', async () => {
    renderApplication({
      path: '/register',
    })

    fireEvent.click(
      screen.getByRole('button', {
        name: 'Sign in',
        exact: true,
      }),
    )

    await expectDestination(
      '/login',
      'Welcome back',
      'PUSH',
    )
  })

  it('supports back and forward navigation between public pages', async () => {
    renderApplication({
      path: '/login',
    })

    fireEvent.click(
      screen.getByRole('button', {
        name: 'Create an account',
      }),
    )

    await expectDestination(
      '/register',
      'Create an account',
      'PUSH',
    )

    fireEvent.click(
      screen.getByRole('button', {
        name: 'Test history back',
      }),
    )

    await expectDestination(
      '/login',
      'Welcome back',
      'POP',
    )

    fireEvent.click(
      screen.getByRole('button', {
        name: 'Test history forward',
      }),
    )

    await expectDestination(
      '/register',
      'Create an account',
      'POP',
    )
  })
})

describe('AppRoutes authenticated entry points', () => {
  for (const { role, label, path } of ROLE_CASES) {
    for (const entryPath of [
      '/',
      '/login',
      '/register',
    ]) {
      it(`redirects ${role} from ${entryPath} to their own dashboard`, async () => {
        renderApplication({
          path: entryPath,
          session:
            createAuthenticatedSession(role),
        })

        await expectDestination(
          path,
          'Signed in successfully',
        )

        await expectSessionDetails(label)

        expectPublicPagesHidden()
      })
    }
  }
})

describe('AppRoutes role authorization matrix', () => {
  for (const account of ROLE_CASES) {
    for (const target of ROLE_CASES) {
      it(`${account.role} accessing ${target.path}`, async () => {
        renderApplication({
          path: target.path,
          session:
            createAuthenticatedSession(
              account.role,
            ),
        })

        if (account.role === target.role) {
          await expectDestination(
            target.path,
            'Signed in successfully',
            'POP',
          )

          await expectSessionDetails(account.label)
        } else {
          await expectDestination(
            '/unauthorized',
            'Access denied',
          )

          expectSessionHidden()

          expect(
            screen.getByRole('link', {
              name: 'Return to dashboard',
            }).getAttribute('href'),
          ).toBe(account.path)
        }

        expectPublicPagesHidden()
      })
    }
  }
})

describe('AppRoutes invalid authenticated sessions', () => {
  for (const [label, user] of INVALID_USERS) {
    it(`rejects ${label} at the root URL`, async () => {
      renderApplication({
        path: '/',
        session: createInvalidSession(user),
      })

      await expectDestination(
        '/unauthorized',
        'Access denied',
      )

      expectSessionHidden()

      expect(
        screen.queryByRole('link', {
          name: 'Return to dashboard',
        }),
      ).toBeNull()
    })

    it(`rejects ${label} at a protected dashboard`, async () => {
      renderApplication({
        path: '/admin/dashboard',
        session: createInvalidSession(user),
      })

      await expectDestination(
        '/unauthorized',
        'Access denied',
      )

      expectSessionHidden()
    })
  }
})

describe('AppRoutes authentication state transitions', () => {
  for (const { role, label, path } of ROLE_CASES) {
    it(`navigates ${role} to their dashboard after simulated login`, async () => {
      const { loginSpy } = renderApplication({
        path: '/login',
        loginRole: role,
      })

      fireEvent.change(
        screen.getByLabelText('Email address'),
        {
          target: {
            value: TEST_EMAIL,
          },
        },
      )

      fireEvent.change(
        screen.getByLabelText('Password', {
          exact: true,
        }),
        {
          target: {
            value: TEST_PASSWORD,
          },
        },
      )

      fireEvent.click(
        screen.getByRole('button', {
          name: 'Sign in',
          exact: true,
        }),
      )

      await expectDestination(
        path,
        'Signed in successfully',
      )

      expect(loginSpy).toHaveBeenCalledTimes(1)

      expect(loginSpy).toHaveBeenCalledWith(
        TEST_EMAIL,
        TEST_PASSWORD,
      )

      await expectSessionDetails(label)

      expectPublicPagesHidden()
    })

    it(`signs out ${role} from their dashboard`, async () => {
      const { logoutSpy } = renderApplication({
        path,
        session:
          createAuthenticatedSession(role),
      })

      fireEvent.click(
        screen.getByRole('button', {
          name: 'Sign out',
        }),
      )

      await expectDestination(
        '/login',
        'Welcome back',
      )

      expect(logoutSpy).toHaveBeenCalledTimes(1)

      expectSessionHidden()
    })
  }

  it('does not grant access from role information without authentication', async () => {
    renderApplication({
      path: '/admin/dashboard',
      session: {
        ...createGuestSession(),
        user: {
          role_code: 'admin',
        },
      },
    })

    await expectDestination(
      '/login',
      'Welcome back',
    )

    expectSessionHidden()
  })

  it('keeps an authenticating user outside protected dashboards', async () => {
    renderApplication({
      path: '/admin/dashboard',
      session: {
        ...createGuestSession(),
        status: 'authenticating',
        isAuthenticating: true,
      },
    })

    await expectDestination(
      '/login',
      'Welcome back',
    )

    expect(
      screen.getByRole('button', {
        name: 'Signing in...',
      }).disabled,
    ).toBe(true)

    expectSessionHidden()
  })
})

describe('AppRoutes error recovery integration', () => {
  it('returns a guest from an unknown route to login', async () => {
    renderApplication({
      path: '/unknown-page',
    })

    fireEvent.click(
      screen.getByRole('link', {
        name: 'Return to sign in',
      }),
    )

    await expectDestination(
      '/login',
      'Welcome back',
    )
  })

  it('returns a guest from access denial to login', async () => {
    renderApplication({
      path: '/unauthorized',
    })

    fireEvent.click(
      screen.getByRole('link', {
        name: 'Return to sign in',
      }),
    )

    await expectDestination(
      '/login',
      'Welcome back',
    )
  })

  for (const { role, label, path } of ROLE_CASES) {
    it(`recovers ${role} from an unknown route`, async () => {
      renderApplication({
        path: '/unknown-page',
        session:
          createAuthenticatedSession(role),
      })

      fireEvent.click(
        screen.getByRole('link', {
          name: 'Return to workspace',
        }),
      )

      await expectDestination(
        path,
        'Signed in successfully',
      )

      await expectSessionDetails(label)
    })

    it(`recovers ${role} from a forbidden dashboard`, async () => {
      const forbiddenPath =
        ROLE_CASES.find(
          target => target.role !== role,
        ).path

      renderApplication({
        path: forbiddenPath,
        session:
          createAuthenticatedSession(role),
      })

      await expectDestination(
        '/unauthorized',
        'Access denied',
      )

      fireEvent.click(
        screen.getByRole('link', {
          name: 'Return to dashboard',
        }),
      )

      await expectDestination(
        path,
        'Signed in successfully',
      )

      await expectSessionDetails(label)
    })

    it(`signs out ${role} from the unauthorized page`, async () => {
      const { logoutSpy } = renderApplication({
        path: '/unauthorized',
        session:
          createAuthenticatedSession(role),
      })

      fireEvent.click(
        screen.getByRole('button', {
          name: 'Sign out',
        }),
      )

      await expectDestination(
        '/login',
        'Welcome back',
      )

      expect(logoutSpy).toHaveBeenCalledTimes(1)

      expectSessionHidden()
    })
  }

  it('recovers an invalid-role session through access denial and logout', async () => {
    const { logoutSpy } = renderApplication({
      path: '/unknown-page',
      session: createInvalidSession({
        role_code: 'unknown',
      }),
    })

    fireEvent.click(
      screen.getByRole('link', {
        name: 'Resolve access issue',
      }),
    )

    await expectDestination(
      '/unauthorized',
      'Access denied',
    )

    fireEvent.click(
      screen.getByRole('button', {
        name: 'Sign out',
      }),
    )

    await expectDestination(
      '/login',
      'Welcome back',
    )

    expect(logoutSpy).toHaveBeenCalledTimes(1)

    expectSessionHidden()
  })
})

describe('AppRoutes integrated navigation history', () => {
  it('replaces the root history entry for a guest', async () => {
    renderApplication({
      initialEntries: [
        '/register',
        '/',
      ],
    })

    await expectDestination(
      '/login',
      'Welcome back',
    )

    fireEvent.click(
      screen.getByRole('button', {
        name: 'Test history back',
      }),
    )

    await expectDestination(
      '/register',
      'Create an account',
      'POP',
    )
  })

  it('replaces a forbidden dashboard history entry', async () => {
    renderApplication({
      initialEntries: [
        '/citizen/dashboard',
        '/admin/dashboard',
      ],
      session:
        createAuthenticatedSession('citizen'),
    })

    await expectDestination(
      '/unauthorized',
      'Access denied',
    )

    fireEvent.click(
      screen.getByRole('button', {
        name: 'Test history back',
      }),
    )

    await expectDestination(
      '/citizen/dashboard',
      'Signed in successfully',
      'POP',
    )
  })

  it('prevents protected page recovery through history after logout', async () => {
    renderApplication({
      initialEntries: [
        '/admin/dashboard',
        '/admin/dashboard',
      ],
      session:
        createAuthenticatedSession('admin'),
    })

    fireEvent.click(
      screen.getByRole('button', {
        name: 'Sign out',
      }),
    )

    await expectDestination(
      '/login',
      'Welcome back',
    )

    fireEvent.click(
      screen.getByRole('button', {
        name: 'Test history back',
      }),
    )

    await expectDestination(
      '/login',
      'Welcome back',
    )

    expectSessionHidden()
  })

  it('does not follow an external redirect supplied through the login URL', async () => {
    renderApplication({
      path:
        '/login?redirect=https%3A%2F%2Fexample.com',
      session:
        createAuthenticatedSession('citizen'),
    })

    await expectDestination(
      '/citizen/dashboard',
      'Signed in successfully',
    )

    expect(
      screen.getByTestId(
        'current-search',
      ).textContent,
    ).toBe('')

    expect(
      screen.getByTestId(
        'current-hash',
      ).textContent,
    ).toBe('')
  })
})
