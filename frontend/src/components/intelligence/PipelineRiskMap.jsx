
import { useMemo, useState } from 'react'

import NetworkMap from '../network/NetworkMap.jsx'

import {
  createNetworkApi,
} from '../../api/networkApi.js'

import {
  createPipelineAnalyticsApi,
} from '../../api/pipelineAnalyticsApi.js'

import {
  useIntelligenceRequest,
} from '../../hooks/useIntelligenceRequest.js'

import {
  getAssetIdentifier,
} from '../../features/network/networkValidation.js'

import {
  CATEGORY_COLORS,
  MAINTENANCE_CATEGORIES,
} from '../../features/intelligence/intelligenceValidation.js'

import {
  RequestState,
} from './IntelligenceCommon.jsx'

import { ApiError } from '../../utils/apiError.js'

import '../network/Network.css'

const VISIBLE_LAYERS = Object.freeze({
  pipes: true,
  interzone_connections: false,
  nodes: false,
  pumps: false,
  tanks: false,
  sources: false,
})

const WIDTHS = Object.freeze({
  ROUTINE_MONITORING: 2,
  ENGINEERING_REVIEW_REQUIRED: 3,
  STRUCTURAL_DEPENDENCY: 3.5,
  SERVICE_CRITICAL: 4.5,
})

function invalidResponse() {
  return new ApiError(
    'Inconsistent pipeline assessment coverage.',
    {
      code: 'INVALID_API_RESPONSE',
    },
  )
}

async function loadRiskMap(
  request,
  selection,
  signal,
) {
  const networkApi = createNetworkApi(request)

  const analyticsApi =
    createPipelineAnalyticsApi(request)

  const map = await networkApi.getMap(
    selection.network_id,
    { signal },
  )

  const rows = []
  const identifiers = new Set()

  let offset = 0
  let expectedTotal = null

  do {
    const page = await analyticsApi.getRisks(
      {
        network_id: selection.network_id,
        assessment_date: selection.assessment_date,
        limit: 250,
        offset,
      },
      { signal },
    )

    if (expectedTotal === null) {
      expectedTotal = page.total
    }

    if (
      page.total !== expectedTotal ||
      page.offset !== offset ||
      expectedTotal > 10000 ||
      (
        page.rows.length === 0 &&
        offset < expectedTotal
      )
    ) {
      throw invalidResponse()
    }

    for (const row of page.rows) {
      if (
        identifiers.has(row.pipe_id) ||
        !Object.hasOwn(
          MAINTENANCE_CATEGORIES,
          row.maintenance_category,
        )
      ) {
        throw invalidResponse()
      }

      identifiers.add(row.pipe_id)
      rows.push(row)
    }

    offset += page.rows.length

    if (
      offset > expectedTotal ||
      page.has_more !== (offset < expectedTotal)
    ) {
      throw invalidResponse()
    }
  } while (offset < expectedTotal)

  return {
    map,
    rows,
  }
}

export default function PipelineRiskMap({
  networkId,
  date,
  pipeId,
  onSelect,
}) {
  const [search, setSearch] = useState('')
  const [unassessedId, setUnassessedId] =
    useState('')

  const selection = useMemo(
    () => ({
      network_id: networkId,
      assessment_date: date,
    }),
    [networkId, date],
  )

  const state = useIntelligenceRequest(
    loadRiskMap,
    selection,
  )

  if (state.status !== 'success') {
    return (
      <section className="wi-panel">
        <h3>Pipeline assessment map</h3>

        <RequestState state={state} />
      </section>
    )
  }

  const { map, rows } = state.data

  const pipes = map.layers.pipes.records

  const styles = new Map(
    rows.map(row => [
      row.pipe_id,
      {
        color:
          CATEGORY_COLORS[row.maintenance_category],

        label:
          MAINTENANCE_CATEGORIES[
            row.maintenance_category
          ],

        width:
          WIDTHS[row.maintenance_category],
      },
    ]),
  )

  const spatialIds = new Set(
    pipes.map(pipe =>
      getAssetIdentifier('pipes', pipe),
    ),
  )

  const mappedCount = pipes.filter(pipe =>
    styles.has(
      getAssetIdentifier('pipes', pipe),
    ),
  ).length

  const unmatchedCount = rows.filter(
    row => !spatialIds.has(row.pipe_id),
  ).length

  const selectedId = pipeId || unassessedId

  const selectedRecord = pipes.find(pipe =>
    getAssetIdentifier('pipes', pipe) ===
    selectedId,
  )

  const selectedAsset = selectedRecord
    ? {
        layer: 'pipes',
        id: selectedId,
        record: selectedRecord,
      }
    : null

  function selectAsset(asset) {
    if (asset.layer !== 'pipes') {
      return
    }

    if (styles.has(asset.id)) {
      setUnassessedId('')
      onSelect(asset.id)
    } else {
      onSelect('')
      setUnassessedId(asset.id)
    }
  }

  return (
    <section className="wi-panel">
      <h3>GIS pipeline intelligence</h3>

      <p>
        Historical assessment: {date}
      </p>

      <p role="status">
        {mappedCount} of {pipes.length} spatial
        pipelines have assessment records.
      </p>

      {unmatchedCount > 0 && (
        <p role="status">
          {unmatchedCount} assessment records
          have no matching spatial pipeline.
        </p>
      )}

      <div className="wi-controls">
        <label>
          Search pipeline
          <input
            type="search"
            value={search}
            onChange={event =>
              setSearch(event.target.value)
            }
            placeholder="Enter pipeline ID"
          />
        </label>
      </div>

      <div className="wi-controls">
        {Object.entries(
          MAINTENANCE_CATEGORIES,
        ).map(([category, label]) => (
          <span
            key={category}
            className="wi-category"
          >
            <span
              className="wi-category-dot"
              aria-hidden="true"
              style={{
                backgroundColor:
                  CATEGORY_COLORS[category],
              }}
            />
            {label}
          </span>
        ))}

        <span className="wi-category">
          <span
            className="wi-category-dot"
            aria-hidden="true"
            style={{
              backgroundColor: '#94a3b8',
            }}
          />
          No assessment record
        </span>
      </div>

      <NetworkMap
        map={map}
        visibleLayers={VISIBLE_LAYERS}
        selectedAsset={selectedAsset}
        onSelectAsset={selectAsset}
        search={search}
        pipeStyles={styles}
      />

      {!pipeId && unassessedId && (
        <div className="wi-notice">
          <p>
            No assessment record is available
            for {unassessedId} on {date}.
          </p>

          <button
            type="button"
            onClick={() => setUnassessedId('')}
          >
            Clear selection
          </button>
        </div>
      )}

      <p>
        Select a coloured pipeline to inspect
        its assessment evidence. Colours represent
        research maintenance review categories,
        not confirmed failures or calibrated
        failure probabilities.
      </p>
    </section>
  )
}
