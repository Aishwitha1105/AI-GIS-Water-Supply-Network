import { useState } from 'react'
import {
  Chart as ChartJS, CategoryScale, LinearScale, PointElement,
  LineElement, BarElement, Tooltip, Legend,
} from 'chart.js'
import { Line, Bar } from 'react-chartjs-2'
import { createPlanningApi } from '../../api/planningApi.js'
import { useIntelligenceRequest } from '../../hooks/useIntelligenceRequest.js'
import { Metric, RequestState } from '../../components/intelligence/IntelligenceCommon.jsx'
import { ForecastChoice } from '../../components/forecasting/ForecastingCommon.jsx'
import { formatNumber } from '../../features/intelligence/intelligenceFormatters.js'
import '../../components/intelligence/Intelligence.css'

ChartJS.register(CategoryScale, LinearScale, PointElement, LineElement, BarElement, Tooltip, Legend)

const distinct = values => [...new Set(values)].sort()
const baseOptions = {
  responsive: true, maintainAspectRatio: false, animation: false,
  plugins: { legend: { position: 'bottom' } },
}
const colors = ['#147d85', '#7868c6', '#d04444', '#d4a72c']
const options = values => values.map(value => ({ value, label: value }))
const choose = (values, selected, fallback = values[0]) => values.includes(selected) ? selected : fallback
const fmt = value => value == null ? 'Unavailable' : formatNumber(value)
const num = value => value == null ? 'Unavailable' : formatNumber(value, 0)
const label = value => typeof value === 'string' ? value.replaceAll('_', ' ') : 'Unavailable'
const flag = value => value === true ? 'Yes' : value === false ? 'No' : 'Unavailable'

const loadCatalogue = (request, _, signal) => createPlanningApi(request).listNetworks({ signal })
const loadAllocation = (request, networkId, signal) => createPlanningApi(request).getAllocation(networkId, { signal })
const loadHydraulic = (request, networkId, signal) => createPlanningApi(request).getHydraulic(networkId, { signal })

function Table({ columns, rows, rowKey }) {
  if (!rows.length) return <p>No records available.</p>
  return (
    <div className="wi-table-wrap">
      <table className="wi-table">
        <thead><tr>{columns.map(([title]) => <th scope="col" key={title}>{title}</th>)}</tr></thead>
        <tbody>{rows.map(row => (
          <tr key={rowKey(row)}>{columns.map(([title, render]) => <td key={title}>{render(row)}</td>)}</tr>
        ))}</tbody>
      </table>
    </div>
  )
}

// Fill each missing calendar day with null, never zero.
function calendarRows(rows) {
  if (!rows.length) return []
  const byDate = new Map(rows.map(row => [row.date, row]))
  const start = Date.parse(rows[0].date)
  const end = Date.parse(rows.at(-1).date)
  if ((end - start) / 86400000 > 366) return rows
  const result = []
  for (let t = start; t <= end; t += 86400000) {
    const date = new Date(t).toISOString().slice(0, 10)
    result.push(byDate.get(date) ?? { date })
  }
  return result
}

function DataChart({ rows, x, fields, unit, title, bar = false }) {
  if (!rows.length) return <p>No chart data available.</p>
  const Chart = bar ? Bar : Line
  return (
    <div className="wi-chart">
      <Chart role="img" aria-label={title} data={{
        labels: rows.map(row => row[x]),
        datasets: fields.map(([key, name], i) => ({
          label: name,
          data: rows.map(row => row[key] ?? null),
          borderColor: colors[i], backgroundColor: colors[i],
          borderWidth: bar ? 0 : 2, pointRadius: 0, spanGaps: false, tension: 0,
        })),
      }} options={{
        ...baseOptions,
        scales: {
          x: { ticks: { maxTicksLimit: 12 } },
          y: { title: { display: true, text: unit }, beginAtZero: bar },
        },
      }} />
    </div>
  )
}

