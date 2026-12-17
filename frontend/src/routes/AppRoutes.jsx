import {
  Route,
  Routes,
  useLocation,
} from 'react-router'

import LoginPage from '../pages/LoginPage.jsx'
import RegisterPage from '../pages/RegisterPage.jsx'
import SessionPage from '../pages/SessionPage.jsx'
import UnauthorizedPage from '../pages/UnauthorizedPage.jsx'
import NotFoundPage from '../pages/NotFoundPage.jsx'

import PublicRoute from './PublicRoute.jsx'
import ProtectedRoute from './ProtectedRoute.jsx'
import RoleRoute from './RoleRoute.jsx'
import RootRedirect from './RootRedirect.jsx'

import {
  ROUTES,
} from './routeConfig.js'

import {
  USER_ROLES,
} from '../features/auth/sessionValidation.js'

export default function AppRoutes({
  registrationOperation,
  registrationEmail,
  onNavigateToLogin,
  onNavigateToRegister,
  onRegistrationSuccess,
  onClearRegistrationNotice,
}) {
  const location = useLocation()

  return (
    <Routes>
      <Route
        path={ROUTES.ROOT}
        element={<RootRedirect />}
      />

      <Route element={<PublicRoute />}>
        <Route
          path={ROUTES.LOGIN}
          element={
            <LoginPage
  key={location.key}
  onNavigateToRegister={
    onNavigateToRegister
  }
              registrationEmail={
                registrationEmail
              }
              onClearRegistrationNotice={
                onClearRegistrationNotice
              }
            />
          }
        />

        <Route
          path={ROUTES.REGISTER}
          element={
            <RegisterPage
              registrationOperation={
                registrationOperation
              }
              onNavigateToLogin={
                onNavigateToLogin
              }
              onRegistrationSuccess={
                onRegistrationSuccess
              }
            />
          }
        />
      </Route>

      <Route element={<ProtectedRoute />}>
        <Route
          element={
            <RoleRoute
              allowedRoles={[
                USER_ROLES.ADMIN,
              ]}
            />
          }
        >
          <Route
            path={ROUTES.ADMIN_DASHBOARD}
            element={<SessionPage />}
          />
        </Route>

        <Route
          element={
            <RoleRoute
              allowedRoles={[
                USER_ROLES.MUNICIPALITY_OFFICER,
              ]}
            />
          }
        >
          <Route
            path={ROUTES.OFFICER_DASHBOARD}
            element={<SessionPage />}
          />
        </Route>

        <Route
          element={
            <RoleRoute
              allowedRoles={[
                USER_ROLES.FIELD_ENGINEER,
              ]}
            />
          }
        >
          <Route
            path={ROUTES.ENGINEER_DASHBOARD}
            element={<SessionPage />}
          />
        </Route>

        <Route
          element={
            <RoleRoute
              allowedRoles={[
                USER_ROLES.CITIZEN,
              ]}
            />
          }
        >
          <Route
            path={ROUTES.CITIZEN_DASHBOARD}
            element={<SessionPage />}
          />
        </Route>
      </Route>

      <Route
        path={ROUTES.UNAUTHORIZED}
        element={<UnauthorizedPage />}
      />

      <Route
        path={ROUTES.NOT_FOUND}
        element={<NotFoundPage />}
      />
    </Routes>
  )
}
