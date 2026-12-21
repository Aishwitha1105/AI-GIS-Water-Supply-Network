import { Component, lazy, Suspense, useRef, useState, useSyncExternalStore } from 'react'

import {
  PanelRightClose,
  PanelRightOpen,
  Info,
  Layers3,
} from 'lucide-react'

import { useAuth } from '../hooks/useAuth.js'
import Sidebar from '../components/dashboard/Sidebar.jsx'
import DashboardHeader from '../components/dashboard/DashboardHeader.jsx'
import NotificationBell from '../components/dashboard/NotificationBell.jsx'
import IntelligenceFeed from '../components/dashboard/IntelligenceFeed.jsx'
import DashboardOverview from '../pages/dashboard/DashboardOverview.jsx'
import {
  getDashboardConfig,
} from '../features/dashboard/dashboardConfig.js'

import './DashboardLayout.css'
import '../components/dashboard/Dashboard.css'
import './ResponsiveDashboard.css'

// Keep the overview, navigation and notifications available immediately.
// Workspace code and its dependencies are loaded when the user opens that module.
const AccountProfileWorkspace = lazy(() => import('../pages/dashboard/AccountProfileWorkspace.jsx'))
const NetworkWorkspace = lazy(() => import('../pages/dashboard/NetworkWorkspace.jsx'))
const RegionalWorkspace = lazy(() => import('../pages/dashboard/RegionalWorkspace.jsx'))
const MonitoringWorkspace = lazy(() => import('../pages/dashboard/MonitoringWorkspace.jsx'))
const AnalyticsWorkspace = lazy(() => import('../pages/dashboard/AnalyticsWorkspace.jsx'))
const DemandWorkspace = lazy(() => import('../pages/dashboard/DemandWorkspace.jsx'))
const ClimateWorkspace = lazy(() => import('../pages/dashboard/ClimateWorkspace.jsx'))
const AdminUsersWorkspace = lazy(() => import('../pages/dashboard/AdminUsersWorkspace.jsx'))
const StaffJurisdictionWorkspace = lazy(() => import('../pages/dashboard/StaffJurisdictionWorkspace.jsx'))
const ReportsWorkspace = lazy(() => import('../pages/dashboard/ReportsWorkspace.jsx'))

// These files share named workspace exports. Each dynamic import has a static
// path so the production bundler can create and reuse the correct chunk.
const AllocationWorkspace = lazy(() => import('../pages/dashboard/PlanningWorkspace.jsx')
  .then((module) => ({ default: module.AllocationWorkspace })))
const HydraulicWorkspace = lazy(() => import('../pages/dashboard/PlanningWorkspace.jsx')
  .then((module) => ({ default: module.HydraulicWorkspace })))
const ComplaintsWorkspace = lazy(() => import('../pages/dashboard/OperationsWorkspace.jsx')
  .then((module) => ({ default: module.ComplaintsWorkspace })))
const TrackingWorkspace = lazy(() => import('../pages/dashboard/OperationsWorkspace.jsx')
  .then((module) => ({ default: module.TrackingWorkspace })))
const MaintenanceWorkspace = lazy(() => import('../pages/dashboard/OperationsWorkspace.jsx')
  .then((module) => ({ default: module.MaintenanceWorkspace })))
const WaterInformationWorkspace = lazy(() => import('../pages/dashboard/CitizenWaterWorkspace.jsx')
  .then((module) => ({ default: module.WaterInformationWorkspace })))
const WaterAlertsWorkspace = lazy(() => import('../pages/dashboard/CitizenWaterWorkspace.jsx')
  .then((module) => ({ default: module.WaterAlertsWorkspace })))

function WorkspaceLoading({ label }) {
  return (
    <section className="ag-placeholder" role="status" aria-live="polite" aria-busy="true">
      <p>Loading {label}…</p>
    </section>
  )
}

