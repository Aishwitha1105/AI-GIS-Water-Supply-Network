import { USER_ROLES } from '../auth/sessionValidation.js'

const MODULES = Object.freeze({
  overview: {
    id: 'overview',
    label: 'Overview',
    description: 'See your key tasks at a glance',
    icon: 'overview',
  },
  network: {
    id: 'network',
    label: 'GIS Network',
    description: 'Explore pipes, tanks and supply zones',
    icon: 'network',
  },
  monitoring: {
    id: 'monitoring',
    label: 'Water Monitoring',
    description: 'Check pressure, flow and tank levels',
    icon: 'monitoring',
  },
  analytics: {
    id: 'analytics',
    label: 'AI Intelligence',
    description: 'Find unusual readings and pipes needing review',
    icon: 'analytics',
  },
  demand: {
    id: 'demand',
    label: 'Demand Forecasting',
    description: 'Compare estimated and modelled water demand',
    icon: 'demand',
  },
  climate: {
    id: 'climate',
    label: 'Climate Intelligence',
    description: 'Explore rainfall and groundwater trends',
    icon: 'climate',
  },
  regional: {
    id: 'regional',
    label: 'Regional Water Stress',
    description: 'Compare water stress across districts',
    icon: 'regional',
  },
  allocation: {
    id: 'allocation',
    label: 'Water Allocation',
    description: 'Identify supply gaps and possible surplus',
    icon: 'allocation',
  },
  hydraulic: {
    id: 'hydraulic',
    label: 'Hydraulic Analysis',
    description: 'Assess water movement between zones',
    icon: 'hydraulic',
  },
  complaints: {
    id: 'complaints',
    label: 'Complaints',
    description: 'Report and manage water issues',
    icon: 'complaints',
  },
  maintenance: {
    id: 'maintenance',
    label: 'Maintenance',
    description: 'Track inspections and maintenance tasks',
    icon: 'maintenance',
  },
  users: {
    id: 'users',
    label: 'User Management',
    description: 'Manage user accounts and access',
    icon: 'users',
  },
  supply: {
    id: 'supply',
    label: 'Water Information',
    description: 'Explore historical district water information',
    icon: 'monitoring',
  },
  tracking: {
    id: 'tracking',
    label: 'Track Requests',
    description: 'Follow the progress of your requests',
    icon: 'tracking',
  },
  alerts: {
    id: 'alerts',
    label: 'Water Alerts',
    description: 'View district water announcements',
    icon: 'alerts',
  },
  staff_admin: {
    id: 'staff_admin',
    label: 'Staff Approvals',
    description: 'Approve staff and manage service districts',
    icon: 'users',
  },
  staff_application: {
    id: 'staff_application',
    label: 'Staff Application',
    description: 'Request access as an officer or engineer',
    icon: 'users',
  },
  staff_jurisdiction: {
    id: 'staff_jurisdiction',
    label: 'My Jurisdiction',
    description: 'View your assigned service district',
    icon: 'regional',
  },
  reports: {
    id: 'reports',
    label: 'Reports',
    description: 'Review service statistics and download summaries',
    icon: 'analytics',
  },
  profile: {
    id: 'profile',
    label: 'My Profile',
    description: 'View your account details',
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
      'Track the water network, staff and service requests',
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
      'alerts',
      'reports',
      'users',
      'staff_admin',
      'profile',
    ],
  }),

  [USER_ROLES.MUNICIPALITY_OFFICER]: createWorkspace({
    roleLabel: 'Municipality Officer',
    title: 'Resource Planning Studio',
    subtitle:
      'Review supply, plan resources and manage local water issues',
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
      'maintenance',
      'alerts',
      'reports',
      'staff_jurisdiction',
      'profile',
    ],
  }),

  [USER_ROLES.FIELD_ENGINEER]: createWorkspace({
    roleLabel: 'Field Engineer',
    title: 'Infrastructure Operations Board',
    subtitle:
      'Review network issues, inspect assets and complete assigned work',
    boardLabel: 'Infrastructure intelligence',
    intelligenceTitle: 'Inspection intelligence',
    modules: [
      'overview',
      'network',
      'monitoring',
      'analytics',
      'maintenance',
      'complaints',
      'staff_jurisdiction',
      'profile',
    ],
  }),

  [USER_ROLES.CITIZEN]: createWorkspace({
    roleLabel: 'Citizen',
    title: 'Water Service Hub',
    subtitle:
      'Find water information, report issues and track their progress',
    boardLabel: 'Citizen water services',
    intelligenceTitle: 'Service information',
    modules: [
      'overview',
      'supply',
      'complaints',
      'tracking',
      'alerts',
      'staff_application',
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