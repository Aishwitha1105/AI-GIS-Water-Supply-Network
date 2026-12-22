import { useMemo, useState } from 'react'

import {
  Chart as ChartJS, CategoryScale, LinearScale, PointElement,
  LineElement, BarElement, Tooltip, Legend,
} from 'chart.js'
import { Line, Bar } from 'react-chartjs-2'
import { createForecastingApi } from '../../api/forecastingApi.js'
import { useIntelligenceRequest } from '../../hooks/useIntelligenceRequest.js'
import { Metric, RequestState } from '../intelligence/IntelligenceCommon.jsx'
import { formatNumber } from '../../features/intelligence/intelligenceFormatters.js'

ChartJS.register(CategoryScale, LinearScale, PointElement, LineElement, BarElement, Tooltip, Legend)

const teal = '#147d85'
const purple = '#7868c6'
const orange = '#d4a72c'
const red = '#d04444'
const blue = '#4285c4'
const field = (key, label, color) => ({ key, label, color })

const CONFIG = {
  demand: {
    heading: 'Required versus predicted water demand',
    fields: ['model_id', 'network_id', 'zone_id', 'split'],
    time: 'date', maximumDays: 1096,
    charts: [{ unit: 'm³/day', fields: [
      field('required_volume_m3', 'Reference required demand', teal),
      field('prediction_m3', 'One-day-ahead prediction', purple),
    ] }],
  },
  groundwater: {
    heading: 'Observed versus predicted groundwater depth',
    fields: ['model_id', 'district_name', 'split'],
    time: 'month', maximumDays: 3660,
    charts: [{ unit: 'm below ground level', fields: [
      field('actual_depth_m', 'Observed groundwater depth', teal),
      field('predicted_depth_m', 'One-month-ahead prediction', purple),
    ] }],
  },
  observations: {
    heading: 'Historical groundwater depth',
    fields: ['district_name', 'source'],
    time: 'month', maximumDays: 3660,
    charts: [{ unit: 'm below ground level', fields: [
      field('mean_groundwater_depth_m', 'Mean observed depth', teal),
      field('median_groundwater_depth_m', 'Median observed depth', purple),
    ] }],
    extraFields: [
      field('well_count', 'Observation wells', blue),
      field('observation_count', 'Observation count', blue),
    ],
  },
  monthly: {
    heading: 'Monthly climate observations',
    fields: ['district_name', 'source'],
    time: 'month', maximumDays: 3660,
    charts: [
      { unit: '°C', fields: [
        field('temperature_mean_c', 'Mean temperature', teal),
        field('temperature_max_c', 'Maximum temperature', red),
        field('temperature_min_c', 'Minimum temperature', blue),
      ] },
      { unit: 'mm/month', bar: true, fields: [
        field('precipitation_total_mm', 'Total precipitation', blue),
      ] },
      { unit: '%', fields: [
        field('relative_humidity_pct', 'Relative humidity', purple),
        field('coverage_pct', 'Observation coverage', orange),
      ] },
    ],
    extraFields: [
      field('rainy_days', 'Rainy days', blue),
      field('observed_days', 'Observed days', blue),
      field('expected_days', 'Expected days', blue),
    ],
  },
  daily: {
    heading: 'Daily climate observations',
    fields: ['district_name', 'source'],
    time: 'date', maximumDays: 366,
    charts: [
      { unit: '°C', fields: [
        field('temperature_mean_c', 'Mean temperature', teal),
        field('temperature_max_c', 'Maximum temperature', red),
        field('temperature_min_c', 'Minimum temperature', blue),
      ] },
      { unit: 'mm/day', bar: true, fields: [
        field('precipitation_mm', 'Daily precipitation', blue),
      ] },
      { unit: '%', fields: [
        field('relative_humidity_pct', 'Relative humidity', purple),
      ] },
    ],
  },
}

const loaders = Object.fromEntries(Object.keys(CONFIG).map(kind => [
  kind,
  (request, selection, signal) =>
    createForecastingApi(request).getSeries(kind, selection, { signal }),
]))

const loadEvaluations = (request, selection, signal) =>
  createForecastingApi(request).getEvaluations(selection, { signal })

export function ForecastChoice({ label, value, options, onChange }) {
  return (
    <label>
      {label}
      <select value={value} onChange={event => onChange(event.target.value)}>
        {options.map(item => (
          <option key={item.value} value={item.value}>{item.label}</option>
        ))}
      </select>
    </label>
  )
}

