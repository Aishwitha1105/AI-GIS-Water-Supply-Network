import { useState } from 'react'

import { createForecastingApi } from '../../api/forecastingApi.js'
import { useIntelligenceRequest } from '../../hooks/useIntelligenceRequest.js'
import { Metric, RequestState } from '../../components/intelligence/IntelligenceCommon.jsx'
import { formatNumber } from '../../features/intelligence/intelligenceFormatters.js'
import {
  ForecastChoice, ForecastSeries, ForecastEvaluation,
} from '../../components/forecasting/ForecastingCommon.jsx'

import '../../components/intelligence/Intelligence.css'

const loadCatalogue = (request, _selection, signal) =>
  createForecastingApi(request).listDemand({ signal })

const distinct = values => [...new Set(values)].sort()
const options = values => values.map(value => ({ value, label: value }))
const choose = (values, selected, preferred) =>
  values.includes(selected) ? selected : values.includes(preferred) ? preferred : values[0]

function DemandSelection({ data }) {
  const [selectedModel, setSelectedModel] = useState('')
  const [selectedNetwork, setSelectedNetwork] = useState('')
  const [selectedZone, setSelectedZone] = useState('')
  const [selectedSplit, setSelectedSplit] = useState('test')

  const periods = data.periods
  const modelIds = distinct(periods.map(row => row.model_id))
  const modelId = choose(modelIds, selectedModel)
  const modelPeriods = periods.filter(row => row.model_id === modelId)
  const networkIds = distinct(modelPeriods.map(row => row.network_id))
  const networkId = choose(networkIds, selectedNetwork)
  const networkPeriods = modelPeriods.filter(row => row.network_id === networkId)
  const zoneIds = distinct(networkPeriods.map(row => row.zone_id))
  const zoneId = choose(zoneIds, selectedZone)
  const zonePeriods = networkPeriods.filter(row => row.zone_id === zoneId)
  const splits = distinct(zonePeriods.map(row => row.split))
  const split = choose(splits, selectedSplit, 'test')
  const period = zonePeriods.find(row => row.split === split)
  const model = data.models.find(row => row.model_id === modelId)

  if (!period) return <p>No demand predictions are available for this selection.</p>

  const key = JSON.stringify([modelId, networkId, zoneId, split])

  return (
    <>
      <section className="wi-panel">
        <h3>Demand forecast evaluation</h3>
        <div className="wi-metrics">
          <Metric label="Stored predictions" value={formatNumber(networkPeriods.reduce((sum, row) => sum + row.record_count, 0), 0)} />
          <Metric label="Supply zones" value={formatNumber(zoneIds.length, 0)} />
          <Metric label="Forecast horizon" value="1 day" />
          <Metric label="Selected split" value={split} />
        </div>
        <div className="wi-controls">
          <ForecastChoice label="Selected model" value={modelId}
            options={modelIds.map(value => ({
              value,
              label: data.models.find(row => row.model_id === value)?.model_name ?? value,
            }))}
            onChange={setSelectedModel} />
          <ForecastChoice label="Model network" value={networkId}
            options={options(networkIds)} onChange={setSelectedNetwork} />
          <ForecastChoice label="Supply zone" value={zoneId}
            options={zoneIds.map(value => ({ value, label: 'Zone ' + value }))}
            onChange={setSelectedZone} />
          <ForecastChoice label="Evaluation split" value={split}
            options={options(splits)} onChange={setSelectedSplit} />
        </div>
        {model && <p>Model family: {model.model_family} · Version: {model.model_version}</p>}
      </section>

      <ForecastSeries key={key} kind="demand" period={period} />
      <ForecastEvaluation period={period} />
    </>
  )
}

export default function DemandWorkspace() {
  const state = useIntelligenceRequest(loadCatalogue)
  return (
    <div className="wi-workspace">
      <header className="wi-heading">
        <h2>Demand forecasting</h2>
        <p>See how much water each supply zone may need and compare model predictions with reference demand.</p>
      </header>
      <div className="wi-notice">
        <strong>Demand model results</strong>
        <p>Simulated demand · Historical one-day-ahead model evaluation.</p>
      </div>
      {state.status !== 'success' ? <RequestState state={state} /> : (
        <DemandSelection data={state.data} />
      )}
    </div>
  )
}