
export function createAuthApi(client) {
  if (!client || typeof client.request !== 'function') {
    throw new Error('A valid API client is required')
  }

  function login(email, password, { signal } = {}) {
    return client.request('/auth/login', {
      method: 'POST',
      body: {
        email,
        password,
      },
      signal,
    })
  }

  function register(
    {
      first_name,
      last_name = null,
      email,
      password,
    },
    { signal } = {},
  ) {
    return client.request('/auth/register', {
      method: 'POST',
      body: {
        first_name,
        last_name,
        email,
        password,
      },
      signal,
    })
  }

  function getProfile(token, { signal } = {}) {
    return client.request('/auth/me', {
      method: 'GET',
      token,
      signal,
    })
  }

  return Object.freeze({
    login,
    register,
    getProfile,
  })
}
