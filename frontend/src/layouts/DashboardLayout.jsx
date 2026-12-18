
import { useState } from 'react'

import {
  PanelRightClose,
  PanelRightOpen,
  ShieldCheck,
  Database,
  Info,
  UserRound,
  Layers3,
} from 'lucide-react'

import { useAuth } from '../hooks/useAuth.js'
import Sidebar from '../components/dashboard/Sidebar.jsx'
import DashboardHeader from '../components/dashboard/DashboardHeader.jsx'
import NetworkWorkspace from '../pages/dashboard/NetworkWorkspace.jsx'
import RegionalWorkspace from '../pages/dashboard/RegionalWorkspace.jsx'
import {
  getDashboardConfig,
} from '../features/dashboard/dashboardConfig.js'

import './DashboardLayout.css'
import '../components/dashboard/Dashboard.css'

function ProfileOverview({ user, config }) {
  const name = [
    user.first_name,
    user.last_name,
  ].filter(Boolean).join(' ')

  return (
    <section className="ag-placeholder">
      <div className="ag-placeholder-icon">
        <UserRound size={28} aria-hidden="true" />
      </div>

      <h2>My profile</h2>

      <dl className="ag-profile-details">
        <div>
          <dt>Name</dt>
          <dd>{name || 'Not provided'}</dd>
        </div>

        <div>
          <dt>Email address</dt>
          <dd>{user.email}</dd>
        </div>

        <div>
          <dt>Account role</dt>
          <dd>{config.roleLabel}</dd>
        </div>

        <div>
          <dt>Account status</dt>
          <dd>{user.active ? 'Active' : 'Inactive'}</dd>
        </div>
      </dl>

      <p>
        Profile editing and password management
        will be connected in the account management
        module.
      </p>
    </section>
  )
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
          This module is awaiting integration.
          Operational information will appear after
          its authorized data services are connected.
        </span>
      </div>
    </section>
  )
}

export default function DashboardLayout({
  children,
  intelligence,
}) {
  const { user, logout } = useAuth()

  const [sidebarOpen, setSidebarOpen] = useState(true)
  const [intelligenceOpen, setIntelligenceOpen] =
    useState(true)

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
    }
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

      {sidebarOpen && (
        <Sidebar
          config={config}
          activeModule={selectedModule.id}
          onSelectModule={selectModule}
          onLogout={logout}
        />
      )}

      <main className="ag-main" id="ag-content">
        <DashboardHeader
          user={user}
          config={config}
          moduleLabel={selectedModule.label}
          sidebarOpen={sidebarOpen}
          onToggleSidebar={() =>
            setSidebarOpen((current) => !current)
          }
          onOpenProfile={() => selectModule('profile')}
        />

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
            Research environment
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
          <section
            className="ag-board ag-glass"
            aria-label={selectedModule.label}
          >
            <div className="ag-board-banner">
  <span>  {selectedModule.id === 'overview'
             ? config.boardLabel
 : selectedModule.label}
 </span><span>Decision support</span>
</div>
<div className="ag-board-content">
  {selectedModule.id === 'overview' ? (
    children({ selectModule })
  ) : selectedModule.id === 'profile' ? (
    <ProfileOverview
      user={user}
      config={config}
    />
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
  ) : (
    <PendingModule
      module={selectedModule}
    />
  )}
</div>

          </section>

          <button
            type="button"
            className="ag-intelligence-rail"
            aria-label={
              intelligenceOpen
                ? 'Hide intelligence centre'
                : 'Show intelligence centre'
            }
            aria-expanded={intelligenceOpen}
            aria-controls="ag-intelligence"
            onClick={() =>
              setIntelligenceOpen(
                (current) => !current
              )
            }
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

            <span>Intelligence feed</span>
          </button>

          {intelligenceOpen && (
            <aside
              className="ag-intelligence-panel ag-glass"
              id="ag-intelligence"
              aria-label={config.intelligenceTitle}
            >
              <span className="ag-eyebrow">
                Context and insights
              </span>

              <h2>{config.intelligenceTitle}</h2>

              <p className="ag-intelligence-subtitle">
                {config.roleLabel} workspace
              </p>

              <div className="ag-intelligence-items">
                <article className="ag-insight">
                  <ShieldCheck
                    size={21}
                    aria-hidden="true"
                  />

                  <div>
                    <strong>Authenticated access</strong>
                    <p>{config.roleLabel}</p>
                  </div>
                </article>

                <article className="ag-insight">
                  <Database
                    size={21}
                    aria-hidden="true"
                  />

                  <div>
                    <strong>Data integration</strong>

<p>
  {config.modules.some(
    module => module.id === 'network'
  )
    ? 'GIS network service available'
    : 'Service modules pending'}
</p>
                  </div>
                </article>

                {intelligence}
              </div>

              <div className="ag-research-note">
                <Info size={20} aria-hidden="true" />

                <strong>Research environment</strong>

                <p>
                  This workspace does not control
                  physical water infrastructure.
                  Engineering decisions require
                  appropriate human review.
                </p>
              </div>
            </aside>
          )}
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
