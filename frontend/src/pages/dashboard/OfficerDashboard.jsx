
import {
  TrendingUp,
  CloudSun,
  Map,
  ArrowLeftRight,
  Workflow,
  Droplets,
} from 'lucide-react'

import DashboardLayout from '../../layouts/DashboardLayout.jsx'
import StatCard from '../../components/dashboard/StatCard.jsx'
import ModuleCard from '../../components/dashboard/ModuleCard.jsx'

export default function OfficerDashboard() {
  return (
    <DashboardLayout
      intelligence={
        <article className="ag-insight ag-insight-lavender">
          <CloudSun size={22} aria-hidden="true" />

          <div>
            <strong>Climate-aware planning</strong>
            <p>Forecast comparison pending integration</p>
          </div>
        </article>
      }
    >
      {({ selectModule }) => (
        <>
          <section className="ag-board-intro">
            <span className="ag-eyebrow">
              Resource planning
            </span>

            <h2>Plan water beyond today.</h2>

            <p>
              Assess future demand, regional water
              stress and resource redistribution
              through analytical decision support.
            </p>
          </section>

          <section className="ag-analysis-panel ag-forecast-panel">
            <div className="ag-panel-heading">
              <div>
                <span className="ag-eyebrow">
                  Predictive intelligence
                </span>

                <h3>Water demand outlook</h3>
              </div>

              <TrendingUp size={25} aria-hidden="true" />
            </div>

            <div className="ag-data-placeholder">
              <TrendingUp size={48} aria-hidden="true" />

              <strong>Demand forecasting</strong>

              <p>
                Historical observations and model
                predictions will be connected here.
              </p>
            </div>

            <button
              type="button"
              className="ag-text-action"
              onClick={() => selectModule('demand')}
            >
              Open forecasting workspace
            </button>
          </section>

          <div className="ag-resource-metrics">
            <StatCard
              label="Water availability"
              icon={Droplets}
              featured
            />

            <StatCard
              label="Predicted demand"
              icon={TrendingUp}
            />

            <StatCard
              label="Shortage areas"
              icon={Map}
            />
          </div>

          <div className="ag-module-grid">
            <ModuleCard
              title="Telangana water stress"
              description="Geographic resource assessment"
              icon={Map}
              accent
              onClick={() => selectModule('regional')}
            />

            <ModuleCard
              title="Climate intelligence"
              description="Weather and ENSO comparisons"
              icon={CloudSun}
              onClick={() => selectModule('climate')}
            />

            <ModuleCard
              title="Water redistribution"
              description="Donor reserve and shortage planning"
              icon={ArrowLeftRight}
              onClick={() => selectModule('allocation')}
            />

            <ModuleCard
              title="Hydraulic analysis"
              description="Transfer feasibility assessment"
              icon={Workflow}
              onClick={() => selectModule('hydraulic')}
            />
          </div>
        </>
      )}
    </DashboardLayout>
  )
}
