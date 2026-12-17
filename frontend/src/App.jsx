
import { useState } from 'react'

import LoginPage from './pages/LoginPage.jsx'
import RegisterPage from './pages/RegisterPage.jsx'
import SessionPage from './pages/SessionPage.jsx'

import { useAuth } from './hooks/useAuth.js'

function App({ registrationOperation }) {
  const { isAuthenticated } = useAuth()

  const [authPage, setAuthPage] =
    useState('login')

  const [registrationEmail, setRegistrationEmail] =
    useState('')

  function showLoginPage() {
    setRegistrationEmail('')
    setAuthPage('login')
  }

  function showRegisterPage() {
    setRegistrationEmail('')
    setAuthPage('register')
  }

  function handleRegistrationSuccess(email) {
    setRegistrationEmail(email)
    setAuthPage('login')
  }

  function clearRegistrationNotice() {
    setRegistrationEmail('')
  }

  if (isAuthenticated) {
    return <SessionPage />
  }

  if (authPage === 'register') {
    return (
      <RegisterPage
        registrationOperation={
          registrationOperation
        }
        onNavigateToLogin={showLoginPage}
        onRegistrationSuccess={
          handleRegistrationSuccess
        }
      />
    )
  }

  return (
    <LoginPage
      onNavigateToRegister={showRegisterPage}
      registrationEmail={registrationEmail}
      onClearRegistrationNotice={
        clearRegistrationNotice
      }
    />
  )
}

export default App
