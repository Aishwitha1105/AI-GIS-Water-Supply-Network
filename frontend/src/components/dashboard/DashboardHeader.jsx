import {
  Menu,
  PanelLeftClose,
  UserRound,
} from 'lucide-react'

export default function DashboardHeader({
  user,
  config,
  moduleLabel,
  sidebarOpen,
  onToggleSidebar,
  navigationToggleRef,
  onOpenProfile,
}) {
  const name = [
    user.first_name,
    user.last_name,
  ].filter(Boolean).join(' ')

  const initials = [
    user.first_name,
    user.last_name,
  ]
    .filter(Boolean)
    .map((value) => Array.from(value)[0])
    .join('')
    .toUpperCase()

  return (
    <header className="ag-header ag-glass">
      <div className="ag-header-leading">
        <button
          type="button"
          className="ag-icon-button"
          ref={navigationToggleRef}
          aria-label={
            sidebarOpen
              ? 'Hide navigation'
              : 'Show navigation'
          }
          aria-expanded={sidebarOpen}
          aria-controls={sidebarOpen ? 'aquagrid-navigation' : undefined}
          onClick={onToggleSidebar}
        >
          {sidebarOpen ? (
            <PanelLeftClose
              size={21}
              aria-hidden="true"
            />
          ) : (
            <Menu size={21} aria-hidden="true" />
          )}
        </button>

        <div className="ag-header-identity">
          <p className="ag-header-title">
            AI-Enabled GIS for Water Supply
            Network Mapping and Monitoring
          </p>

          <p className="ag-header-subtitle">
            {config.roleLabel} / {moduleLabel}
          </p>
        </div>
      </div>

      <button
        type="button"
        className="ag-profile-button"
        onClick={onOpenProfile}
        aria-label="Open my profile"
      >
        <span className="ag-avatar">
          {initials || (
            <UserRound
              size={21}
              aria-hidden="true"
            />
          )}
        </span>

        <span className="ag-profile-text">
          <strong>{name || config.roleLabel}</strong>
          <small>{config.roleLabel}</small>
        </span>
      </button>
    </header>
  )
}