import {
  Activity, ArrowLeftRight, Bell, ClipboardList, Droplets, FileText,
  LayoutDashboard, LogOut, MapPin, Network, TrendingUp, UserRound, Users, Wrench, X,
} from 'lucide-react'

const GROUPS = [
  { label: null, ids: ['overview'] },
  { label: 'Network & monitoring', ids: ['network', 'monitoring', 'analytics'] },
  { label: 'Water resource planning', ids: ['regional', 'climate', 'climate_research', 'demand', 'allocation', 'hydraulic'] },
  { label: 'Water services', ids: ['supply', 'complaints', 'tracking', 'maintenance', 'alerts'] },
  { label: 'Administration', ids: ['reports', 'users', 'staff_admin', 'staff_jurisdiction', 'staff_application'] },
  { label: 'Account', ids: ['profile'] },
]
const ICONS = {
  overview: LayoutDashboard, network: Network, monitoring: Activity, analytics: Wrench,
  regional: MapPin, climate: Droplets, climate_research: TrendingUp, demand: TrendingUp,
  allocation: Droplets, hydraulic: ArrowLeftRight, supply: Droplets, complaints: ClipboardList,
  tracking: ClipboardList, maintenance: Wrench, alerts: Bell, reports: FileText,
  users: Users, staff_admin: Users, staff_jurisdiction: MapPin, staff_application: Users, profile: UserRound,
}

export default function Sidebar({
  config, activeModule, onSelectModule, onLogout, compact = false, onClose,
}) {
  const groups = GROUPS.map(({ label, ids }) => ({
    label, modules: ids.map(id => config.modules.find(module => module.id === id)).filter(Boolean),
  }))
  const other = config.modules.filter(module => !GROUPS.some(group => group.ids.includes(module.id)))
  if (other.length) groups.push({ label: 'Other modules', modules: other })

  return (
    <aside
      className={compact ? 'ag-sidebar ag-sidebar-compact' : 'ag-sidebar'}
      id="aquagrid-navigation"
      aria-label="Workspace menu"
      onKeyDown={compact ? event => {
        if (event.key === 'Escape') {
          event.preventDefault()
          event.stopPropagation()
          onClose?.()
        }
      } : undefined}
    >
      <div className="ag-brand">
        <span className="ag-brand-icon"><Droplets size={24} aria-hidden="true" /></span>
        <div className="ag-brand-copy">
          <p className="ag-brand-name">AI-Enabled GIS</p>
          <p className="ag-brand-caption">Water Supply Network Mapping and Monitoring</p>
        </div>
        {compact && <button type="button" className="ag-nav-close" aria-label="Close menu" onClick={onClose}><X size={19} aria-hidden="true" /></button>}
      </div>

      <nav className="ag-navigation" aria-label="Workspace navigation">
        {groups.filter(group => group.modules.length).map(group => (
          <div className="ag-nav-group" key={group.label || 'overview'}>
            {group.label && <p className="ag-nav-label">{group.label}</p>}
            {group.modules.map(module => {
              const Icon = ICONS[module.id] || LayoutDashboard
              return <button key={module.id} type="button" className="ag-nav-item"
                aria-current={activeModule === module.id ? 'page' : undefined}
                title={module.description}
                onClick={() => onSelectModule(module.id)}>
                <Icon size={18} aria-hidden="true" />
                <span className="ag-nav-title">{module.label}</span>
              </button>
            })}
          </div>
        ))}
      </nav>

      <div className="ag-sidebar-footer">
        <button type="button" className="ag-signout" onClick={onLogout}><LogOut size={18} aria-hidden="true" /> Sign out</button>
      </div>
    </aside>
  )
}