function defaultRange(period, config) {
  const start = new Date(period.end_date + 'T00:00:00Z')
  if (config.time === 'month') {
    start.setUTCMonth(start.getUTCMonth() - 119)
  } else {
    start.setUTCDate(start.getUTCDate() - config.maximumDays + 1)
  }
  const earliest = start.toISOString().slice(0, 10)
  return {
    start_date: period.start_date > earliest ? period.start_date : earliest,
    end_date: period.end_date,
  }
}

function dateRangeValid(range, period, config) {
  const { start_date, end_date } = range
  const pattern = /^\d{4}-\d{2}-\d{2}$/
  if (!pattern.test(start_date) || !pattern.test(end_date)) return false
  const first = new Date(start_date + 'T00:00:00Z')
  const last = new Date(end_date + 'T00:00:00Z')
  if (!Number.isFinite(first.getTime()) || !Number.isFinite(last.getTime()) ||
      first.toISOString().slice(0, 10) !== start_date ||
      last.toISOString().slice(0, 10) !== end_date) return false
  const days = (last.getTime() - first.getTime()) / 86400000 + 1
  return start_date >= period.start_date && end_date <= period.end_date &&
    days >= 1 && days <= config.maximumDays &&
    (config.time !== 'month' || (start_date.endsWith('-01') && end_date.endsWith('-01')))
}

function RangeControls({ period, config, draft, setDraft, onApply }) {
  const monthly = config.time === 'month'
  const type = monthly ? 'month' : 'date'
  const inputValue = value => monthly ? value.slice(0, 7) : value
  const canonical = value => value && monthly ? value + '-01' : value
  const valid = dateRangeValid(draft, period, config)

  return (
    <form onSubmit={event => {
      event.preventDefault()
      if (valid) onApply(draft)
    }}>
      <div className="wi-controls">
        <label>
          Start {monthly ? 'month' : 'date'}
          <input type={type} required value={inputValue(draft.start_date)}
            min={inputValue(period.start_date)} max={inputValue(period.end_date)}
            onChange={event => setDraft(current => ({
              ...current, start_date: canonical(event.target.value),
            }))} />
        </label>
        <label>
          End {monthly ? 'month' : 'date'}
          <input type={type} required value={inputValue(draft.end_date)}
            min={inputValue(period.start_date)} max={inputValue(period.end_date)}
            onChange={event => setDraft(current => ({
              ...current, end_date: canonical(event.target.value),
            }))} />
        </label>
        <button type="submit" disabled={!valid}>Apply date range</button>
      </div>
      {!valid && <p role="status">Choose a valid range within the available dates (at most {config.maximumDays} days).</p>}
    </form>
  )
}

// Expand dates so absent records appear as gaps rather than being interpolated.
function buildTimeline(range, monthly) {
  const labels = []
  const cursor = new Date(range.start_date + 'T00:00:00Z')
  const end = new Date(range.end_date + 'T00:00:00Z')
  while (cursor <= end) {
    labels.push(cursor.toISOString().slice(0, 10))
    if (monthly) cursor.setUTCMonth(cursor.getUTCMonth() + 1)
    else cursor.setUTCDate(cursor.getUTCDate() + 1)
  }
  return labels
}

function SeriesChart({ chart, rows, labels, config }) {
  const byDate = new Map(rows.map(row => [row[config.time], row]))
  const Component = chart.bar ? Bar : Line
  const data = {
    labels: config.time === 'month' ? labels.map(label => label.slice(0, 7)) : labels,
    datasets: chart.fields.map(item => ({
      label: item.label,
      data: labels.map(label => byDate.get(label)?.[item.key] ?? null),
      borderColor: item.color,
      backgroundColor: item.color,
      borderWidth: 2,
      pointRadius: labels.length <= 2 ? 4 : 0,
      spanGaps: false,
      tension: 0,
    })),
  }
  return (
    <div className="wi-chart">
      <Component
        role="img"
        aria-label={chart.fields.map(item => item.label).join(' and ')}
        data={data}
        options={{
          responsive: true,
          maintainAspectRatio: false,
          animation: false,
          interaction: { mode: 'index', intersect: false },
          plugins: { legend: { position: 'bottom' } },
          scales: {
            x: { ticks: { maxTicksLimit: 12 } },
            y: { title: { display: true, text: chart.unit }, beginAtZero: Boolean(chart.bar) },
          },
        }}
      />
    </div>
  )
}

