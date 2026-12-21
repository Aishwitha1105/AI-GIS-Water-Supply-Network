import { useEffect, useMemo, useRef, useState } from 'react'
import { createNetworkApi } from '../../api/networkApi.js'
import { createPipelineAnalyticsApi } from '../../api/pipelineAnalyticsApi.js'
import { useIntelligenceRequest } from '../../hooks/useIntelligenceRequest.js'
import { formatNumber } from '../../features/intelligence/intelligenceFormatters.js'
import { Metric, RequestState, Pagination } from '../../components/intelligence/IntelligenceCommon.jsx'
import { PipelineCategoryChart, PipelineZoneChart } from '../../components/intelligence/IntelligenceCharts.jsx'
import '../../components/intelligence/Intelligence.css'

const CATEGORY_LABELS = {
  ROUTINE_MONITORING: 'Routine monitoring',
  ENGINEERING_REVIEW_REQUIRED: 'Engineering review required',
  STRUCTURAL_DEPENDENCY: 'Structural dependency',
  SERVICE_CRITICAL: 'Service critical',
}
const CATEGORY_COLORS = {
  ROUTINE_MONITORING: '#149e8c',
  ENGINEERING_REVIEW_REQUIRED: '#e7ac48',
  STRUCTURAL_DEPENDENCY: '#a78bfa',
  SERVICE_CRITICAL: '#e05c6e',
}

const loadNetworks = (request, _, signal) =>
  createNetworkApi(request).listNetworks({ signal })
const loadAssessments = (request, networkId, signal) =>
  createPipelineAnalyticsApi(request).listAssessments({ network_id: networkId }, { signal })
const loadOverview = (request, query, signal) =>
  createPipelineAnalyticsApi(request).getOverview(query, { signal })
const loadRisks = (request, query, signal) =>
  createPipelineAnalyticsApi(request).getRisks(query, { signal })
const loadDetails = (request, query, signal) =>
  createPipelineAnalyticsApi(request).getDetails(query, { signal })
const loadShortlist = (request, query, signal) =>
  createPipelineAnalyticsApi(request).getShortlist(query, { signal })

const readable = value => typeof value === 'string'
  ? value.replaceAll('_', ' ')
  : 'Unavailable'
const yesNo = value => value === true ? 'Yes' : value === false ? 'No' : 'Unavailable'
const screening = value => value === true ? 'Accepted' : value === false ? 'Unverified' : 'Unavailable'
const eligible = value => value === true ? 'Eligible' : value === false ? 'Ineligible' : 'Unavailable'

function Category({ category }) {
  const known = Object.hasOwn(CATEGORY_LABELS, category)
  return (
    <span className="wi-category">
      <span className="wi-category-dot" aria-hidden="true"
        style={{ backgroundColor: known ? CATEGORY_COLORS[category] : '#94a3b8' }} />
      {known ? CATEGORY_LABELS[category] : 'Unavailable'}
    </span>
  )
}