// Restrict loading/render failures to the selected workspace instead of losing
// the entire dashboard. The boundary is reset by the account and module key.
// React.lazy caches a rejected import; a page reload is the reliable recovery.
class WorkspaceBoundary extends Component {
  state = { failed: false }

  static getDerivedStateFromError() {
    return { failed: true }
  }

  render() {
    if (!this.state.failed) return this.props.children
    return (
      <section className="ag-placeholder" role="alert">
        <h2>Workspace could not be loaded</h2>
        <p>Try another module or reload the application. You may need to sign in again.</p>
        {this.props.moduleId !== 'overview' && (
          <button type="button" onClick={this.props.onOverview}>
            Go to Overview
          </button>
        )}
        <button type="button" onClick={() => window.location.reload()}>
          Reload application
        </button>
      </section>
    )
  }
}

function PendingModule({ module }) {
  return (
    <section className="ag-placeholder">
      <div className="ag-placeholder-icon">
        <Layers3 size={30} aria-hidden="true" />
      </div>

      <span className="ag-eyebrow">
        Workspace module
      </span>

      <h2>{module.label}</h2>

      <p>{module.description}</p>

      <div className="ag-information-note">
        <Info size={19} aria-hidden="true" />

        <span>
          This feature is not available yet.
        </span>
      </div>
    </section>
  )
}

// Match the compact navigation breakpoint in ResponsiveDashboard.css.
// Subscribe to viewport changes without changing the signed-in account or module.
const COMPACT_QUERY = '(max-width: 900px)'

function subscribeCompact(listener) {
  const media = window.matchMedia(COMPACT_QUERY)
  media.addEventListener('change', listener)
  return () => media.removeEventListener('change', listener)
}

function getCompactSnapshot() {
  return window.matchMedia(COMPACT_QUERY).matches
}

function getServerCompactSnapshot() {
  return false
}

