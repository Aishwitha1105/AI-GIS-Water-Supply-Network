import { useMemo, useState } from 'react'
import { createMonitoringApi } from '../../api/monitoringApi.js'
import { useIntelligenceRequest } from '../../hooks/useIntelligenceRequest.js'
import { formatNumber, formatTimestamp } from '../../features/intelligence/intelligenceFormatters.js'
import { Metric, RequestState, Pagination } from '../../components/intelligence/IntelligenceCommon.jsx'
import { SensorTimelineChart, ZoneTimelineChart } from '../../components/intelligence/IntelligenceCharts.jsx'
import '../../components/intelligence/Intelligence.css'

const TYPES = [
  ['pressure', 'Pressure'],
  ['pipe_flow', 'Pipe flow'],
  ['tank_level', 'Tank level'],
  ['pump_flow', 'Pump flow'],
]
const STATES = ['spike', 'drift', 'stuck', 'unavailable']

const loadRuns = (request, _, signal) =>
  createMonitoringApi(request).listRuns({}, { signal })
const loadScenarios = (request, runId, signal) =>
  createMonitoringApi(request).listScenarios(runId, { signal })
const loadOverview = (request, query, signal) =>
  createMonitoringApi(request).getOverview(query.run_id, query.scenario_id, { signal })
const loadSensors = (request, query, signal) =>
  createMonitoringApi(request).getSensors(query, { signal })
const loadObservations = (request, query, signal) =>
  createMonitoringApi(request).getObservations(query, { signal })
const loadZones = (request, query, signal) =>
  createMonitoringApi(request).getZones(query, { signal })
const loadIncidents = (request, query, signal) =>
  createMonitoringApi(request).getIncidents(query, { signal })

const readable = value => typeof value === 'string'
  ? value.replaceAll('_', ' ')
  : 'Unavailable'
const flag = value => value === true ? 'Yes' : value === false ? 'No' : 'Unavailable'
const unitValue = (value, unit) =>
  value == null ? 'Unavailable' : formatNumber(value) + ' ' + unit

function SensorSeries({ runId, scenarioId, sensorId }) {
  const [offset, setOffset] = useState(0)
  const query = useMemo(() => ({
    run_id: runId, scenario_id: scenarioId, sensor_id: sensorId,
    limit: 500, offset,
  }), [runId, scenarioId, sensorId, offset])
  const state = useIntelligenceRequest(loadObservations, query)
  if (state.status !== 'success') return <RequestState state={state} />

  const data = state.data
  return (
    <>
      <p>
        Sensor: <strong>{data.sensor.sensor_id}</strong>
        {' · '}{readable(data.sensor.sensor_type)}
        {' · '}Unit: {data.sensor.unit}
      </p>
      {data.pressure_threshold_m != null && (
        <p>Research pressure threshold: {formatNumber(data.pressure_threshold_m)} m</p>
      )}
      {data.rows.length === 0 ? <p>No observations available.</p> : (
        <>
          <p>Times are UTC. Missing observations remain unavailable, not zero.</p>
          <div className="wi-chart">
            <SensorTimelineChart data={data} />
          </div>
          <details>
            <summary>Inspect recorded observation samples</summary>
            <div className="wi-table-wrap">
              <table className="wi-table">
                <thead><tr>
                  <th>Time (UTC)</th><th>Measurement</th><th>Predicted state</th>
                  <th>Alert</th><th>Screened low</th><th>Uncertain low</th><th>Review</th>
                </tr></thead>
                <tbody>{data.rows.map(row => (
                  <tr key={row.observed_at}>
                    <td>{formatTimestamp(row.observed_at)}</td>
                    <td>{unitValue(row.observed_value, data.sensor.unit)}</td>
                    <td>{readable(row.predicted_state)}</td>
                    <td>{flag(row.sensor_alert)}</td>
                    <td>{flag(row.screened_low)}</td>
                    <td>{flag(row.uncertain_low)}</td>
                    <td>{flag(row.human_review_required)}</td>
                  </tr>
                ))}</tbody>
              </table>
            </div>
          </details>
        </>
      )}
      <Pagination page={data} onChange={setOffset} />
    </>
  )
}

