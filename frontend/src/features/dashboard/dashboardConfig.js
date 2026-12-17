
import { USER_ROLES } from '../auth/sessionValidation.js'

const MODULES = Object.freeze({
  overview: {
    id: 'overview',
    label: 'Overview',
    description: 'Workspace intelligence',
    icon: 'overview',
  },
  network: {
    id: 'network',
    label: 'GIS Network',
    description: 'Infrastructure mapping',
    icon: 'network',
  },
  monitoring: {
    id: 'monitoring',
    label: 'Water Monitoring',
    description: 'Sensor observations',
    icon: 'monitoring',
  },
  analytics: {
    id: 'analytics',
    label: 'AI Intelligence',
    description: 'Anomalies and pipeline risk',
    icon: 'analytics',
  },
  demand: {
    id: 'demand',
    label: 'Demand Forecasting',
    description: 'Future water requirements',
    icon: 'demand',
  },
  climate: {
    id: 'climate',
    label: 'Climate Intelligence',
    description: 'Weather and ENSO analysis',
    icon: 'climate',
  },
  regional: {
    id: 'regional',
    label: 'Regional Water Stress',
    description: 'Telangana assessment',
    icon: 'regional',
  },
  allocation: {
    id: 'allocation',
    label: 'Water Allocation',
    description: 'Shortage and surplus planning',
    icon: 'allocation',
  },
  hydraulic: {
    id: 'hydraulic',
    label: 'Hydraulic Analysis',
    description: 'Transfer feasibility',
    icon: 'hydraulic',
  },
  complaints: {
    id: 'complaints',
    label: 'Complaints',
    description: 'Water service requests',
    icon: 'complaints',
  },
  maintenance: {
    id: 'maintenance',
    label: 'Maintenance',
    description: 'Infrastructure operations',
    icon: 'maintenance',
  },
  users: {
    id: 'users',
    label: 'User Management',
    description: 'Accounts and permissions',
    icon: 'users',
  },
  supply: {
    id: 'supply',
    label: 'Water Information',
    description: 'Water supply information',
    icon: 'monitoring',
  },
  tracking: {
    id: 'tracking',
    label: 'Track Requests',
    description: 'Complaint progress',
    icon: 'tracking',
  },
  alerts: {
    id: 'alerts',
    label: 'Water Alerts',
    description: 'Service announcements',
    icon: 'alerts',
  },
  profile: {
    id: 'profile',
    label: 'My Profile',
    description: 'Personal account',
    icon: 'profile',
  },
})

function createWorkspace(config) {
  return Object.freeze({
    ...config,
    modules: Object.freeze(
      config.modules.map((id) =>
        Object.freeze({ ...MODULES[id] })
      )
    ),
  })
}

export const DASHBOARD_CONFIG = Object.freeze({
  [USER_ROLES.ADMIN]: createWorkspace({
    roleLabel: 'Administrator',
    title: 'Water Intelligence Command Centre',
    subtitle:
      'Infrastructure oversight and intelligent water management',
    boardLabel: 'Network intelligence',
    intelligenceTitle: 'Intelligence centre',
    modules: [
      'overview',
      'network',
      'monitoring',
      'analytics',
      'demand',
      'climate',
      'regional',
      'allocation',
      'hydraulic',
      'complaints',
      'maintenance',
      'users',
      'profile',
    ],
  }),

  [USER_ROLES.MUNICIPALITY_OFFICER]: createWorkspace({
    roleLabel: 'Municipality Officer',
    title: 'Resource Planning Studio',
    subtitle:
      'Water availability, forecasting and resource allocation',
    boardLabel: 'Resource intelligence',
    intelligenceTitle: 'Planning intelligence',
    modules: [
      'overview',
      'network',
      'monitoring',
      'demand',
      'climate',
      'regional',
      'allocation',
      'hydraulic',
      'complaints',
      'profile',
    ],
  }),

  [USER_ROLES.FIELD_ENGINEER]: createWorkspace({
    roleLabel: 'Field Engineer',
    title: 'Infrastructure Operations Board',
    subtitle:
      'Network inspection, anomaly assessment and maintenance',
    boardLabel: 'Infrastructure intelligence',
    intelligenceTitle: 'Inspection intelligence',
    modules: [
      'overview',
      'network',
      'monitoring',
      'analytics',
      'maintenance',
      'complaints',
      'profile',
    ],
  }),

  [USER_ROLES.CITIZEN]: createWorkspace({
    roleLabel: 'Citizen',
    title: 'Water Service Hub',
    subtitle:
      'Access water information and manage service requests',
    boardLabel: 'Citizen water services',
    intelligenceTitle: 'Service information',
    modules: [
      'overview',
      'supply',
      'complaints',
      'tracking',
      'alerts',
      'profile',
    ],
  }),
})

export function getDashboardConfig(role) {
  if (
    typeof role !== 'string' ||
    !Object.hasOwn(DASHBOARD_CONFIG, role)
  ) {
    return null
  }

  return DASHBOARD_CONFIG[role]
}
