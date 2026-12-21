
import {
  Network,
  Droplets,
  Database,
  CircleDot,
  Gauge,
  Map,
  BrainCircuit,
  TrendingUp,
  ArrowLeftRight,
  Users,
} from 'lucide-react'

import DashboardLayout from '../../layouts/DashboardLayout.jsx'
import StatCard from '../../components/dashboard/StatCard.jsx'
import ModuleCard from '../../components/dashboard/ModuleCard.jsx'

import {
  useNetworkOverview,
} from '../../hooks/useNetworkOverview.js'

function AdminOverview({ selectModule }) {
  const {
    status,
    overview,
    networkId,
    error,
    retry,
  } = useNetworkOverview()

  const counts =
    status === 'success'
      ? overview.counts
      : null

  const description =
    status === 'success'
      ? 'Research network inventory'
      : status === 'loading' || status === 'idle'
        ? 'Loading network data'
        : status === 'empty'
          ? 'No compatible network'
          : 'Data unavailable'

  return (
    <>
      <section className="ag-board-intro">
        <span className="ag-eyebrow">
          Infrastructure inventory
        </span>

        <h2>Network Overview</h2>

        <p>
          Infrastructure inventory, water supply
          observations and analytical assessments.
        </p>
      </section>

      <div
        className="network-summary-bar"
        aria-busy={status === 'loading'}
      >
        <div
          role="status"
          aria-live="polite"
        >
          {status === 'success' && (
            <>
              <strong>
                {networkId}
              </strong>

              <span>
                Synthetic research network ·
                Database records
              </span>
            </>
          )}

          {(status === 'loading' ||
            status === 'idle') && (
            <span>Loading network inventory...</span>
          )}

          {status === 'empty' && (
            <span>
              No compatible research networks
              are available.
            </span>
          )}

          {status === 'error' && (
            <span>{error}</span>
          )}
        </div>

        <button
          type="button"
          className="network-secondary-button"
          onClick={retry}
          disabled={status === 'loading'}
        >
          {status === 'error'
            ? 'Try again'
            : 'Refresh'}
        </button>
      </div>

      <div className="ag-metric-mosaic">
        <StatCard
          label="Pipelines"
          value={counts?.pipes}
          description={description}
          icon={Network}
          featured
        />

        <StatCard
          label="Supply areas"
          value={counts?.zones}
          description={description}
          icon={Map}
        />

        <StatCard
          label="Network nodes"
          value={counts?.nodes}
          description={description}
          icon={CircleDot}
        />

        <StatCard
          label="Storage tanks"
          value={counts?.tanks}
          description={description}
          icon={Database}
        />

        <StatCard
          label="Pumping stations"
          value={counts?.pumps}
          description={description}
          icon={Gauge}
        />
      </div>

      <div className="ag-analysis-grid">
        <section className="ag-analysis-panel ag-map-panel">
          <div className="ag-panel-heading">
            <div>
              <span className="ag-eyebrow">
                Infrastructure mapping
              </span>

              <h3>GIS network topology</h3>
            </div>

            <Map size={22} aria-hidden="true" />
          </div>

          <div className="ag-data-placeholder">
            <Network size={38} aria-hidden="true" />

            <strong>
              {counts
                ? `${counts.pipes} mapped pipelines`
                : 'Network visualization'}
            </strong>

            <p>
              {counts
                ? `${counts.nodes} nodes across ${counts.zones} supply areas.`
                : 'Network inventory is currently unavailable.'}
            </p>

            {counts && (
              <p>
                {counts.sources} water sources ·{' '}
                {counts.interzone_connections}{' '}
                inter-area connections
              </p>
            )}
          </div>

          <button
            type="button"
            className="ag-text-action"
            onClick={() => selectModule('network')}
          >
            Explore GIS workspace
          </button>
        </section>

        <section className="ag-analysis-panel">
          <div className="ag-panel-heading">
            <h3>Pipeline criticality</h3>

            <BrainCircuit
              size={21}
              aria-hidden="true"
            />
          </div>

          <div className="ag-empty-ring">
            <span>—</span>
          </div>

          <p className="ag-muted-text">
            Assessment data pending
          </p>

          <button
            type="button"
            className="ag-text-action"
            onClick={() => selectModule('analytics')}
          >
            Explore AI intelligence
          </button>
        </section>
      </div>

      <div className="ag-module-grid">
        <ModuleCard
          title="Demand forecasting"
          description="Future water requirements"
          icon={TrendingUp}
          accent
          onClick={() => selectModule('demand')}
        />

        <ModuleCard
          title="Water allocation"
          description="Shortage and surplus analysis"
          icon={ArrowLeftRight}
          onClick={() => selectModule('allocation')}
        />

        <ModuleCard
          title="User management"
          description="Manage authorized accounts"
          icon={Users}
          onClick={() => selectModule('users')}
        />

        <ModuleCard
          title="Water monitoring"
          description="Supply and sensor observations"
          icon={Droplets}
          onClick={() => selectModule('monitoring')}
        />
      </div>
    </>
  )
}

export default function AdminDashboard() {
  return (
    <DashboardLayout
      intelligence={
        <article className="ag-insight ag-insight-lavender">
          <BrainCircuit size={22} aria-hidden="true" />

          <div>
            <strong>Pipeline intelligence</strong>
            <p>Historical pipeline assessments available</p>
          </div>
        </article>
      }
    >
      {({ selectModule }) => (
        <AdminOverview
          selectModule={selectModule}
        />
      )}
    </DashboardLayout>
  )
}
