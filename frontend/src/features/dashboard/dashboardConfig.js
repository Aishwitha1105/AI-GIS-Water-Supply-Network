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
    label: 'Water Network Map',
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
    label: 'Pipeline Risk & Inspection',
    description: 'Identify vulnerable pipes and inspection priorities',
    icon: 'analytics',
  },
  demand: {
    id: 'demand',
    label: 'Water Demand Forecasting',
    description: 'Compare required water and demand forecasts',
    icon: 'demand',
  },
  climate: {
    id: 'climate',
    label: 'Climate & Groundwater Data',
    description: 'Explore rainfall and groundwater trends',
    icon: 'climate',
  },
  climate_research: {
    id: 'climate_research',
    label: 'Groundwater & ENSO Analysis',
    description: 'Compare district groundwater and ENSO conditions',
    icon: 'climate',
  },
  regional: {
    id: 'regional',
    label: 'District Water Stress',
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
    label: 'Water Transfer & Hydraulics',
    description: 'Review transfer routes and hydraulic feasibility',
    icon: 'hydraulic',
  },
  complaints: {
    id: 'complaints',
    label: 'Water Complaints',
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
    label: 'Staff & District Assignments',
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
    title: 'Water Management',
    subtitle:
      'Track the water network, staff and service requests',
    boardLabel: 'Network intelligence',
    intelligenceTitle: 'Quick summary',
    modules: [
      'overview',
      'network',
      'monitoring',
      'analytics',
      'demand',
      'climate',
      'climate_research',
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
    title: 'Water Resource Planning',
    subtitle:
      'Review supply, plan resources and manage local water issues',
    boardLabel: 'Resource intelligence',
    intelligenceTitle: 'Quick summary',
    modules: [
      'overview',
      'network',
      'monitoring',
      'demand',
      'climate',
      'climate_research',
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
    title: 'Field Operations',
    subtitle:
      'Review network issues, inspect assets and complete assigned work',
    boardLabel: 'Infrastructure intelligence',
    intelligenceTitle: 'Quick summary',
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
    intelligenceTitle: 'Quick summary',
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