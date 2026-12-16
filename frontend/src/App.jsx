
import { useState } from 'react'

import LoginPage from './pages/LoginPage.jsx'
import RegisterPage from './pages/RegisterPage.jsx'
import SessionPage from './pages/SessionPage.jsx'

import { useAuth } from './hooks/useAuth.js'

function App() {
  const { isAuthenticated } = useAuth()

  const [authPage, setAuthPage] =
    useState('login')

  function showLoginPage() {
    setAuthPage('login')
  }

  function showRegisterPage() {
    setAuthPage('register')
  }

  if (isAuthenticated) {
    return <SessionPage />
  }

  if (authPage === 'register') {
    return (
      <RegisterPage
        onNavigateToLogin={showLoginPage}
      />
    )
  }

  return (
    <LoginPage
      onNavigateToRegister={showRegisterPage}
    />
  )
}

export default App
