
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
  act,
} from '@testing-library/react'

import {
  MemoryRouter,
  useLocation,
  useNavigate,
} from 'react-router'

import {
  useState,
} from 'react'

import {
  AuthContext,
} from '../src/context/AuthContext.js'

import {
  ApiError,
} from '../src/utils/apiError.js'

import App from '../src/App.jsx'

const TEST_EMAIL =
  'registration-test@example.com'

const SECOND_EMAIL =
  'second-registration@example.com'

const TEST_PASSWORD =
  'Test-only-password-2026!'

const SUCCESS_MESSAGE =
  'Account created successfully. Please sign in to continue.'

const PRIVATE_ERROR =
  'Internal database diagnostic test message'

function createUser(payload) {
  return {
    user_id: '100',
    first_name: payload.first_name,
    last_name: payload.last_name,
    email: payload.email,
    role_code: 'citizen',
    active: true,
    created_at: '2025-01-01T00:00:00.000Z',
  }
}

function createDeferred() {
  let resolve
  let reject

  const promise = new Promise(
    (resolvePromise, rejectPromise) => {
      resolve = resolvePromise
      reject = rejectPromise
    },
  )

  return {
    promise,
    resolve,
    reject,
  }
}

function NavigationProbe() {
  const location = useLocation()
  const navigate = useNavigate()

  return (
    <div>
      <p data-testid="current-path">
        {location.pathname}
      </p>

      <p data-testid="location-state">
        {JSON.stringify(location.state)}
      </p>

      <p data-testid="location-url">
        {location.pathname}
        {location.search}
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
        onClick={() => navigate('/unknown-page')}
      >
        Test unknown page
      </button>
    </div>
  )
}

function TestHarness({
  registrationOperation,
  login,
}) {
  const [revision, setRevision] =
    useState(0)

  const auth = {
    status: 'unauthenticated',
    isAuthenticated: false,
    isAuthenticating: false,
    user: null,
    login,
    logout: () => {},
    hasRole: () => false,
  }

  return (
    <AuthContext.Provider value={auth}>
      <App
        registrationOperation={
          registrationOperation
        }
      />

      <NavigationProbe />

      <p data-testid="revision">
        {revision}
      </p>

      <button
        type="button"
        onClick={() => {
          setRevision(current => current + 1)
        }}
      >
        Test ordinary rerender
      </button>
    </AuthContext.Provider>
  )
}

function renderApplication({
  initialEntries = ['/register'],
  register = vi.fn(async payload =>
    createUser(payload),
  ),
  login = vi.fn(async () => {}),
} = {}) {
  const registrationOperation = {
    register,
  }

  render(
    <MemoryRouter
      initialEntries={initialEntries}
      initialIndex={initialEntries.length - 1}
    >
      <TestHarness
        registrationOperation={
          registrationOperation
        }
        login={login}
      />
    </MemoryRouter>,
  )

  return {
    register,
    login,
  }
}

function field(label) {
  return screen.getByLabelText(
    label,
    { exact: true },
  )
}

function changeField(label, value) {
  fireEvent.change(
    field(label),
    {
      target: { value },
    },
  )
}

function button(name) {
  return screen.getByRole(
    'button',
    {
      name,
      exact: true,
    },
  )
}

function fillRegistrationForm({
  email = TEST_EMAIL,
  password = TEST_PASSWORD,
  confirmation = password,
  firstName = 'Test',
  lastName = 'Citizen',
} = {}) {
  changeField('First name', firstName)

  changeField(
    'Last name (optional)',
    lastName,
  )

  changeField('Email address', email)

  changeField('Password', password)

  changeField(
    'Confirm password',
    confirmation,
  )
}

function submitRegistration() {
  fireEvent.click(
    button('Create account'),
  )
}

async function completeRegistration(
  options = {},
) {
  fillRegistrationForm(options)

  submitRegistration()

  await screen.findByRole('heading', {
    name: 'Welcome back',
    level: 1,
  })

  expect(
    screen.getByTestId(
      'current-path',
    ).textContent,
  ).toBe('/login')
}

function expectRegistrationPage() {
  expect(
    screen.getByRole('heading', {
      name: 'Create an account',
      level: 1,
    }),
  ).toBeTruthy()

  expect(
    screen.getByTestId(
      'current-path',
    ).textContent,
  ).toBe('/register')

  expect(
    screen.queryByText(SUCCESS_MESSAGE),
  ).toBeNull()
}