function DailyBudget({ rows }) {
  const [sourceSelection, setSource] = useState('')
  const [splitSelection, setSplit] = useState('test')
  const [yearSelection, setYear] = useState('')
  const [dateSelection, setDate] = useState('')
  if (!rows.length) return <section className="wi-panel"><h3>Daily source budget</h3><p>No daily source budget records.</p></section>

  const sources = distinct(rows.map(row => row.source_id))
  const source = choose(sources, sourceSelection)
  const bySource = rows.filter(row => row.source_id === source)
  const splits = distinct(bySource.map(row => row.split))
  const split = choose(splits, splitSelection)
  const bySplit = bySource.filter(row => row.split === split)
  const years = distinct(bySplit.map(row => row.date.slice(0, 4)))
  const year = choose(years, yearSelection, years.at(-1))
  const period = bySplit.filter(row => row.date.startsWith(year + '-'))
  const dates = period.map(row => row.date)
  const date = choose(dates, dateSelection, dates.at(-1))
  const daily = period.find(row => row.date === date)
  const series = calendarRows(period)

  return (
    <section className="wi-panel">
      <h3>Daily source budget screening</h3>
      <p>Forecast demand versus the recorded withdrawal upper bound. A potential surplus is a source-budget estimate, not verified water available for transfer.</p>
      <div className="wi-controls">
        <ForecastChoice label="Data source" value={source} options={options(sources)} onChange={setSource} />
        <ForecastChoice label="Evaluation split" value={split} options={options(splits)} onChange={setSplit} />
        <ForecastChoice label="Historical year" value={year} options={options(years)} onChange={setYear} />
        <ForecastChoice label="Assessment date" value={date} options={options(dates)} onChange={setDate} />
      </div>
      <div className="wi-metrics">
        <Metric label="Forecast demand (m³)" value={fmt(daily.forecast_demand_m3)} />
        <Metric label="Assumed available volume (m³)" value={fmt(daily.available_volume_m3)} />
        <Metric label="Withdrawal upper bound (m³)" value={fmt(daily.withdrawal_upper_bound_m3)} />
        <Metric label="Potential deficit (m³)" value={fmt(daily.potential_source_deficit_m3)} />
        <Metric label="Potential surplus (m³)" value={fmt(daily.potential_source_surplus_m3)} />
        <Metric label="Stored resource state" value={label(daily.resource_state)} />
      </div>
      <p>Source availability assumed known: {flag(daily.source_availability_assumed_known)}. Hydraulic delivery verified: {flag(daily.hydraulic_delivery_verified)}.</p>
      <DataChart rows={series} x="date" title="Forecast demand and source budget"
        unit="m³/day" fields={[
          ['forecast_demand_m3', 'Forecast demand'],
          ['withdrawal_upper_bound_m3', 'Withdrawal upper bound'],
        ]} />
      <DataChart rows={series} x="date" title="Potential source deficits and surpluses"
        unit="m³/day" fields={[
          ['potential_source_surplus_m3', 'Potential surplus'],
          ['potential_source_deficit_m3', 'Potential deficit'],
        ]} />
      <p>{period.length} records in {year}. Dates use the stored calendar date; missing records remain gaps.</p>
      <details>
        <summary>Inspect selected day evidence</summary>
        <dl className="wi-details">
          <div><dt>Forecast source balance (m³)</dt><dd>{fmt(daily.forecast_source_balance_m3)}</dd></div>
          <div><dt>Source withdrawal limit (L/s)</dt><dd>{fmt(daily.max_withdrawal_lps)}</dd></div>
          <div><dt>Assessment mode</dt><dd>{label(daily.assessment_mode)}</dd></div>
          <div><dt>Human review required</dt><dd>{flag(daily.human_review_required)}</dd></div>
        </dl>
      </details>
    </section>
  )
}