function PipelineDetails({ networkId, date, pipeId, onClose }) {
  const query = useMemo(() => ({
    network_id: networkId, assessment_date: date, pipe_id: pipeId,
  }), [networkId, date, pipeId])
  const state = useIntelligenceRequest(loadDetails, query)
  const heading = useRef(null)
  useEffect(() => {
    heading.current?.focus()
    heading.current?.scrollIntoView?.({ block: 'nearest' })
  }, [pipeId])

  return (
    <section className="wi-panel" aria-label="Selected pipeline evidence">
      <div className="wi-heading">
        <h3 ref={heading} tabIndex={-1}>Pipeline evidence: {pipeId}</h3>
        <button type="button" onClick={onClose}>Close details</button>
      </div>
      {state.status !== 'success' ? <RequestState state={state} /> : (() => {
        const pipe = state.data.pipeline
        const verified = pipe.hydraulic_screening_accepted === true &&
          pipe.hydraulic_consequence_verified === true
        return (
          <>
            <Category category={pipe.maintenance_category} />
            <dl className="wi-details">
              <div><dt>Assessment date</dt><dd>{state.data.assessment_date}</dd></div>
              <div><dt>Supply zone</dt><dd>{pipe.zone_id ?? 'Unavailable'}</dd></div>
              <div><dt>Start node</dt><dd>{pipe.start_node_id ?? 'Unavailable'}</dd></div>
              <div><dt>End node</dt><dd>{pipe.end_node_id ?? 'Unavailable'}</dd></div>
              <div><dt>Structural dependency</dt><dd>{yesNo(pipe.structural_dependency_flag)}</dd></div>
              <div><dt>Alternative path exists</dt><dd>{yesNo(pipe.alternative_path_exists)}</dd></div>
              <div><dt>Hydraulic screening</dt><dd>{screening(pipe.hydraulic_screening_accepted)}</dd></div>
              <div><dt>Hydraulic validation status</dt><dd>{readable(pipe.hydraulic_validation_status)}</dd></div>
              <div><dt>Consequence evidence verified (model)</dt><dd>{yesNo(pipe.hydraulic_consequence_verified)}</dd></div>
              <div><dt>Observed shortage flag (model)</dt><dd>{yesNo(pipe.observed_shortage_flag)}</dd></div>
              <div><dt>Snapshot eligibility</dt><dd>{eligible(pipe.snapshot_eligible)}</dd></div>
              <div><dt>Susceptibility status</dt><dd>{readable(pipe.susceptibility_status)}</dd></div>
              <div><dt>Model applicability</dt><dd>{readable(pipe.susceptibility_model_applicability)}</dd></div>
              <div><dt>Inspection shortlist position</dt><dd>{pipe.shortlist_position ?? 'Not shortlisted'}</dd></div>
            </dl>
            <h4>Hydraulic consequence evidence</h4>
            {verified ? (
              <div className="wi-metrics">
                <Metric label="Additional unmet volume (m³)" value={formatNumber(pipe.hydraulic_additional_unmet_volume_m3)} />
                <Metric label="Minimum consumer pressure (m)" value={formatNumber(pipe.hydraulic_minimum_consumer_pressure_m)} />
                <Metric label="Affected model population" value={formatNumber(pipe.hydraulic_affected_population, 0)} />
              </div>
            ) : <p>Unverified hydraulic consequences; numerical consequence estimates are not presented as verified results.</p>}
            <p>Source and storage accounting fully verified: {yesNo(pipe.source_storage_accounting_fully_verified)}.</p>
            <h4>Experimental susceptibility evidence</h4>
            {pipe.snapshot_eligible === true ? (
              <>
                <div className="wi-metrics">
                  <Metric label="Experimental 1-day score" value={formatNumber(pipe.experimental_ai_score_1d, 4)} />
                  <Metric label="Experimental 7-day score" value={formatNumber(pipe.experimental_ai_score_7d, 4)} />
                  <Metric label="30-day asset rank" value={formatNumber(pipe.asset_rank_30d, 4)} />
                </div>
                <p>Higher scores indicate a need for review, not a measured failure probability.</p>
              </>
            ) : <p>Susceptibility evidence is ineligible or unavailable for this snapshot.</p>}
            <h4>Recommended review</h4>
            <p>{readable(pipe.recommended_action)}</p>
            <p>{pipe.recommendation_reason ?? 'No recommendation reason available.'}</p>
            <p><strong>Human approval is required. This is not an active maintenance order.</strong></p>
          </>
        )
      })()}
    </section>
  )
}