function SensorExplorer({ runId, scenarioId, zones }) {
  const [type, setType] = useState('')
  const [zone, setZone] = useState('')
  const [offset, setOffset] = useState(0)
  const [selected, setSelected] = useState('')
  const query = useMemo(() => ({
    run_id: runId, limit: 100, offset,
    ...(type ? { sensor_type: type } : {}),
    ...(zone ? { zone_id: zone } : {}),
  }), [runId, type, zone, offset])
  const state = useIntelligenceRequest(loadSensors, query)
  const rows = state.data?.rows ?? []
  const sensorId = rows.find(row => row.sensor_id === selected)?.sensor_id
    ?? rows[0]?.sensor_id ?? ''

  function resetPage() {
    setOffset(0)
    setSelected('')
  }

  return (
    <section className="wi-panel">
      <h3>Sensor observations</h3>
      <div className="wi-controls">
        <label>Sensor type
          <select value={type} onChange={event => { setType(event.target.value); resetPage() }}>
            <option value="">All types</option>
            {TYPES.map(([value, name]) => <option key={value} value={value}>{name}</option>)}
          </select>
        </label>
        <label>Supply zone
          <select value={zone} onChange={event => { setZone(event.target.value); resetPage() }}>
            <option value="">All zones</option>
            {zones.map(id => <option key={id} value={id}>Zone {id}</option>)}
          </select>
        </label>
      </div>
      {state.status !== 'success' ? <RequestState state={state} /> : (
        <>
          {rows.length === 0 ? <p>No matching sensors.</p> : (
            <div className="wi-controls">
              <label>Choose sensor
                <select value={sensorId} onChange={event => setSelected(event.target.value)}>
                  {rows.map(row => (
                    <option key={row.sensor_id} value={row.sensor_id}>
                      {row.sensor_id} — {row.asset_id} — {readable(row.sensor_type)}
                    </option>
                  ))}
                </select>
              </label>
            </div>
          )}
          <Pagination page={state.data} onChange={value => { setOffset(value); setSelected('') }} />
          {sensorId && (
            <SensorSeries key={sensorId} runId={runId} scenarioId={scenarioId} sensorId={sensorId} />
          )}
        </>
      )}
    </section>
  )
}

function ZoneSeries({ runId, scenarioId, zoneId }) {
  const [offset, setOffset] = useState(0)
  const query = useMemo(() => ({
    run_id: runId, scenario_id: scenarioId, zone_id: zoneId, limit: 500, offset,
  }), [runId, scenarioId, zoneId, offset])
  const state = useIntelligenceRequest(loadZones, query)
  if (state.status !== 'success') return <RequestState state={state} />
  return (
    <>
      {state.data.rows.length ? (
        <div className="wi-chart"><ZoneTimelineChart data={state.data} /></div>
      ) : <p>No zone observations available.</p>}
      <Pagination page={state.data} onChange={setOffset} />
    </>
  )
}

function ZoneExplorer({ runId, scenarioId, zones }) {
  const [chosen, setChosen] = useState('')
  const zoneId = zones.includes(chosen) ? chosen : zones[0] ?? ''
  return (
    <section className="wi-panel">
      <h3>Zone monitoring timeline</h3>
      <p>Low-pressure indicators and missing sensor readings are shown separately.</p>
      {zoneId ? (
        <>
          <div className="wi-controls">
            <label>Monitoring zone
              <select value={zoneId} onChange={event => setChosen(event.target.value)}>
                {zones.map(id => <option key={id} value={id}>Zone {id}</option>)}
              </select>
            </label>
          </div>
          <ZoneSeries key={zoneId} runId={runId} scenarioId={scenarioId} zoneId={zoneId} />
        </>
      ) : <p>No zone records available.</p>}
    </section>
  )
}

