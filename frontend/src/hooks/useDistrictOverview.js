
import { createRegionalApi } from '../api/regionalApi.js'
import { useRegionalRequest } from './useRegionalRequest.js'

async function loadDistrictOverview(
  request,
  districtName,
  signal,
) {
  const api = createRegionalApi(request)

  return api.getOverview(
    districtName,
    { signal },
  )
}

export function useDistrictOverview(
  districtName = null,
) {
  const enabled =
    typeof districtName === 'string' &&
    districtName.length > 0

  return useRegionalRequest(
    loadDistrictOverview,
    districtName,
    enabled,
  )
}