function RiskInventory({ networkId, date, zones, pipeId, onSelect }) {
  const [category, setCategory] = useState('')
  const [zone, setZone] = useState('')
  const [offset, setOffset] = useState(0)
  const query = useMemo(() => ({
    network_id: networkId, assessment_date: date, limit: 50, offset,
    ...(category ? { maintenance_category: category } : {}),
    ...(zone ? { zone_id: zone } : {}),
  }), [networkId, date, category, zone, offset])
  const state = useIntelligenceRequest(loadRisks, query)
  return (
    <section className="wi-panel">
      <h3>Pipeline assessment inventory</h3>
      <div className="wi-controls">
        <label>Maintenance category
          <select value={category} onChange={event => { setCategory(event.target.value); setOffset(0) }}>
            <option value="">All categories</option>
            {Object.entries(CATEGORY_LABELS).map(([value, label]) => (
              <option key={value} value={value}>{label}</option>
            ))}
          </select>
        </label>
        <label>Assessment zone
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
                  <th>Pipeline</th><th>Zone</th><th>Maintenance category</th>
                  <th>Hydraulic screening</th><th>Snapshot</th><th>Shortlist rank</th><th>Evidence</th>
                </tr></thead>
                <tbody>{state.data.rows.map(row => (
                  <tr key={row.pipe_id}>
                    <td>{row.pipe_id}</td>
                    <td>{row.zone_id ?? 'Unavailable'}</td>
                    <td><Category category={row.maintenance_category} /></td>
                    <td>{screening(row.hydraulic_screening_accepted)}</td>
                    <td>{eligible(row.snapshot_eligible)}</td>
                    <td>{row.shortlist_position ?? '—'}</td>
                    <td><button type="button" aria-pressed={pipeId === row.pipe_id}
                      onClick={() => onSelect(row.pipe_id)}>Inspect {row.pipe_id}</button></td>
                  </tr>
                ))}</tbody>
              </table>
            </div>
          ) : <p>No pipelines match these filters.</p>}
          <Pagination page={state.data} onChange={setOffset} />
        </>
      )}
    </section>
  )
}

function InspectionShortlist({ networkId, date, pipeId, onSelect }) {
  const query = useMemo(() => ({
    network_id: networkId, assessment_date: date,
  }), [networkId, date])
  const state = useIntelligenceRequest(loadShortlist, query)
  return (
    <section className="wi-panel">
      <h3>Inspection shortlist</h3>
      <p>Suggested inspection priorities based on the stored assessment.</p>
      {state.status !== 'success' ? <RequestState state={state} /> : (
        <>
          <p>{formatNumber(state.data.count, 0)} shortlisted pipeline records</p>
          {state.data.shortlist.length ? (
            <div className="wi-table-wrap">
              <table className="wi-table">
                <thead><tr>
                  <th>Stored rank</th><th>Pipeline</th><th>Zone</th><th>Category</th>
                  <th>Screening</th><th>Suggested action</th><th>Evidence</th>
                </tr></thead>
                <tbody>{state.data.shortlist.map(row => (
                  <tr key={row.pipe_id}>
                    <td>{row.shortlist_position}</td>
                    <td>{row.pipe_id}</td>
                    <td>{row.zone_id ?? 'Unavailable'}</td>
                    <td><Category category={row.maintenance_category} /></td>
                    <td>{screening(row.hydraulic_screening_accepted)}</td>
                    <td>{readable(row.recommended_action)}</td>
                    <td><button type="button" aria-pressed={pipeId === row.pipe_id}
                      onClick={() => onSelect(row.pipe_id)}>Inspect {row.pipe_id}</button></td>
                  </tr>
                ))}</tbody>
              </table>
            </div>
          ) : <p>No pipeline shortlist is available for this assessment.</p>}
        </>
      )}
    </section>
  )
}

