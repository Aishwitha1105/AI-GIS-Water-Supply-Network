
export const REGIONAL_ROLES = Object.freeze([
  'admin',
  'municipality_officer',
  'field_engineer',
])

export const REGIONAL_MAP_CONFIG = Object.freeze({
  center: Object.freeze([79.0193, 18.1124]),
  zoom: 6.5,
  minZoom: 4,
  maxZoom: 18,
})

export const DATASET_LABELS = Object.freeze({
  groundwater_monthly: 'Monthly groundwater observations',
  groundwater_well_monthly: 'Well-level groundwater observations',
  groundwater_model_monthly: 'Prepared groundwater model data',
  climate_daily: 'Daily climate observations',
  climate_monthly: 'Monthly climate observations',
  groundwater_predictions: 'Groundwater forecast evaluation',
  surface_water_daily: 'Daily surface water observations',
  surface_water_hourly: 'Hourly surface water observations',
})

export function getRegionalErrorMessage(error) {
  if (error?.status === 403) {
    return 'You do not have permission to access regional data.'
  }

  if (error?.status === 404) {
    return 'The selected district is unavailable.'
  }

  if (error?.status === 429) {
    return 'Too many requests. Please wait before retrying.'
  }

  switch (error?.code) {
    case 'NETWORK_ERROR':
      return 'Unable to connect to the regional data service.'

    case 'REQUEST_TIMEOUT':
      return 'The regional data request timed out.'

    case 'REQUEST_CANCELLED':
      return 'The regional data request was cancelled.'

    case 'INVALID_API_RESPONSE':
      return 'The regional service returned unexpected data.'

    case 'INVALID_DISTRICT_NAME':
      return 'The selected district name is invalid.'

    default:
      return 'Unable to retrieve regional information.'
  }
}
