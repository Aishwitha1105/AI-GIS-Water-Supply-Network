import { useState } from 'react'

import { createForecastingApi } from '../../api/forecastingApi.js'
import { useIntelligenceRequest } from '../../hooks/useIntelligenceRequest.js'
import { Metric, RequestState } from '../../components/intelligence/IntelligenceCommon.jsx'
import { formatNumber } from '../../features/intelligence/intelligenceFormatters.js'
import {
  ForecastChoice, ForecastSeries, ForecastEvaluation,
} from '../../components/forecasting/ForecastingCommon.jsx'

import '../../components/intelligence/Intelligence.css'

async function loadCatalogues(request, _selection, signal) {
  const api = createForecastingApi(request)
  const controller = new AbortController()
  const cancel = () => controller.abort()
  if (signal.aborted) controller.abort()
  signal.addEventListener('abort', cancel, { once: true })
  try {
    const [climate, groundwater] = await Promise.all([
      api.listClimate({ signal: controller.signal }),
      api.listGroundwater({ signal: controller.signal }),
    ])
    return { climate, groundwater }
  } catch (error) {
    controller.abort()
    throw error
  } finally {
    signal.removeEventListener('abort', cancel)
  }
}

const distinct = values => [...new Set(values)].sort()
const options = values => values.map(value => ({ value, label: value }))
const choose = (values, selected, preferred) =>
  values.includes(selected) ? selected : values.includes(preferred) ? preferred : values[0]

function ClimateObservations({ periods, district }) {
  const [selectedFrequency, setSelectedFrequency] = useState('monthly')
  const [selectedSource, setSelectedSource] = useState('')

  const frequencies = distinct(periods.map(row => row.frequency))
  const frequency = choose(frequencies, selectedFrequency, 'monthly')
  const available = periods.filter(row => row.frequency === frequency)
  const sources = distinct(available.map(row => row.source))
  const source = choose(sources, selectedSource)
  const period = available.find(row => row.source === source)

  if (!period) {
    return (
      <section className="wi-panel">
        <h3>Climate observations</h3>
        <p>No climate observation records are available for {district} in the current dataset.</p>
      </section>
    )
  }

  const key = JSON.stringify([district, frequency, source])
  return (
    <>
      <section className="wi-panel">
        <h3>Historical climate data</h3>
        <div className="wi-controls">
          <ForecastChoice label="Observation frequency" value={frequency}
            options={options(frequencies)} onChange={setSelectedFrequency} />
          <ForecastChoice label="Climate source" value={source}
            options={options(sources)} onChange={setSelectedSource} />
        </div>
        <p>Daily requests are limited to one year. Monthly requests cover up to approximately ten years at a time.</p>
      </section>
      <ForecastSeries key={key} kind={frequency} period={period} />
    </>
  )
}

function GroundwaterForecast({ periods, models, district }) {
  const [selectedModel, setSelectedModel] = useState('')
  const [selectedSplit, setSelectedSplit] = useState('test')

  const ids = distinct(periods.map(row => row.model_id))
  const modelId = choose(ids, selectedModel)
  const modelPeriods = periods.filter(row => row.model_id === modelId)
  const splits = distinct(modelPeriods.map(row => row.split))
  const split = choose(splits, selectedSplit, 'test')
  const period = modelPeriods.find(row => row.split === split)

  if (!period) {
    return (
      <section className="wi-panel">
        <h3>Groundwater forecast evaluation</h3>
        <p>No stored groundwater prediction records are available for {district}.</p>
      </section>
    )
  }

  const key = JSON.stringify([district, modelId, split])
  return (
    <>
      <section className="wi-panel">
        <h3>Groundwater forecast evaluation</h3>
        <p>Compare stored one-month-ahead predictions with historical groundwater readings.</p>
        <div className="wi-controls">
          <ForecastChoice label="Groundwater model" value={modelId}
            options={ids.map(value => ({
              value, label: models.find(row => row.model_id === value)?.model_name ?? value,
            }))} onChange={setSelectedModel} />
          <ForecastChoice label="Evaluation split" value={split}
            options={options(splits)} onChange={setSelectedSplit} />
        </div>
      </section>
      <ForecastSeries key={key} kind="groundwater" period={period} />
      <ForecastEvaluation period={period} />
    </>
  )
}

