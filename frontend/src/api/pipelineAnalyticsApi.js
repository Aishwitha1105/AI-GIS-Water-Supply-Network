
import { ApiError } from '../utils/apiError.js'

import {
  validateMetadata,
  validateSelection,
  validateCollection,
  validatePage,
  validatePipelineOverview,
  validatePipelineRows,
} from '../features/intelligence/intelligenceValidation.js'

export function createPipelineAnalyticsApi(request) {
  if (typeof request !== 'function') {
    throw new Error(
      'Authenticated request function required.',
    )
  }

  async function read(endpoint, query, signal) {
    const response = await request(
      `/analytics/pipelines/${endpoint}`,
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
        'Unexpected pipeline analytics response.',
        { code: 'INVALID_API_RESPONSE' },
      )
    }

    const data = validateMetadata(
      response.data,
      'EXPERIMENTAL_PIPELINE_ASSESSMENT',
    )

    return validateSelection(data, {
      network_id: query.network_id,
      assessment_date: query.assessment_date,
    })
  }

  return Object.freeze({
    async listAssessments(query, { signal } = {}) {
      return validateCollection(
        await read('assessments', query, signal),
        'assessments',
      )
    },

    async getOverview(query, { signal } = {}) {
      return validatePipelineOverview(
        await read('overview', query, signal),
      )
    },

    async getRisks(query, { signal } = {}) {
      const data = validatePage(
        await read('risks', query, signal),
      )

      validatePipelineRows(data.rows)

      return data
    },

    async getDetails(query, { signal } = {}) {
      const data = await read(
        'details',
        query,
        signal,
      )

      validatePipelineRows([data.pipeline])

      validateSelection(data.pipeline, {
        pipe_id: query.pipe_id,
      })

      return data
    },

    async getShortlist(query, { signal } = {}) {
      const data = validateCollection(
        await read('shortlist', query, signal),
        'shortlist',
      )

      validatePipelineRows(data.shortlist)

      return data
    },
  })
}
