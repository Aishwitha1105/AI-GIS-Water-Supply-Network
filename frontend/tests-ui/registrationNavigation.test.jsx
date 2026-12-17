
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
} from '@testing-library/react'

import {
  MemoryRouter,
  useLocation,
  useNavigate,
  useNavigationType,
} from 'react-router'

import {
  AuthContext,
} from '../src/context/AuthContext.js'

import App from '../src/App.jsx'

const TEST_EMAIL =
  'registration-test@example.com'

const TEST_PASSWORD =
  'Test-only-password-2026!'

const SUCCESS_MESSAGE =
  'Account created successfully. Please sign in to continue.'

function NavigationProbe() {
  const location = useLocation()
  const navigate = useNavigate()
  const navigationType = useNavigationType()

  return (
    <div>
      <p data-testid="current-path">
        {location.pathname}
      </p>

      <p data-testid="current-search">
        {location.search}
      </p>

      <p data-testid="current-hash">
        {location.hash}
      </p>

      <p data-testid="location-state">
        {JSON.stringify(location.state)}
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

      <button
        type="button"
        onClick={() => navigate(1)}
      >
        Test history forward
      </button>

      <button
        type="button"
        onClick={() => navigate('/unknown-page')}
      >
        Test unknown page
      </button>
    </div>
  )
}

function renderApplication({
  initialEntries = ['/register'],
} = {}) {
  const login = vi.fn(async () => {})

  const logout = vi.fn()

  const registrationOperation = {
    register: vi.fn(async payload => ({
      user_id: '100',
      first_name: payload.first_name,
      last_name: payload.last_name,
      email: payload.email,
      role_code: 'citizen',
      active: true,
      created_at: '2025-01-01T00:00:00.000Z',
    })),
  }

  const auth = {
    status: 'unauthenticated',
    isAuthenticated: false,
    isAuthenticating: false,
    user: null,
    login,
    logout,
    hasRole: () => false,
  }

  const rendered = render(
    <AuthContext.Provider value={auth}>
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
    </AuthContext.Provider>,
  )

  return {
    ...rendered,
    login,
    logout,
    registrationOperation,
  }
}

function changeField(label, value) {
  fireEvent.change(
    screen.getByLabelText(label, {
      exact: true,
    }),
    {
      target: { value },
    },
  )
}

function fillRegistrationForm() {
  changeField('First name', 'Test')

  changeField(
    'Last name (optional)',
    'Citizen',
  )

  changeField(
    'Email address',
    TEST_EMAIL,
  )

  changeField(
    'Password',
    TEST_PASSWORD,
  )

  changeField(
    'Confirm password',
    TEST_PASSWORD,
  )
}

async function completeRegistration() {
  fillRegistrationForm()

  fireEvent.click(
    screen.getByRole('button', {
      name: 'Create account',
      exact: true,
    }),
  )

  await screen.findByRole('heading', {
    name: 'Welcome back',
    level: 1,
  })

  await waitFor(() => {
    expect(
      screen.getByTestId(
        'current-path',
      ).textContent,
    ).toBe('/login')
  })
}

function expectNoticeVisible() {
  expect(
    screen.getByText(SUCCESS_MESSAGE),
  ).toBeTruthy()
}

function expectNoticeHidden() {
  expect(
    screen.queryByText(SUCCESS_MESSAGE),
  ).toBeNull()
}

function expectCleanLogin() {
  expectNoticeHidden()

  expect(
    screen.getByLabelText(
      'Email address',
    ).value,
  ).toBe('')

  expect(
    screen.getByLabelText(
      'Password',
      { exact: true },
    ).value,
  ).toBe('')
}

