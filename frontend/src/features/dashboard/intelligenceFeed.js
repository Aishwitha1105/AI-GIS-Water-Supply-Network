// Derive decision-support cards only from the validated dashboard API response.
// The role and district are determined by the server; never infer a missing value as zero.
export function buildIntelligenceItems(data, modules) {
  const items = []
  const allowed = new Set(modules.map(module => module.id))
  const add = (id, title, value, description, moduleId) => {
    if (value === null || value === undefined) return
    items.push({
      id, title, value, description,
      moduleId: allowed.has(moduleId) ? moduleId : null,
    })
  }
  const { role_code: role, scope, complaints, work_orders: work, accounts,
    current_assignments: assignments, active_notices: notices,
    pipeline_assessments: assessments, staff_application_status: application } = data

  if (role === 'admin') {
    add('review', 'Complaints awaiting review', complaints.submitted,
      'Submitted project requests.', 'complaints')
    add('applications', 'Staff applications pending', accounts.pending_applications,
      'Awaiting administrator approval.', 'staff_admin')
    add('districts', 'Staff without a district', accounts.unassigned_staff,
      'Need a confirmed service district.', 'staff_admin')
    add('work', 'Open work orders', work.pending + work.assigned + work.in_progress,
      'Pending, assigned or in progress.', 'maintenance')
    add('notices', 'Active project announcements', notices,
      'Across all project districts.', 'alerts')
  } else if (role === 'municipality_officer') {
    if (!scope.district_name) {
      add('district', 'Service district', 'Not confirmed',
        'An administrator must confirm your district before district records are available.', 'staff_jurisdiction')
    } else {
      add('review', 'Complaints awaiting review', complaints.submitted,
        'Within your confirmed service district.', 'complaints')
      add('routed', 'Open complaints routed to you', data.my_routed_open,
        'Requests assigned to your account.', 'complaints')
      add('work', 'District open work orders', work.pending + work.assigned + work.in_progress,
        'Pending, assigned or in progress.', 'maintenance')
      add('notices', 'Active district announcements', notices,
        'Published project notices, not live outage reports.', 'alerts')
    }
  } else if (role === 'field_engineer') {
    add('assigned', 'Current work awaiting start', assignments.pending + assignments.assigned,
      'Your current pending and assigned work.', 'maintenance')
    add('progress', 'Current work in progress', assignments.in_progress,
      'Your current assignments only.', 'maintenance')
    add('inspections', 'Inspections recorded', assignments.inspections_recorded,
      'Your recorded inspection history.', 'maintenance')
  } else if (role === 'citizen') {
    add('open', 'Your open water requests', complaints.total - complaints.closed,
      'Your own non-closed project requests.', 'tracking')
    add('closed', 'Your closed water requests', complaints.closed,
      'See the outcome of your requests.', 'tracking')
    const status = { pending: 'Pending', approved: 'Approved', rejected: 'Rejected' }[application] || 'Not submitted'
    add('application', 'Staff application', status,
      'Your latest application status.', 'staff_application')
  }

  // These are dated model results, not live incidents or district measurements.
  if ((role === 'admin' || role === 'field_engineer') && Array.isArray(assessments)) {
    if (assessments.length === 0) {
      add('model-empty', 'Pipeline assessments', 'Not available',
        'No stored pipeline assessments were returned.', 'analytics')
    } else {
      const dates = [...new Set(assessments.map(row => row.assessment_date))].sort()
      const period = dates.length === 1 ? dates[0] : dates[0] + ' to ' + dates.at(-1)
      add('model-review', 'Model pipes needing engineering review',
        assessments.reduce((total, row) => total + row.engineering_review_required, 0),
        'Stored assessment: ' + period + '. Synthetic model, not a live fault report.', 'analytics')
      add('model-critical', 'Service-critical model pipes',
        assessments.reduce((total, row) => total + row.service_critical, 0),
        'Stored assessment: ' + period + '. Requires engineering interpretation.', 'analytics')
    }
  }
  return items
}