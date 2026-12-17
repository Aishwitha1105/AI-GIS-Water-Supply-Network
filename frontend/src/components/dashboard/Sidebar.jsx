
export default function Sidebar({
  config,
  activeModule,
  onSelectModule,
  onLogout,
}) {
  return (
    <aside
      className="ag-sidebar"
      id="aquagrid-navigation"
    >
      <div className="ag-brand">
        <div>
          <p className="ag-brand-name">
            Water Management
          </p>

          <p className="ag-brand-caption">
            GIS and Analytics
          </p>
        </div>
      </div>

      <div className="ag-sidebar-role">
        <span>Workspace</span>
        <strong>{config.roleLabel}</strong>
      </div>

      <nav
        className="ag-navigation"
        aria-label="Workspace navigation"
      >
        <p className="ag-nav-label">
          Navigation
        </p>

        {config.modules.map((module) => {
          const selected =
            activeModule === module.id

          return (
            <button
              key={module.id}
              type="button"
              className="ag-nav-item"
              aria-current={
                selected ? 'page' : undefined
              }
              onClick={() =>
                onSelectModule(module.id)
              }
            >
              <span className="ag-nav-text">
                <span className="ag-nav-title">
                  {module.label}
                </span>

                <span className="ag-nav-description">
                  {module.description}
                </span>
              </span>
            </button>
          )
        })}
      </nav>

      <div className="ag-sidebar-footer">
        <button
          type="button"
          className="ag-signout"
          onClick={onLogout}
        >
          Sign out
        </button>
      </div>
    </aside>
  )
}