function expectPasswordsCleared() {
  expect(field('Password').value).toBe('')

  expect(
    field('Confirm password').value,
  ).toBe('')
}

function expectCleanLogin() {
  expect(
    screen.getByRole('heading', {
      name: 'Welcome back',
      level: 1,
    }),
  ).toBeTruthy()

  expect(
    screen.queryByText(SUCCESS_MESSAGE),
  ).toBeNull()

  expect(
    field('Email address').value,
  ).toBe('')

  expect(
    field('Password').value,
  ).toBe('')
}

describe('Registration API failures', () => {
  const failureCases = [
    {
      name: 'registration conflict',
      error: new ApiError(PRIVATE_ERROR, {
        status: 409,
        code: 'EMAIL_ALREADY_EXISTS',
      }),
      message:
        'Unable to create an account with the supplied details.',
    },
    {
      name: 'network failure',
      error: new ApiError(PRIVATE_ERROR, {
        code: 'NETWORK_ERROR',
      }),
      message:
        'Unable to connect to the server. Check your connection and try again.',
    },
    {
      name: 'request timeout',
      error: new ApiError(PRIVATE_ERROR, {
        code: 'REQUEST_TIMEOUT',
      }),
      message:
        'The request timed out. Please try again.',
    },
    {
      name: 'rate limiting',
      error: new ApiError(PRIVATE_ERROR, {
        status: 429,
        code: 'RATE_LIMITED',
      }),
      message:
        'Too many attempts. Please try again later.',
    },
    {
      name: 'server failure',
      error: new ApiError(PRIVATE_ERROR, {
        status: 500,
        code: 'INTERNAL_SERVER_ERROR',
      }),
      message:
        'The service is temporarily unavailable. Please try again later.',
    },
    {
      name: 'forbidden request',
      error: new ApiError(PRIVATE_ERROR, {
        status: 403,
        code: 'FORBIDDEN',
      }),
      message:
        'You do not have permission to perform this action.',
    },
    {
      name: 'invalid API response',
      error: new ApiError(PRIVATE_ERROR, {
        code: 'INVALID_API_RESPONSE',
      }),
      message:
        'The server returned an unexpected response. Please try again.',
    },
    {
      name: 'unexpected JavaScript error',
      error: new Error(PRIVATE_ERROR),
      message:
        'Unable to create an account. Please try again.',
    },
  ]

  for (const {
    name,
    error,
    message,
  } of failureCases) {
    it(`handles ${name} safely`, async () => {
      const register =
        vi.fn().mockRejectedValue(error)

      const { login } =
        renderApplication({ register })

      fillRegistrationForm()

      submitRegistration()

      const alert =
        await screen.findByRole('alert')

      expect(alert.textContent).toBe(message)

      expect(
        screen.queryByText(PRIVATE_ERROR),
      ).toBeNull()

      expectRegistrationPage()

      expectPasswordsCleared()

      expect(
        field('Email address').value,
      ).toBe(TEST_EMAIL)

      expect(
        button('Create account').disabled,
      ).toBe(false)

      expect(register).toHaveBeenCalledTimes(1)

      expect(login).not.toHaveBeenCalled()
    })
  }
})

describe('Registration client validation', () => {
  const invalidCases = [
    {
      name: 'missing first name',
      label: 'First name',
      value: '',
    },
    {
      name: 'invalid email',
      label: 'Email address',
      value: 'invalid-email',
    },
    {
      name: 'short password',
      label: 'Password',
      value: 'short',
    },
    {
      name: 'mismatched confirmation',
      label: 'Confirm password',
      value: 'Different-password-2026!',
    },
    {
      name: 'missing confirmation',
      label: 'Confirm password',
      value: '',
    },
  ]

  for (const {
    name,
    label,
    value,
  } of invalidCases) {
    it(`blocks ${name}`, () => {
      const { register } =
        renderApplication()

      fillRegistrationForm()

      changeField(label, value)

      submitRegistration()

      expect(register).not.toHaveBeenCalled()

      expectRegistrationPage()

      expect(
        field(label).getAttribute(
          'aria-invalid',
        ),
      ).toBe('true')

      expect(document.activeElement).toBe(
        field(label),
      )
    })
  }
})