function AssessmentWorkspace({ networkId, date }) {
  const [pipeId, setPipeId] = useState('')
  const query = useMemo(() => ({
    network_id: networkId, assessment_date: date,
  }), [networkId, date])
  const state = useIntelligenceRequest(loadOverview, query)
  if (state.status !== 'success') return <RequestState state={state} />
  const { summary, categories, zones } = state.data
  const zoneIds = [...new Set(zones.map(row => row.zone_id))].filter(id => typeof id === 'string')

  return (
    <>
      <section className="wi-panel">
        <h3>Pipeline assessment summary</h3>
        <p>Assessment date: {state.data.assessment_date}</p>
        <div className="wi-metrics">
          <Metric label="Assessed pipelines" value={formatNumber(summary.assessed_pipes, 0)} />
          <Metric label="Hydraulic screening accepted" value={formatNumber(summary.hydraulic_screening_accepted, 0)} />
          <Metric label="Hydraulic screening unverified" value={formatNumber(summary.hydraulic_screening_unverified, 0)} />
          <Metric label="Snapshot eligible" value={formatNumber(summary.snapshot_eligible, 0)} />
          <Metric label="Snapshot ineligible" value={formatNumber(summary.snapshot_ineligible, 0)} />
          <Metric label="Structural dependencies" value={formatNumber(summary.structural_dependencies, 0)} />
          <Metric label="Observed shortage flags" value={formatNumber(summary.observed_shortage_pipes, 0)} />
          <Metric label="Shortage evidence unavailable" value={formatNumber(summary.shortage_evidence_unavailable, 0)} />
          <Metric label="Inspection shortlist" value={formatNumber(summary.shortlisted_pipes, 0)} />
        </div>
      </section>
      <section className="wi-panel">
        <h3>Maintenance classification</h3>
        {summary.assessed_pipes > 0 ? (
          <div className="wi-chart-grid">
            <div className="wi-chart"><PipelineCategoryChart categories={categories} /></div>
            <div className="wi-chart"><PipelineZoneChart zones={zones} /></div>
          </div>
        ) : <p>No assessed pipelines available.</p>}
        <div className="wi-table-wrap">
          <table className="wi-table">
            <thead><tr><th>Category</th><th>Pipelines</th><th>Share (%)</th></tr></thead>
            <tbody>{categories.map(row => (
              <tr key={row.maintenance_category}>
                <td><Category category={row.maintenance_category} /></td>
                <td>{formatNumber(row.pipe_count, 0)}</td>
                <td>{formatNumber(row.percentage)}</td>
              </tr>
            ))}</tbody>
          </table>
        </div>
        <p>Categories help prioritize inspections; they do not confirm pipe condition.</p>
      </section>
      {pipeId && <PipelineDetails key={pipeId} networkId={networkId} date={date} pipeId={pipeId} onClose={() => setPipeId('')} />}
      <RiskInventory networkId={networkId} date={date} zones={zoneIds} pipeId={pipeId} onSelect={setPipeId} />
      <InspectionShortlist networkId={networkId} date={date} pipeId={pipeId} onSelect={setPipeId} />
    </>
  )
}

function NetworkAssessments({ networkId }) {
  const [selected, setSelected] = useState('')
  const state = useIntelligenceRequest(loadAssessments, networkId)
  if (state.status !== 'success') return <RequestState state={state} />
  const dates = state.data.assessments
  const date = dates.find(row => row.assessment_date === selected)?.assessment_date
    ?? state.data.latest_assessment_date ?? ''
  return (
    <>
      <section className="wi-panel">
        <h3>Historical assessment</h3>
        {date ? (
          <div className="wi-controls">
            <label>Assessment date
              <select value={date} onChange={event => setSelected(event.target.value)}>
                {dates.map(row => (
                  <option key={row.assessment_date} value={row.assessment_date}>
                    {row.assessment_date} — {row.pipe_count} pipelines
                  </option>
                ))}
              </select>
            </label>
          </div>
        ) : <p>No assessments have been stored for this network.</p>}
      </section>
      {date && <AssessmentWorkspace key={date} networkId={networkId} date={date} />}
    </>
  )
}

export default function AnalyticsWorkspace() {
  const [selected, setSelected] = useState('')
  const state = useIntelligenceRequest(loadNetworks)
  const networks = (state.data?.networks ?? []).filter(row => row.is_synthetic === true)
  const networkId = networks.find(row => row.network_id === selected)?.network_id
    ?? networks[0]?.network_id ?? ''
  return (
    <div className="wi-workspace">
      <header className="wi-heading">
        <h2>AI intelligence</h2>
        <p>Identify which pipes may need inspection and understand the impact of a potential failure.</p>
      </header>
      <div className="wi-notice">
        <strong>Pipeline assessment results</strong>
        <p>Model-based maintenance priorities · Engineering review required.</p>
      </div>
      {state.status !== 'success' ? <RequestState state={state} /> : networkId ? (
        <>
          <section className="wi-panel">
            <h3>Assessment network</h3>
            <div className="wi-controls">
              <label>Choose network
                <select value={networkId} onChange={event => setSelected(event.target.value)}>
                  {networks.map(row => <option key={row.network_id} value={row.network_id}>{row.network_id}</option>)}
                </select>
              </label>
            </div>
          </section>
          <NetworkAssessments key={networkId} networkId={networkId} />
        </>
      ) : <p>No synthetic model networks are available for assessment.</p>}
    </div>
  )
}