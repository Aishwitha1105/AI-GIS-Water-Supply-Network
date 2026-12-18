
import { createRegionalApi } from '../api/regionalApi.js'
import { ApiError } from '../utils/apiError.js'
import { useRegionalRequest } from './useRegionalRequest.js'

function validateCoverage(catalogue, boundaries) {
  const mapped = new Map(
    boundaries.feature_collection.features.map(
      feature => [
        feature.properties.district_name,
        feature.id,
      ],
    ),
  )

  const missing = new Set(
    boundaries.missing_districts,
  )

  if (
    catalogue.boundary_count !== boundaries.count ||
    catalogue.missing_boundary_count !== missing.size
  ) {
    throw new ApiError(
      'Inconsistent regional boundary coverage.',
      {
        code: 'INVALID_API_RESPONSE',
      },
    )
  }

  for (const district of catalogue.districts) {
    const name = district.district_name

    if (district.has_boundary) {
      if (
        mapped.get(name) !== district.boundary_id ||
        missing.has(name)
      ) {
        throw new ApiError(
          'District boundary reference mismatch.',
          {
            code: 'INVALID_API_RESPONSE',
          },
        )
      }
    } else if (
      !missing.has(name) ||
      mapped.has(name)
    ) {
      throw new ApiError(
        'Missing district boundary mismatch.',
        {
          code: 'INVALID_API_RESPONSE',
        },
      )
    }
  }
}

async function loadRegionalData(
  request,
  selection,
  signal,
) {
  const api = createRegionalApi(request)

  const controller = new AbortController()

  const cancel = () => controller.abort()

  if (signal.aborted) {
    controller.abort()
  }

  signal.addEventListener('abort', cancel, {
    once: true,
  })

  try {
    const [
      catalogue,
      boundaries,
      stations,
    ] = await Promise.all([
      api.listDistricts({
        signal: controller.signal,
      }),
      api.getBoundaries({
        signal: controller.signal,
      }),
      api.getStations(null, {
        signal: controller.signal,
      }),
    ])

    validateCoverage(catalogue, boundaries)

    return {
      catalogue,
      boundaries,
      stations,
    }
  } catch (error) {
    controller.abort()
    throw error
  } finally {
    signal.removeEventListener('abort', cancel)
  }
}

export function useRegionalData() {
  return useRegionalRequest(loadRegionalData)
}