export default function DashboardLayout() {
  const { user, logout } = useAuth()
  const [nameOverride, setNameOverride] = useState(null)
  // Tie the display override to this exact authenticated user snapshot.
  const headerUser = nameOverride && nameOverride.base === user ? nameOverride.profile : user
  function profileUpdated(profile) {
    if (String(profile.user_id) === String(user?.user_id) && profile.role_code === user?.role_code) {
      setNameOverride({ base: user, profile })
    }
  }

  const compact = useSyncExternalStore(
    subscribeCompact,
    getCompactSnapshot,
    getServerCompactSnapshot,
  )
  const navigationToggleRef = useRef(null)
  const intelligenceToggleRef = useRef(null)

  // Separate preferences prevent a mobile menu toggle from closing desktop navigation.
  const [desktopSidebarOpen, setDesktopSidebarOpen] = useState(true)
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false)
  const [desktopIntelligenceOpen, setDesktopIntelligenceOpen] = useState(false)
  const [mobileIntelligenceOpen, setMobileIntelligenceOpen] = useState(false)
  const sidebarOpen = compact ? mobileSidebarOpen : desktopSidebarOpen
  const intelligenceOpen = compact ? mobileIntelligenceOpen : desktopIntelligenceOpen

  function toggleSidebar() {
    if (compact) setMobileSidebarOpen((current) => !current)
    else setDesktopSidebarOpen((current) => !current)
  }

  function toggleIntelligence() {
    if (compact) setMobileIntelligenceOpen((current) => !current)
    else setDesktopIntelligenceOpen((current) => !current)
  }

  function closeMobileNavigation() {
    setMobileSidebarOpen(false)
    navigationToggleRef.current?.focus()
  }

  const [activeModule, setActiveModule] =
    useState('overview')

  const config = getDashboardConfig(user?.role_code)

  if (!config) {
    return (
      <main role="alert">
        <h1>Workspace unavailable</h1>

        <button type="button" onClick={logout}>
          Sign out
        </button>
      </main>
    )
  }

  const selectedModule =
    config.modules.find(
      (module) => module.id === activeModule
    ) || config.modules[0]

  function selectModule(id) {
    if (
      config.modules.some(
        (module) => module.id === id
      )
    ) {
      setActiveModule(id)
      if (compact && mobileSidebarOpen) closeMobileNavigation()
    }
  }

  function selectFromFeed(id) {
    if (!config.modules.some(module => module.id === id)) return
    selectModule(id)
    if (compact) setMobileIntelligenceOpen(false)
    else setDesktopIntelligenceOpen(false)
    intelligenceToggleRef.current?.focus()
  }

  return (
    <div
      className={[
        'aquagrid',
        sidebarOpen ? '' : 'ag-sidebar-closed',
        `ag-role-${user.role_code}`,
      ].filter(Boolean).join(' ')}
    >
      <a className="ag-skip-link" href="#ag-content">
        Skip to workspace
      </a>

      {!compact && sidebarOpen && (
        <Sidebar
          config={config}
          activeModule={selectedModule.id}
          onSelectModule={selectModule}
          onLogout={logout}
        />
      )}

      <main className="ag-main" id="ag-content" tabIndex={-1}>
        <DashboardHeader
          user={headerUser}
          config={config}
          moduleLabel={selectedModule.label}
          sidebarOpen={sidebarOpen}
          navigationToggleRef={navigationToggleRef}
          onToggleSidebar={toggleSidebar}
          onOpenProfile={() => selectModule('profile')}
        />

        {compact && sidebarOpen && (
          <Sidebar
            compact
            config={config}
            activeModule={selectedModule.id}
            onSelectModule={selectModule}
            onLogout={logout}
            onClose={closeMobileNavigation}
          />
        )}

        <NotificationBell modules={config.modules} onSelectModule={selectModule} />

        <div className="ag-workspace-heading">
          <div>
            <span className="ag-eyebrow">
              Water management
            </span>

            <h1>{config.title}</h1>

            <p>{config.subtitle}</p>
          </div>

          <div className="ag-environment">
            <span className="ag-environment-dot" />
            Research workspace
          </div>
        </div>

        <div
          className={[
            'ag-workspace',
            intelligenceOpen
              ? ''
              : 'ag-intelligence-closed',
          ].filter(Boolean).join(' ')}
        >
          <button
            type="button"
            className="ag-intelligence-rail"
            ref={intelligenceToggleRef}
            aria-label={
              intelligenceOpen
                ? 'Hide intelligence centre'
                : 'Show intelligence centre'
            }
            aria-expanded={intelligenceOpen}
            aria-controls={intelligenceOpen ? 'ag-intelligence' : undefined}
            onClick={toggleIntelligence}
          >
            {intelligenceOpen ? (
              <PanelRightClose
                size={16}
                aria-hidden="true"
              />
            ) : (
              <PanelRightOpen
                size={16}
                aria-hidden="true"
              />
            )}

            <span>{intelligenceOpen ? 'Hide intelligence feed' : 'Show intelligence feed'}</span>
          </button>

          {intelligenceOpen && (
            <IntelligenceFeed
              key={JSON.stringify([user.user_id, user.role_code, selectedModule.id])}
              user={user}
              modules={config.modules}
              title={config.intelligenceTitle}
              onSelectModule={selectFromFeed}
            />
          )}

          <section
            className="ag-board ag-glass"
            aria-label={selectedModule.label}
          >
            <div className="ag-board-banner">
              <span>
                {selectedModule.id === 'overview'
                  ? config.boardLabel
                  : selectedModule.label}
              </span>
              <span>Decision support</span>
            </div>

            <div className="ag-board-content">
              <WorkspaceBoundary
                key={JSON.stringify([user.user_id, user.role_code, selectedModule.id])}
                moduleId={selectedModule.id}
                onOverview={() => selectModule('overview')}
              >
                <Suspense fallback={<WorkspaceLoading label={selectedModule.label} />}>
                  {selectedModule.id === 'overview' ? (
                    <DashboardOverview modules={config.modules} onSelectModule={selectModule} />
                  ) : selectedModule.id === 'reports' &&
                    ['admin', 'municipality_officer'].includes(user.role_code) ? (
                    <ReportsWorkspace />
                  ) : selectedModule.id === 'profile' ? (
                    <AccountProfileWorkspace onProfileUpdated={profileUpdated} />
                  ) : selectedModule.id === 'network' &&
                    [
                      'admin',
                      'municipality_officer',
                      'field_engineer',
                    ].includes(user.role_code) ? (
                    <NetworkWorkspace />
                  ) : selectedModule.id === 'regional' &&
                    [
                      'admin',
                      'municipality_officer',
                    ].includes(user.role_code) ? (
                    <RegionalWorkspace />
                  ) : selectedModule.id === 'monitoring' &&
                    [
                      'admin',
                      'municipality_officer',
                      'field_engineer',
                    ].includes(user.role_code) ? (
                    <MonitoringWorkspace />
                  ) : selectedModule.id === 'analytics' &&
                    [
                      'admin',
                      'field_engineer',
                    ].includes(user.role_code) ? (
                    <AnalyticsWorkspace />
                  ) : selectedModule.id === 'demand' &&
                    [
                      'admin',
                      'municipality_officer',
                    ].includes(user.role_code) ? (
                    <DemandWorkspace />
                  ) : selectedModule.id === 'climate' &&
                    [
                      'admin',
                      'municipality_officer',
                    ].includes(user.role_code) ? (
                    <ClimateWorkspace />
                  ) : selectedModule.id === 'allocation' &&
                    [
                      'admin',
                      'municipality_officer',
                    ].includes(user.role_code) ? (
                    <AllocationWorkspace />
                  ) : selectedModule.id === 'hydraulic' &&
                    [
                      'admin',
                      'municipality_officer',
                    ].includes(user.role_code) ? (
                    <HydraulicWorkspace />
                  ) : selectedModule.id === 'complaints' &&
                    [
                      'admin',
                      'municipality_officer',
                      'field_engineer',
                      'citizen',
                    ].includes(user.role_code) ? (
                    <ComplaintsWorkspace />
                  ) : selectedModule.id === 'supply' &&
                    user.role_code === 'citizen' ? (
                    <WaterInformationWorkspace />
                  ) : selectedModule.id === 'alerts' &&
                    ['citizen', 'admin', 'municipality_officer'].includes(user.role_code) ? (
                    <WaterAlertsWorkspace />
                  ) : selectedModule.id === 'tracking' &&
                    user.role_code === 'citizen' ? (
                    <TrackingWorkspace />
                  ) : selectedModule.id === 'maintenance' &&
                    [
                      'admin',
                      'municipality_officer',
                      'field_engineer',
                    ].includes(user.role_code) ? (
                    <MaintenanceWorkspace />
                  ) : selectedModule.id === 'users' &&
                    user.role_code === 'admin' ? (
                    <AdminUsersWorkspace />
                  ) : selectedModule.id === 'staff_admin' &&
                    user.role_code === 'admin' ? (
                    <StaffJurisdictionWorkspace />
                  ) : selectedModule.id === 'staff_application' &&
                    user.role_code === 'citizen' ? (
                    <StaffJurisdictionWorkspace />
                  ) : selectedModule.id === 'staff_jurisdiction' &&
                    ['municipality_officer', 'field_engineer'].includes(user.role_code) ? (
                    <StaffJurisdictionWorkspace />
                  ) : (
                    <PendingModule
                      module={selectedModule}
                    />
                  )}
                </Suspense>
              </WorkspaceBoundary>
            </div>
          </section>
        </div>

        <footer className="ag-footer">
          <span>
            Map. Monitor. Predict.
          </span>

          <span>
            AI-Enabled GIS Water Supply System
          </span>
        </footer>
      </main>
    </div>
  )
}