
import {
  useState,
} from 'react'

import {
  useLocation,
  useNavigate,
  useNavigationType,
} from 'react-router'

import AppRoutes from './routes/AppRoutes.jsx'

import {
  ROUTES,
} from './routes/routeConfig.js'

function App({ registrationOperation }) {
  const navigate = useNavigate()
  const location = useLocation()
  const navigationType = useNavigationType()

  const [
    registrationNotice,
    setRegistrationNotice,
  ] = useState(null)

  let activeNotice = registrationNotice

  if (registrationNotice !== null) {
    if (registrationNotice.loginKey === null) {
      if (
        location.key !==
        registrationNotice.sourceKey
      ) {
        if (
          location.pathname === ROUTES.LOGIN &&
          navigationType === 'REPLACE'
        ) {
          activeNotice = {
            ...registrationNotice,
            loginKey: location.key,
          }

          setRegistrationNotice(activeNotice)
        } else {
          activeNotice = null

          setRegistrationNotice(null)
        }
      }
    } else if (
      location.pathname !== ROUTES.LOGIN ||
      location.key !== registrationNotice.loginKey
    ) {
      activeNotice = null

      setRegistrationNotice(null)
    }
  }

  const registrationEmail =
    activeNotice !== null &&
    activeNotice.loginKey === location.key &&
    location.pathname === ROUTES.LOGIN
      ? activeNotice.email
      : ''

  function showLoginPage() {
    setRegistrationNotice(null)

    navigate(ROUTES.LOGIN)
  }

  function showRegisterPage() {
    setRegistrationNotice(null)

    navigate(ROUTES.REGISTER)
  }

  function handleRegistrationSuccess(email) {
    setRegistrationNotice({
      email,
      sourceKey: location.key,
      loginKey: null,
    })

    navigate(ROUTES.LOGIN, {
      replace: true,
    })
  }

  function clearRegistrationNotice() {
    setRegistrationNotice(null)
  }

  return (
    <AppRoutes
      registrationOperation={
        registrationOperation
      }
      registrationEmail={
        registrationEmail
      }
      onNavigateToLogin={
        showLoginPage
      }
      onNavigateToRegister={
        showRegisterPage
      }
      onRegistrationSuccess={
        handleRegistrationSuccess
      }
      onClearRegistrationNotice={
        clearRegistrationNotice
      }
    />
  )
}

export default App