function IncidentExplorer({ runId, scenarioId, zones }) {
  const [type, setType] = useState('')
  const [zone, setZone] = useState('')
  const [filter, setFilter] = useState('')
  const [offset, setOffset] = useState(0)
  const query = useMemo(() => ({
    run_id: runId, scenario_id: scenarioId, limit: 50, offset,
    ...(type ? { sensor_type: type } : {}),
    ...(zone ? { zone_id: zone } : {}),
    ...(filter ? { predicted_state: filter } : {}),
  }), [runId, scenarioId, offset, type, zone, filter])
  const state = useIntelligenceRequest(loadIncidents, query)
  return (
    <section className="wi-panel">
      <h3>Detected sensor incidents</h3>
      <p>Unusual sensor readings flagged for review.</p>
      <div className="wi-controls">
        <label>Predicted state
          <select value={filter} onChange={event => { setFilter(event.target.value); setOffset(0) }}>
            <option value="">All incident states</option>
            {STATES.map(value => <option key={value} value={value}>{readable(value)}</option>)}
          </select>
        </label>
        <label>Incident sensor type
          <select value={type} onChange={event => { setType(event.target.value); setOffset(0) }}>
            <option value="">All types</option>
            {TYPES.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </label>
        <label>Incident zone
          <select value={zone} onChange={event => { setZone(event.target.value); setOffset(0) }}>
            <option value="">All zones</option>
            {zones.map(id => <option key={id} value={id}>Zone {id}</option>)}
          </select>
        </label>
      </div>
      {state.status !== 'success' ? <RequestState state={state} /> : (
        <>
          {state.data.rows.length ? (
            <div className="wi-table-wrap">
              <table className="wi-table">
                <thead><tr>
                  <th>Sensor / asset</th><th>Zone</th><th>State</th>
                  <th>Start (UTC)</th><th>Last alert (UTC)</th><th>Samples</th><th>Human review</th>
                </tr></thead>
                <tbody>{state.data.rows.map(row => (
                  <tr key={row.incident_id}>
                    <td>{row.sensor_id}<br />{row.asset_id}</td>
                    <td>{row.zone_id ?? 'Unavailable'}</td>
                    <td>{readable(row.predicted_state)}</td>
                    <td>{formatTimestamp(row.started_at)}</td>
                    <td>{formatTimestamp(row.last_alert_at)}</td>
                    <td>{formatNumber(row.sample_count, 0)}</td>
                    <td>{flag(row.human_review_required)}</td>
                  </tr>
                ))}</tbody>
              </table>
            </div>
          ) : <p>No incidents match these filters.</p>}
          <Pagination page={state.data} onChange={setOffset} />
        </>
      )}
    </section>
  )
}

function ScenarioWorkspace({ runId, scenarioId }) {
  const query = useMemo(() => ({
    run_id: runId, scenario_id: scenarioId,
  }), [runId, scenarioId])
  const state = useIntelligenceRequest(loadOverview, query)
  if (state.status !== 'success') return <RequestState state={state} />
  const data = state.data
  const summary = data.summary
  const zones = data.zones.map(row => row.zone_id)

  return (
    <>
      <section className="wi-panel">
        <h3>Scenario overview</h3>
        <p>{data.scenario.scenario_date} · {readable(data.scenario.scenario_family)}</p>
        <p>{formatTimestamp(data.timeline.start_at)} to {formatTimestamp(data.timeline.end_at)} (UTC)</p>
        <div className="wi-metrics">
          <Metric label="Sensors in run" value={formatNumber(data.sensor_count, 0)} />
          <Metric label="Observation samples" value={formatNumber(summary?.observation_count, 0)} />
          <Metric label="Alert samples" value={formatNumber(summary?.sensor_alert_samples, 0)} />
          <Metric label="Detected incidents" value={formatNumber(data.incident_count, 0)} />
          <Metric label="Unavailable samples" value={formatNumber(summary?.unavailable_samples, 0)} />
          <Metric label="Observed low samples" value={formatNumber(summary?.observed_low_samples, 0)} />
          <Metric label="Screened low samples" value={formatNumber(summary?.screened_low_samples, 0)} />
          <Metric label="Uncertain low samples" value={formatNumber(summary?.uncertain_low_samples, 0)} />
        </div>
        <p>Sample counts are not counts of leaks or physical failures. Evidence categories may overlap.</p>
      </section>
      <SensorExplorer runId={runId} scenarioId={scenarioId} zones={zones} />
      <ZoneExplorer runId={runId} scenarioId={scenarioId} zones={zones} />
      <IncidentExplorer runId={runId} scenarioId={scenarioId} zones={zones} />
    </>
  )
}

function RunWorkspace({ run }) {
  const [selected, setSelected] = useState('')
  const state = useIntelligenceRequest(loadScenarios, run.run_id)
  if (state.status !== 'success') return <RequestState state={state} />
  const scenarios = state.data.scenarios
  const scenarioId = scenarios.find(row => row.scenario_id === selected)?.scenario_id
    ?? scenarios[0]?.scenario_id ?? ''
  return (
    <>
      <section className="wi-panel">
        <h3>Monitoring scenario</h3>
        <p>Network: {run.network_id} · Sampling interval: {formatNumber(run.sampling_interval_seconds, 0)} s</p>
        <p>{formatNumber(scenarios.length, 0)} scenarios in selected run</p>
        {scenarioId ? (
          <div className="wi-controls">
            <label>Choose scenario
              <select value={scenarioId} onChange={event => setSelected(event.target.value)}>
                {scenarios.map(row => (
                  <option key={row.scenario_id} value={row.scenario_id}>{row.scenario_id}</option>
                ))}
              </select>
            </label>
          </div>
        ) : <p>No monitoring scenarios available.</p>}
      </section>
      {scenarioId && <ScenarioWorkspace key={scenarioId} runId={run.run_id} scenarioId={scenarioId} />}
    </>
  )
}

export default function MonitoringWorkspace() {
  const [selected, setSelected] = useState('')
  const state = useIntelligenceRequest(loadRuns)
  const runs = state.data?.runs ?? []
  const run = runs.find(row => row.run_id === selected) ?? runs[0]
  return (
    <div className="wi-workspace">
      <header className="wi-heading">
        <h2>Water monitoring</h2>
        <p>Check pressure, flow and tank levels, and identify readings that may need investigation.</p>
      </header>
      <div className="wi-notice">
        <strong>Monitoring scenarios</strong>
        <p>Simulated sensor readings · Review alerts before taking action.</p>
      </div>
      {state.status !== 'success' ? <RequestState state={state} /> : run ? (
        <>
          <section className="wi-panel">
            <h3>Monitoring run</h3>
            <div className="wi-controls">
              <label>Choose run
                <select value={run.run_id} onChange={event => setSelected(event.target.value)}>
                  {runs.map(row => (
                    <option key={row.run_id} value={row.run_id}>{row.network_id} — {row.monitoring_version} — {row.run_id}</option>
                  ))}
                </select>
              </label>
            </div>
          </section>
          <RunWorkspace key={run.run_id} run={run} />
        </>
      ) : <p>No monitoring runs available.</p>}
    </div>
  )
}