function HistoricalGroundwater({ periods, district }) {
  const [selectedSource, setSelectedSource] = useState('')
  const sources = distinct(periods.map(row => row.source))
  const source = choose(sources, selectedSource)
  const period = periods.find(row => row.source === source)
  return (
    <>
      <section className="wi-panel">
        <h3>Groundwater observation source</h3>
        {period ? (
          <div className="wi-controls">
            <ForecastChoice label="Groundwater source" value={source}
              options={options(sources)} onChange={setSelectedSource} />
          </div>
        ) : <p>No historical groundwater observations are available for {district}.</p>}
        <p>Groundwater depth is not a direct measurement of stored water volume or safe yield.</p>
      </section>
      {period && <ForecastSeries key={JSON.stringify([district, source])} kind="observations" period={period} />}
    </>
  )
}

function DistrictWorkspace({ data, district }) {
  return (
    <>
      <ClimateObservations district={district}
        periods={data.climate.periods.filter(row => row.district_name === district)} />
      <GroundwaterForecast district={district} models={data.groundwater.models}
        periods={data.groundwater.periods.filter(row => row.district_name === district)} />
      <HistoricalGroundwater district={district}
        periods={data.groundwater.observation_periods.filter(row => row.district_name === district)} />
    </>
  )
}

function ClimateSelection({ data }) {
  const [selectedDistrict, setSelectedDistrict] = useState('Hyderabad')
  const monthly = data.climate.periods.filter(row => row.frequency === 'monthly')
  const climateDistricts = distinct(monthly.map(row => row.district_name))
  const predictionDistricts = distinct(data.groundwater.periods.map(row => row.district_name))
  const districts = distinct([
    ...data.climate.periods,
    ...data.groundwater.periods,
    ...data.groundwater.observation_periods,
  ].map(row => row.district_name))
  const district = choose(districts, selectedDistrict, 'Hyderabad')

  if (!district) return <p>No district information is available.</p>

  return (
    <>
      <section className="wi-panel">
        <h3>District climate and groundwater coverage</h3>
        <div className="wi-metrics">
          <Metric label="Monthly climate districts" value={formatNumber(climateDistricts.length, 0)} />
          <Metric label="Monthly climate records" value={formatNumber(monthly.reduce((sum, row) => sum + row.record_count, 0), 0)} />
          <Metric label="Groundwater prediction districts" value={formatNumber(predictionDistricts.length, 0)} />
          <Metric label="Groundwater predictions" value={formatNumber(data.groundwater.periods.reduce((sum, row) => sum + row.record_count, 0), 0)} />
        </div>
        <div className="wi-controls">
          <ForecastChoice label="District" value={district} options={options(districts)}
            onChange={setSelectedDistrict} />
        </div>
      </section>
      <DistrictWorkspace key={district} data={data} district={district} />
    </>
  )
}

export default function ClimateWorkspace() {
  const state = useIntelligenceRequest(loadCatalogues)
  return (
    <div className="wi-workspace">
      <header className="wi-heading">
        <h2>Climate intelligence</h2>
        <p>Compare rainfall, temperature and groundwater trends across Telangana districts.</p>
      </header>
      <div className="wi-notice">
        <strong>Climate and groundwater data</strong>
        <p>Historical observations and evaluated groundwater predictions. Live forecasts and ENSO data are not included.</p>
      </div>
      {state.status !== 'success' ? <RequestState state={state} /> : (
        <ClimateSelection data={state.data} />
      )}
    </div>
  )
}