export function ForecastSeries({ kind, period }) {
  const config = CONFIG[kind]
  const [draft, setDraft] = useState(() => defaultRange(period, config))
  const [applied, setApplied] = useState(() => defaultRange(period, config))
  const query = useMemo(() => ({
    ...Object.fromEntries(config.fields.map(name => [name, period[name]])),
    ...applied,
  }), [config, period, applied])
  const state = useIntelligenceRequest(loaders[kind], query)
  const labels = buildTimeline(applied, config.time === 'month')
  const columns = [
    ...config.charts.flatMap(chart => chart.fields.map(item => ({ ...item, unit: chart.unit }))),
    ...(config.extraFields ?? []),
  ]

  return (
    <section className="wi-panel">
      <h3>{config.heading}</h3>
      <p>Available period: {period.start_date} to {period.end_date} · {formatNumber(period.record_count, 0)} stored records</p>
      {period.source && <p>Source: {period.source}</p>}
      <RangeControls period={period} config={config} draft={draft}
        setDraft={setDraft} onApply={setApplied} />
      {state.status !== 'success' ? <RequestState state={state} /> : (
        <>
          <p>Displayed period: {applied.start_date} to {applied.end_date}</p>
          <div className="wi-metrics">
            <Metric label="Records in date range" value={formatNumber(state.data.count, 0)} />
            <Metric label="Periods without records" value={formatNumber(labels.length - state.data.count, 0)} />
          </div>
          {state.data.rows.length ? (
            <>
              {config.charts.map(chart => (
                <SeriesChart key={chart.fields[0].key} chart={chart}
                  rows={state.data.rows} labels={labels} config={config} />
              ))}
              <p>Unavailable values and absent records remain gaps, not zero measurements.</p>
              {state.data.model && (
                <p>Model: {state.data.model.model_name} · {state.data.model.evaluation_mode.replaceAll('_', ' ')}</p>
              )}
              <details>
                <summary>Inspect stored data records</summary>
                <div className="wi-table-wrap">
                  <table className="wi-table">
                    <thead><tr>
                      <th>{config.time === 'month' ? 'Month' : 'Date'}</th>
                      {columns.map(column => <th key={column.key}>{column.label}{column.unit ? ' (' + column.unit + ')' : ''}</th>)}
                    </tr></thead>
                    <tbody>{state.data.rows.map(row => (
                      <tr key={row[config.time]}>
                        <td>{row[config.time]}</td>
                        {columns.map(column => (
                          <td key={column.key}>{formatNumber(row[column.key])}</td>
                        ))}
                      </tr>
                    ))}</tbody>
                  </table>
                </div>
              </details>
            </>
          ) : <p>No stored records are available in the selected period.</p>}
        </>
      )}
    </section>
  )
}

export function ForecastEvaluation({ period }) {
  const query = useMemo(() => ({
    model_id: period.model_id, split: period.split,
  }), [period.model_id, period.split])
  const state = useIntelligenceRequest(loadEvaluations, query)

  const rows = state.data?.rows.filter(row => {
    if (period.network_id && row.network_id && row.network_id !== period.network_id) return false
    if (row.evaluation_scope === 'zone') return Boolean(period.zone_id) && row.zone_id === period.zone_id
    if (row.evaluation_scope === 'district') return Boolean(period.district_name) && row.district_name === period.district_name
    return row.evaluation_scope === 'pooled' || row.evaluation_scope === 'system'
  }) ?? []

  return (
    <section className="wi-panel">
      <h3>Model performance</h3>
      <p>Evaluation split: {period.split}. Results refer to the stored evaluation run, not the chart's selected date range.</p>
      {state.status !== 'success' ? <RequestState state={state} /> : (
        <>
          {state.data.model.limitations && <details><summary>Model information</summary><p>{state.data.model.limitations}</p></details>}
          {rows.length ? (
            <div className="wi-table-wrap">
              <table className="wi-table">
                <thead><tr>
                  <th>Scope</th><th>Metric</th><th>Value</th>
                  <th>Unit</th><th>Samples</th><th>Evaluation run</th>
                </tr></thead>
                <tbody>{rows.map(row => (
                  <tr key={row.evaluation_id}>
                    <td>{row.evaluation_scope}{row.zone_id ? ' — ' + row.zone_id : ''}{row.district_name ? ' — ' + row.district_name : ''}{row.network_id ? ' — ' + row.network_id : ''}</td>
                    <td>{row.metric_name.toUpperCase()}</td>
                    <td>{formatNumber(row.metric_value, 4)}</td>
                    <td>{row.metric_unit}</td>
                    <td>{row.sample_count ?? 'Unavailable'}</td>
                    <td>{row.evaluation_run}</td>
                  </tr>
                ))}</tbody>
              </table>
            </div>
          ) : <p>No stored metrics match this selection.</p>}
          <p>MAE and RMSE measure prediction error. R² is dimensionless; higher R² alone does not establish operational reliability.</p>
        </>
      )}
    </section>
  )
}