function ZoneReplay({ rows }) {
  const [familySelection, setFamily] = useState('')
  const [scenarioSelection, setScenario] = useState('')
  const [zoneSelection, setZone] = useState('')
  if (!rows.length) return <section className="wi-panel"><h3>Zone delivery replay</h3><p>No stored scenarios.</p></section>
  const families = distinct(rows.map(row => row.scenario_family))
  const family = choose(families, familySelection, families.includes('controlled') ? 'controlled' : families[0])
  const scenarios = distinct(rows.filter(row => row.scenario_family === family).map(row => row.scenario_id))
  const scenario = choose(scenarios, scenarioSelection)
  const zones = rows.filter(row => row.scenario_id === scenario && row.scenario_family === family)
  const zoneIds = zones.map(row => row.zone_id)
  const zone = choose(zoneIds, zoneSelection)
  const detail = zones.find(row => row.zone_id === zone)
  return (
    <section className="wi-panel">
      <h3>Zone delivery and shortage replay</h3>
      <p>Explore stored zone delivery scenarios. The daily supply budget is a separate dataset.</p>
      <div className="wi-controls">
        <ForecastChoice label="Scenario family" value={family} options={options(families)} onChange={setFamily} />
        <ForecastChoice label="Scenario" value={scenario} options={options(scenarios)} onChange={setScenario} />
      </div>
      <p>Scenario date: {detail.date}</p>
      <DataChart rows={zones} x="zone_id" title="Simulated required and delivered water by zone"
        unit="m³" bar fields={[
          ['required_m3', 'Required'], ['delivered_m3', 'Delivered'], ['unmet_m3', 'Unmet'],
        ]} />
      <Table rows={zones} rowKey={row => row.zone_id} columns={[
        ['Zone', row => row.zone_id],
        ['Required (m³)', row => fmt(row.required_m3)],
        ['Delivered (m³)', row => fmt(row.delivered_m3)],
        ['Unmet (m³)', row => fmt(row.unmet_m3)],
        ['Service (%)', row => fmt(row.service_satisfaction_pct)],
        ['Decision', row => label(row.decision)],
      ]} />
      <h4>Selected zone evidence</h4>
      <div className="wi-controls">
        <ForecastChoice label="Supply zone" value={zone} options={options(zoneIds)} onChange={setZone} />
      </div>
      <div className="wi-metrics">
        <Metric label="Minimum model pressure (m)" value={fmt(detail.minimum_pressure_m)} />
        <Metric label="Shortage duration (min)" value={num(detail.shortage_minutes)} />
        <Metric label="Affected model population" value={num(detail.affected_population)} />
        <Metric label="Minimum storage (m³)" value={fmt(detail.minimum_storage_m3)} />
        <Metric label="Final storage (m³)" value={fmt(detail.final_storage_m3)} />
        <Metric label="Final storage (%)" value={fmt(detail.final_storage_pct)} />
      </div>
      <p><strong>Stored review recommendation:</strong> {detail.recommended_action ?? 'Unavailable'}</p>
      <p>Transferable surplus verified: {flag(detail.transferable_surplus_verified)} · Daily transfer verified: {flag(detail.daily_transfer_verified)}.</p>
      <h4>Sensor evidence</h4>
      {detail.monitoring_available === true ? (
        <>
          <div className="wi-metrics">
            <Metric label="Observed low samples" value={num(detail.observed_low_samples)} />
            <Metric label="Screened low samples" value={num(detail.screened_low_samples)} />
            <Metric label="Uncertain low samples" value={num(detail.uncertain_low_samples)} />
            <Metric label="Unavailable samples" value={num(detail.unavailable_pressure_samples)} />
          </div>
          <p>Monitoring reliability established: {flag(detail.monitoring_reliability_established)} · Review required: {flag(detail.monitoring_review_required)}.</p>
        </>
      ) : <p>Monitoring evidence unavailable; do not infer normal conditions.</p>}
      <p>{detail.monitoring_action ?? 'No stored monitoring recommendation.'}</p>
    </section>
  )
}