describe('Registration navigation success', () => {
  it('redirects to login after successful registration', async () => {
    renderApplication()

    await completeRegistration()

    expect(
      screen.getByTestId(
        'navigation-type',
      ).textContent,
    ).toBe('REPLACE')
  })

  it('displays the registration success notification', async () => {
    renderApplication()

    await completeRegistration()

    expectNoticeVisible()
  })

  it('prefills the registered email', async () => {
    renderApplication()

    await completeRegistration()

    expect(
      screen.getByLabelText(
        'Email address',
      ).value,
    ).toBe(TEST_EMAIL)
  })

  it('does not transfer the registration password', async () => {
    renderApplication()

    await completeRegistration()

    expect(
      screen.getByLabelText(
        'Password',
        { exact: true },
      ).value,
    ).toBe('')
  })

  it('does not automatically authenticate the citizen', async () => {
    const { login } = renderApplication()

    await completeRegistration()

    expect(login).not.toHaveBeenCalled()

    expect(
      screen.queryByRole('heading', {
        name: 'Signed in successfully',
      }),
    ).toBeNull()
  })

  it('submits only the required registration fields', async () => {
    const {
      registrationOperation,
    } = renderApplication()

    await completeRegistration()

    expect(
      registrationOperation.register,
    ).toHaveBeenCalledTimes(1)

    expect(
      registrationOperation.register,
    ).toHaveBeenCalledWith(
      {
        first_name: 'Test',
        last_name: 'Citizen',
        email: TEST_EMAIL,
        password: TEST_PASSWORD,
      },
      {
        signal: expect.any(AbortSignal),
      },
    )
  })

  it('does not place credentials in the URL or router state', async () => {
    renderApplication()

    await completeRegistration()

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

    const state =
      screen.getByTestId(
        'location-state',
      ).textContent

    expect(state).not.toContain(TEST_EMAIL)

    expect(state).not.toContain(TEST_PASSWORD)
  })
})

describe('Registration notification clearing', () => {
  it('clears the notice when the login email is edited', async () => {
    renderApplication()

    await completeRegistration()

    changeField(
      'Email address',
      'another-test@example.com',
    )

    expectNoticeHidden()
  })

  it('clears the notice when valid login begins', async () => {
    const { login } = renderApplication()

    await completeRegistration()

    changeField(
      'Password',
      TEST_PASSWORD,
    )

    fireEvent.click(
      screen.getByRole('button', {
        name: 'Sign in',
        exact: true,
      }),
    )

    await waitFor(() => {
      expect(login).toHaveBeenCalledWith(
        TEST_EMAIL,
        TEST_PASSWORD,
      )

      expectNoticeHidden()
    })
  })

  it('clears the notice when navigating through the registration button', async () => {
    renderApplication()

    await completeRegistration()

    fireEvent.click(
      screen.getByRole('button', {
        name: 'Create an account',
      }),
    )

    await screen.findByRole('heading', {
      name: 'Create an account',
    })

    fireEvent.click(
      screen.getByRole('button', {
        name: 'Sign in',
        exact: true,
      }),
    )

    await screen.findByRole('heading', {
      name: 'Welcome back',
    })

    expectCleanLogin()
  })
})

describe('Registration notification history lifecycle', () => {
  it('does not restore the notice through browser back navigation', async () => {
    renderApplication({
      initialEntries: [
        '/login',
        '/register',
      ],
    })

    await completeRegistration()

    expectNoticeVisible()

    fireEvent.click(
      screen.getByRole('button', {
        name: 'Test history back',
      }),
    )

    await waitFor(() => {
      expect(
        screen.getByTestId(
          'navigation-type',
        ).textContent,
      ).toBe('POP')
    })

    expectCleanLogin()
  })

  it('does not restore the notice through browser forward navigation', async () => {
    renderApplication({
      initialEntries: [
        '/unknown-page',
        '/register',
      ],
    })

    await completeRegistration()

    fireEvent.click(
      screen.getByRole('button', {
        name: 'Test history back',
      }),
    )

    await screen.findByRole('heading', {
      name: 'Page not found',
    })

    fireEvent.click(
      screen.getByRole('button', {
        name: 'Test history forward',
      }),
    )

    await screen.findByRole('heading', {
      name: 'Welcome back',
    })

    expectCleanLogin()
  })

  it('does not restore the notice after not-found page recovery', async () => {
    renderApplication()

    await completeRegistration()

    fireEvent.click(
      screen.getByRole('button', {
        name: 'Test unknown page',
      }),
    )

    await screen.findByRole('heading', {
      name: 'Page not found',
    })

    fireEvent.click(
      screen.getByRole('link', {
        name: 'Return to sign in',
      }),
    )

    await screen.findByRole('heading', {
      name: 'Welcome back',
    })

    expectCleanLogin()
  })
})
