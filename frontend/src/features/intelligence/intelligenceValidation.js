
import { ApiError } from '../../utils/apiError.js'

export const STAFF_ROLES = Object.freeze([
  'admin',
  'municipality_officer',
  'field_engineer',
])

export const SENSOR_TYPES = Object.freeze({
  pressure: 'Pressure',
  pipe_flow: 'Pipe flow',
  tank_level: 'Tank level',
  pump_flow: 'Pump flow',
})

export const INCIDENT_STATES = Object.freeze({
  spike: 'Spike',
  drift: 'Drift',
  stuck: 'Stuck reading',
  unavailable: 'Unavailable',
})

export const MAINTENANCE_CATEGORIES = Object.freeze({
  ROUTINE_MONITORING: 'Routine monitoring',
  ENGINEERING_REVIEW_REQUIRED: 'Engineering review',
  STRUCTURAL_DEPENDENCY: 'Structural dependency',
  SERVICE_CRITICAL: 'Service critical',
})

export const CATEGORY_COLORS = Object.freeze({
  ROUTINE_MONITORING: '#26956b',
  ENGINEERING_REVIEW_REQUIRED: '#d4a72c',
  STRUCTURAL_DEPENDENCY: '#e48135',
  SERVICE_CRITICAL: '#d04444',
})

function invalid(message) {
  throw new ApiError(message, {
    code: 'INVALID_API_RESPONSE',
  })
}

export function isRecord(value) {
  return value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value)
}

export function isCount(value) {
  return Number.isSafeInteger(value) &&
    value >= 0
}

export function validateMetadata(data, mode) {
  if (!isRecord(data) || !isRecord(data.metadata)) {
    invalid('Missing intelligence metadata.')
  }

  const metadata = data.metadata

  if (
    metadata.data_mode !== mode ||
    metadata.is_synthetic !== true ||
    metadata.live_monitoring !== false ||
    metadata.real_world_validation !== false ||
    metadata.production_approved !== false ||
    metadata.physical_control_enabled !== false
  ) {
    invalid('Invalid research safety metadata.')
  }

  if (
    mode === 'EXPERIMENTAL_PIPELINE_ASSESSMENT' &&
    (
      metadata.human_approval_required !== true ||
      metadata.ai_scores_are_failure_probabilities !== false ||
      metadata.shortlist_is_work_order !== false
    )
  ) {
    invalid('Invalid pipeline assessment metadata.')
  }

  return data
}

export function validateSelection(data, selection) {
  for (const [key, value] of Object.entries(selection)) {
    if (value !== undefined && data[key] !== value) {
      invalid(`Response selection mismatch: ${key}`)
    }
  }

  return data
}

export function validateCollection(data, key) {
  if (
    !Array.isArray(data[key]) ||
    !isCount(data.count) ||
    data.count !== data[key].length ||
    !data[key].every(isRecord)
  ) {
    invalid(`Invalid ${key} collection.`)
  }

  return data
}

export function validatePage(data) {
  validateCollection(data, 'rows')

  if (
    !isCount(data.total) ||
    !isCount(data.limit) ||
    data.limit < 1 ||
    !isCount(data.offset) ||
    data.count > data.limit ||
    data.count > data.total ||
    data.has_more !==
      (data.offset + data.count < data.total)
  ) {
    invalid('Invalid pagination metadata.')
  }

  return data
}

export function validateMonitoringOverview(data) {
  if (
    !isRecord(data.run) ||
    !isRecord(data.scenario) ||
    !isRecord(data.summary) ||
    !isRecord(data.timeline) ||
    !isCount(data.sensor_count) ||
    !isCount(data.incident_count) ||
    !Array.isArray(data.sensor_types) ||
    !Array.isArray(data.incident_types) ||
    !Array.isArray(data.zones)
  ) {
    invalid('Invalid monitoring overview.')
  }

  const summary = data.summary

  const keys = [
    'observation_count',
    'sensor_alert_samples',
    'unavailable_samples',
    'observed_low_samples',
    'screened_low_samples',
    'uncertain_low_samples',
  ]

  if (!keys.every(key => isCount(summary[key]))) {
    invalid('Invalid monitoring summary counts.')
  }

  if (
    summary.observed_low_samples !==
      summary.screened_low_samples +
      summary.uncertain_low_samples
  ) {
    invalid('Inconsistent pressure assessment counts.')
  }

  return data
}

export function validateObservations(data) {
  validatePage(data)

  if (!isRecord(data.sensor)) {
    invalid('Missing sensor information.')
  }

  for (const row of data.rows) {
    if (
      typeof row.observed_at !== 'string' ||
      !Number.isFinite(Date.parse(row.observed_at)) ||
      (
        row.observed_value !== null &&
        (
          typeof row.observed_value !== 'number' ||
          !Number.isFinite(row.observed_value)
        )
      ) ||
      ![
        'none',
        ...Object.keys(INCIDENT_STATES),
      ].includes(row.predicted_state) ||
      typeof row.sensor_alert !== 'boolean' ||
      (row.observed_value === null) !==
        (row.predicted_state === 'unavailable')
    ) {
      invalid('Invalid sensor observation.')
    }
  }

  return data
}

export function validatePipelineOverview(data) {
  if (
    !isRecord(data.summary) ||
    !isCount(data.summary.assessed_pipes) ||
    !Array.isArray(data.categories) ||
    !Array.isArray(data.zones)
  ) {
    invalid('Invalid pipeline overview.')
  }

  const categories = data.categories

  if (
    categories.length !==
      Object.keys(MAINTENANCE_CATEGORIES).length ||
    new Set(
      categories.map(row => row.maintenance_category)
    ).size !== categories.length ||
    !categories.every(row =>
      Object.hasOwn(
        MAINTENANCE_CATEGORIES,
        row.maintenance_category,
      ) &&
      isCount(row.pipe_count) &&
      typeof row.percentage === 'number' &&
      Number.isFinite(row.percentage) &&
      row.percentage >= 0 &&
      row.percentage <= 100
    ) ||
    categories.reduce(
      (sum, row) => sum + row.pipe_count,
      0,
    ) !== data.summary.assessed_pipes
  ) {
    invalid('Inconsistent pipeline categories.')
  }

  return data
}

export function validatePipelineRows(rows) {
  for (const row of rows) {
    if (
      !isRecord(row) ||
      typeof row.pipe_id !== 'string' ||
      !Object.hasOwn(
        MAINTENANCE_CATEGORIES,
        row.maintenance_category,
      ) ||
      row.human_approval_required !== true ||
      row.physical_control_executed !== false
    ) {
      invalid('Invalid pipeline assessment record.')
    }
  }

  return rows
}