function TransferCandidates({ rows }) {
  const [selected, setSelected] = useState('')
  if (!rows.length) return <section className="wi-panel"><h3>Transfer candidate screening</h3><p>No candidate records available.</p></section>
  const scenarios = distinct(rows.map(row => row.scenario_id))
  const scenario = choose(scenarios, selected)
  const candidates = rows.filter(row => row.scenario_id === scenario)
  return (
    <section className="wi-panel">
      <h3>Transfer candidate screening</h3>
      <p>Compare potential transfer paths from the model. Missing volume means it is not verified.</p>
      <div className="wi-controls"><ForecastChoice label="Screening scenario" value={scenario} options={options(scenarios)} onChange={setSelected} /></div>
      <Table rows={candidates} rowKey={row => JSON.stringify([row.connection_id, row.donor, row.receiver])} columns={[
        ['Connection', row => row.connection_id],
        ['Donor', row => row.donor],
        ['Receiver', row => row.receiver],
        ['Receiver unmet (m³)', row => fmt(row.receiver_unmet_m3)],
        ['Donor min. storage (m³)', row => fmt(row.donor_minimum_storage_m3)],
        ['Screening state', row => label(row.screening_state)],
        ['Verified in screening', row => flag(row.verified_transfer)],
        ['Transferable (m³)', row => fmt(row.transferable_volume_m3)],
      ]} />
    </section>
  )
}

function StrategyCases({ rows }) {
  const [selected, setSelected] = useState('')
  if (!rows.length) return <section className="wi-panel"><h3>Redistribution cases</h3><p>No stored strategy cases.</p></section>
  const ids = rows.map(row => row.case_id)
  const defaultCase = rows.find(row => row.verified_donor_transfer === true)?.case_id ?? ids[0]
  const id = choose(ids, selected, defaultCase)
  const row = rows.find(item => item.case_id === id)
  const verified = row.verified_donor_transfer === true
  return (
    <section className="wi-panel">
      <h3>Redistribution strategy verification</h3>
      <div className="wi-metrics">
        <Metric label="Stored cases" value={num(rows.length)} />
        <Metric label="Verified simulated donor transfers" value={num(rows.filter(item => item.verified_donor_transfer === true).length)} />
      </div>
      <Table rows={rows} rowKey={item => item.case_id} columns={[
        ['Case', item => item.case_id],
        ['Receiver zones', item => item.receiver_zones.length ? item.receiver_zones.join(', ') : 'None recorded'],
        ['Baseline unmet (m³)', item => fmt(item.baseline_unmet_m3)],
        ['Decision', item => label(item.decision)],
        ['Verified simulated transfer', item => flag(item.verified_donor_transfer)],
      ]} />
      <div className="wi-controls">
        <ForecastChoice label="Inspect strategy case" value={id} options={options(ids)} onChange={setSelected} />
      </div>
      <dl className="wi-details">
        <div><dt>Decision</dt><dd>{label(row.decision)}</dd></div>
        <div><dt>Simulation horizon</dt><dd>{num(row.simulation_horizon_hours)} hours</dd></div>
        <div><dt>Verification status</dt><dd>{label(row.verification_status)}</dd></div>
        <div><dt>Applicable to daily replay</dt><dd>{flag(row.applicable_to_daily_replay)}</dd></div>
      </dl>
      {verified ? (
        <>
          <p>Model connection: {row.selected_connection_id ?? 'Unavailable'} · Zone {row.selected_donor ?? 'Unavailable'} to {row.selected_receiver ?? 'Unavailable'}</p>
          <div className="wi-metrics">
            <Metric label="Verification baseline unmet (m³)" value={fmt(row.verification_baseline_unmet_m3)} />
            <Metric label="Strategy unmet (m³)" value={fmt(row.strategy_unmet_m3)} />
            <Metric label="Shortage reduction (m³)" value={fmt(row.shortage_reduction_m3)} />
            <Metric label="Net simulated transfer (m³)" value={fmt(row.net_transfer_m3)} />
            <Metric label="Recorded strategy energy (kWh)" value={fmt(row.energy_kwh)} />
          </div>
          <DataChart rows={[
            { stage: 'Verification baseline', unmet: row.verification_baseline_unmet_m3 },
            { stage: 'Verified strategy', unmet: row.strategy_unmet_m3 },
          ]} x="stage" title="Simulated baseline and strategy shortage" unit="m³" bar fields={[['unmet', 'Unmet volume']]} />
          <h4>Stored constraint checks</h4>
          {row.verification_checks ? (
            <Table rows={Object.entries(row.verification_checks).map(([name, passed]) => ({ name, passed }))}
              rowKey={item => item.name} columns={[
                ['Constraint', item => label(item.name)],
                ['Recorded result', item => item.passed ? 'Passed' : 'Not passed'],
              ]} />
          ) : <p>Constraint evidence unavailable.</p>}
        </>
      ) : <p>No verified donor transfer for this case. Unverified results are not presented as confirmed hydraulic improvements.</p>}
      <p>Model verification must be followed by field assessment before a transfer.</p>
    </section>
  )
}