describe('Pending registration requests', () => {
  it('disables form controls while registration is pending', async () => {
    const deferred = createDeferred()

    const register = vi.fn(
      () => deferred.promise,
    )

    renderApplication({ register })

    fillRegistrationForm()

    submitRegistration()

    expect(
      button('Creating account...').disabled,
    ).toBe(true)

    expect(
      button('Sign in').disabled,
    ).toBe(true)

    for (const label of [
      'First name',
      'Last name (optional)',
      'Email address',
      'Password',
      'Confirm password',
    ]) {
      expect(field(label).disabled).toBe(true)
    }

    expect(
      button('Show password').disabled,
    ).toBe(true)

    expect(
      button('Show confirm password').disabled,
    ).toBe(true)

    expect(
      screen.getByText(
        'Please wait while your account is created.',
      ),
    ).toBeTruthy()

    await act(async () => {
      deferred.resolve(
        createUser(register.mock.calls[0][0]),
      )
    })

    await screen.findByRole('heading', {
      name: 'Welcome back',
    })
  })

  it('prevents duplicate submission events', async () => {
    const deferred = createDeferred()

    const register = vi.fn(
      () => deferred.promise,
    )

    renderApplication({ register })

    fillRegistrationForm()

    const form =
      field('Email address').closest('form')

    fireEvent.submit(form)
    fireEvent.submit(form)
    fireEvent.submit(form)

    expect(register).toHaveBeenCalledTimes(1)

    await act(async () => {
      deferred.resolve(
        createUser(register.mock.calls[0][0]),
      )
    })

    await screen.findByRole('heading', {
      name: 'Welcome back',
    })

    expect(register).toHaveBeenCalledTimes(1)
  })

  it('does not show success before the request resolves', async () => {
    const deferred = createDeferred()

    const register = vi.fn(
      () => deferred.promise,
    )

    const { login } =
      renderApplication({ register })

    fillRegistrationForm()

    submitRegistration()

    expectRegistrationPage()

    expect(login).not.toHaveBeenCalled()

    expect(
      screen.queryByRole('heading', {
        name: 'Welcome back',
      }),
    ).toBeNull()

    await act(async () => {
      deferred.resolve(
        createUser(register.mock.calls[0][0]),
      )
    })

    await screen.findByRole('heading', {
      name: 'Welcome back',
    })

    expect(
      screen.getByText(SUCCESS_MESSAGE),
    ).toBeTruthy()
  })
})

