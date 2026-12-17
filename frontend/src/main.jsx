
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'

import {
  BrowserRouter,
} from 'react-router'

import './index.css'
import App from './App.jsx'

const root = createRoot(
  document.getElementById('root'),
)

async function startApplication() {
  try {
    const {
      authApi,
      apiClient,
    } = await import('./api/index.js')

    const {
      createAuthRuntime,
    } = await import(
      './features/auth/authRuntime.js'
    )

    const {
      createRegistrationOperation,
    } = await import(
      './features/auth/registrationOperation.js'
    )

    const {
      default: AuthProvider,
    } = await import(
      './context/AuthProvider.jsx'
    )

    const runtime = createAuthRuntime({
      authApi,
      apiClient,
    })

    const registrationOperation =
      createRegistrationOperation(authApi)

    root.render(
      <StrictMode>
        <AuthProvider runtime={runtime}>
          <BrowserRouter>
            <App
              registrationOperation={
                registrationOperation
              }
            />
          </BrowserRouter>
        </AuthProvider>
      </StrictMode>,
    )
  } catch {
    root.render(
      <main
        role="alert"
        style={{
          maxWidth: '640px',
          margin: '80px auto',
          padding: '24px',
          textAlign: 'center',
        }}
      >
        <h1>Application startup failed</h1>

        <p>
          The application could not initialize its
          required services.
        </p>

        <p>
          Please contact the system administrator
          or verify the application configuration.
        </p>
      </main>,
    )
  }
}

void startApplication()
