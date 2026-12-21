
import { ApiError } from '../utils/apiError.js'

import {
  validateMetadata,
  validateSelection,
  validateCollection,
  validatePage,
  validateMonitoringOverview,
  validateObservations,
} from '../features/intelligence/intelligenceValidation.js'

export function createMonitoringApi(request) {
  if (typeof request !== 'function') {
    throw new Error(
      'Authenticated request function required.',
    )
  }

  async function read(endpoint, query, signal) {
    const response = await request(
      `/monitoring/${endpoint}`,
      {
        method: 'GET',
        query,
        signal,
      },
    )

    if (signal?.aborted) {
      throw new ApiError('Request cancelled.', {
        code: 'REQUEST_CANCELLED',
      })
    }

    if (response?.status !== 200) {
      throw new ApiError(
        'Unexpected monitoring response.',
        { code: 'INVALID_API_RESPONSE' },
      )
    }

    return validateMetadata(
      response.data,
      'SYNTHETIC_HISTORICAL_REPLAY',
    )
  }

  return Object.freeze({
    async listRuns(query = {}, { signal } = {}) {
      return validateCollection(
        await read('runs', query, signal),
        'runs',
      )
    },

    async listScenarios(runId, { signal } = {}) {
      const data = await read(
        'scenarios',
        { run_id: runId },
        signal,
      )

      validateCollection(data, 'scenarios')

      validateSelection(data.run, {
        run_id: runId,
      })

      return data
    },

    async getOverview(
      runId,
      scenarioId,
      { signal } = {},
    ) {
      const data = validateMonitoringOverview(
        await read(
          'overview',
          {
            run_id: runId,
            scenario_id: scenarioId,
          },
          signal,
        ),
      )

      validateSelection(data.run, {
        run_id: runId,
      })

      validateSelection(data.scenario, {
        run_id: runId,
        scenario_id: scenarioId,
      })

      return data
    },

    async getSensors(query, { signal } = {}) {
      const data = validatePage(
        await read('sensors', query, signal),
      )

      return validateSelection(data, {
        run_id: query.run_id,
      })
    },

    async getObservations(query, { signal } = {}) {
      const data = validateObservations(
        await read('observations', query, signal),
      )

      validateSelection(data.sensor, {
        sensor_id: query.sensor_id,
        run_id: query.run_id,
      })

      return validateSelection(data, {
        run_id: query.run_id,
        scenario_id: query.scenario_id,
      })
    },

    async getZones(query, { signal } = {}) {
      const data = validatePage(
        await read('zones', query, signal),
      )

      return validateSelection(data, {
        run_id: query.run_id,
        scenario_id: query.scenario_id,
        zone_id: query.zone_id,
      })
    },

    async getIncidents(query, { signal } = {}) {
      const data = validatePage(
        await read('incidents', query, signal),
      )

      return validateSelection(data, {
        run_id: query.run_id,
        scenario_id: query.scenario_id,
      })
    },
  })
}