describe('Registration cancellation', () => {
  it('aborts a pending request when leaving registration', async () => {
    const deferred = createDeferred()

    const register = vi.fn(
      () => deferred.promise,
    )

    renderApplication({
      initialEntries: [
        '/login',
        '/register',
      ],
      register,
    })

    fillRegistrationForm()

    submitRegistration()

    const signal =
      register.mock.calls[0][1].signal

    expect(signal.aborted).toBe(false)

    fireEvent.click(
      button('Test history back'),
    )

    await screen.findByRole('heading', {
      name: 'Welcome back',
    })

    expect(signal.aborted).toBe(true)

    await act(async () => {
      deferred.reject(
        new ApiError('Cancelled', {
          code: 'REQUEST_CANCELLED',
        }),
      )
    })

    expectCleanLogin()

    expect(
      screen.queryByRole('alert'),
    ).toBeNull()
  })

  it('ignores a late successful response after cancellation', async () => {
    const deferred = createDeferred()

    const register = vi.fn(
      () => deferred.promise,
    )

    renderApplication({ register })

    fillRegistrationForm()

    submitRegistration()

    fireEvent.click(
      button('Test unknown page'),
    )

    await screen.findByRole('heading', {
      name: 'Page not found',
    })

    expect(
      register.mock.calls[0][1].signal.aborted,
    ).toBe(true)

    await act(async () => {
      deferred.resolve(
        createUser(register.mock.calls[0][0]),
      )
    })

    expect(
      screen.getByTestId(
        'current-path',
      ).textContent,
    ).toBe('/unknown-page')

    expect(
      screen.queryByText(SUCCESS_MESSAGE),
    ).toBeNull()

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

  it('handles a cancelled request without displaying an error', async () => {
    const register =
      vi.fn().mockRejectedValue(
        new ApiError('Cancelled', {
          code: 'REQUEST_CANCELLED',
        }),
      )

    renderApplication({ register })

    fillRegistrationForm()

    submitRegistration()

    await waitFor(() => {
      expect(
        button('Create account').disabled,
      ).toBe(false)
    })

    expectRegistrationPage()

    expectPasswordsCleared()

    expect(
      screen.queryByRole('alert'),
    ).toBeNull()
  })
})

describe('Registration retry and repetition', () => {
  it('permits a successful retry after registration failure', async () => {
    const register = vi.fn()

    register.mockRejectedValueOnce(
      new ApiError(PRIVATE_ERROR, {
        code: 'NETWORK_ERROR',
      }),
    )

    register.mockImplementationOnce(
      async payload => createUser(payload),
    )

    renderApplication({ register })

    fillRegistrationForm()

    submitRegistration()

    await screen.findByRole('alert')

    expectPasswordsCleared()

    changeField('Password', TEST_PASSWORD)

    changeField(
      'Confirm password',
      TEST_PASSWORD,
    )

    submitRegistration()

    await screen.findByRole('heading', {
      name: 'Welcome back',
    })

    expect(register).toHaveBeenCalledTimes(2)

    expect(
      screen.getByText(SUCCESS_MESSAGE),
    ).toBeTruthy()

    expect(
      screen.queryByRole('alert'),
    ).toBeNull()
  })

  it('prefills only the most recently registered email', async () => {
    const { register, login } =
      renderApplication()

    await completeRegistration()

    expect(
      field('Email address').value,
    ).toBe(TEST_EMAIL)

    fireEvent.click(
      button('Create an account'),
    )

    await screen.findByRole('heading', {
      name: 'Create an account',
    })

    expect(
      field('Email address').value,
    ).toBe('')

    await completeRegistration({
      email: SECOND_EMAIL,
    })

    expect(
      field('Email address').value,
    ).toBe(SECOND_EMAIL)

    expect(
      field('Password').value,
    ).toBe('')

    expect(
      screen.getAllByText(SUCCESS_MESSAGE),
    ).toHaveLength(1)

    expect(register).toHaveBeenCalledTimes(2)

    expect(login).not.toHaveBeenCalled()
  })
})

describe('Login form state lifecycle', () => {
  it('preserves entered credentials during an ordinary rerender', () => {
    renderApplication({
      initialEntries: ['/login'],
    })

    changeField('Email address', TEST_EMAIL)

    changeField('Password', TEST_PASSWORD)

    fireEvent.click(
      button('Test ordinary rerender'),
    )

    expect(
      screen.getByTestId('revision').textContent,
    ).toBe('1')

    expect(
      field('Email address').value,
    ).toBe(TEST_EMAIL)

    expect(
      field('Password').value,
    ).toBe(TEST_PASSWORD)
  })

  it('clears credentials when returning to a different login history entry', async () => {
    renderApplication({
      initialEntries: [
        '/login',
        '/login',
      ],
    })

    changeField('Email address', TEST_EMAIL)

    changeField('Password', TEST_PASSWORD)

    fireEvent.click(
      button('Test history back'),
    )

    await waitFor(() => {
      expectCleanLogin()
    })
  })

  it('resets password visibility when changing login history entries', async () => {
    renderApplication({
      initialEntries: [
        '/login',
        '/login',
      ],
    })

    changeField('Password', TEST_PASSWORD)

    fireEvent.click(
      button('Show password'),
    )

    expect(field('Password').type).toBe('text')

    fireEvent.click(
      button('Test history back'),
    )

    await waitFor(() => {
      expect(field('Password').type).toBe(
        'password',
      )

      expect(
        field('Password').value,
      ).toBe('')
    })
  })
})

describe('Registration data privacy', () => {
  it('does not write registration or login data to browser storage', async () => {
    const storageWrite = vi.spyOn(
      Storage.prototype,
      'setItem',
    )

    renderApplication()

    await completeRegistration()

    changeField('Password', TEST_PASSWORD)

    fireEvent.click(
      button('Sign in'),
    )

    await waitFor(() => {
      expect(
        button('Sign in').disabled,
      ).toBe(false)
    })

    expect(
      storageWrite,
    ).not.toHaveBeenCalled()
  })

  it('does not include registration data in URL or router state', async () => {
    renderApplication()

    await completeRegistration()

    expect(
      screen.getByTestId(
        'location-url',
      ).textContent,
    ).toBe('/login')

    expect(
      screen.getByTestId(
        'location-state',
      ).textContent,
    ).toBe('null')

    expect(
      screen.getByTestId(
        'location-url',
      ).textContent,
    ).not.toContain(TEST_EMAIL)

    expect(
      screen.getByTestId(
        'location-url',
      ).textContent,
    ).not.toContain(TEST_PASSWORD)
  })
})