function NetworkData({ kind, network }) {
  const state = useIntelligenceRequest(kind === 'allocation' ? loadAllocation : loadHydraulic, network.network_id)
  if (state.status !== 'success') return <RequestState state={state} />
  const result = state.data
  if (kind === 'allocation') {
    return (
      <>
        <div className="wi-panel wi-metrics">
          <Metric label="Daily assessments" value={num(result.daily.length)} />
          <Metric label="Replay scenarios" value={num(distinct(result.zones.map(row => row.scenario_id)).length)} />
          <Metric label="Supply zones" value={num(distinct(result.zones.map(row => row.zone_id)).length)} />
        </div>
        <DailyBudget rows={result.daily} />
        <ZoneReplay rows={result.zones} />
      </>
    )
  }
  return <><StrategyCases rows={result.strategies} /><TransferCandidates rows={result.candidates} /></>
}

function PlanningSelection({ data, kind }) {
  const [selected, setSelected] = useState('')
  const networks = data.networks
  if (!networks.length) return <p>No stored planning networks.</p>
  const ids = networks.map(row => row.network_id)
  const id = choose(ids, selected)
  return (
    <>
      <section className="wi-panel">
        <h3>Research network</h3>
        <div className="wi-controls">
          <ForecastChoice label="Choose network" value={id} options={options(ids)} onChange={setSelected} />
        </div>
      </section>
      <NetworkData key={id + ':' + kind} network={networks.find(row => row.network_id === id)} kind={kind} />
    </>
  )
}

function Planning({ kind }) {
  const state = useIntelligenceRequest(loadCatalogue)
  const allocation = kind === 'allocation'
  return (
    <div className="wi-workspace">
      <header className="wi-heading">
        <h2>{allocation ? 'Water allocation' : 'Hydraulic analysis'}</h2>
        <p>{allocation ? 'Compare available supply and water needs to identify possible shortages and surplus.' : 'Explore possible transfers between supply zones and compare their modelled outcomes.'}</p>
      </header>
      <div className="wi-notice">
        <strong>{allocation ? 'Water supply scenarios' : 'Hydraulic model results'}</strong>
        <p>{allocation ? 'Modelled supply and demand estimates · Review before planning.' : 'Stored simulation results · Engineering approval is required before real-world changes.'}</p>
      </div>
      {state.status !== 'success' ? <RequestState state={state} /> : <PlanningSelection data={state.data} kind={kind} />}
    </div>
  )
}

export function AllocationWorkspace() { return <Planning kind="allocation" /> }
export function HydraulicWorkspace() { return <Planning kind="hydraulic" /> }