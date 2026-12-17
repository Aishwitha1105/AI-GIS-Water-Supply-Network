
import {
  Network,
  Activity,
  BrainCircuit,
  Wrench,
  ClipboardList,
  Map,
} from 'lucide-react'

import DashboardLayout from '../../layouts/DashboardLayout.jsx'
import StatCard from '../../components/dashboard/StatCard.jsx'
import ModuleCard from '../../components/dashboard/ModuleCard.jsx'

export default function EngineerDashboard() {
  return (
    <DashboardLayout
      intelligence={
        <article className="ag-insight ag-insight-lavender">
          <ClipboardList
            size={22}
            aria-hidden="true"
          />

          <div>
            <strong>Inspection priorities</strong>
            <p>Engineering assessment data pending</p>
          </div>
        </article>
      }
    >
      {({ selectModule }) => (
        <>
          <section className="ag-board-intro">
            <span className="ag-eyebrow">
              Infrastructure operations
            </span>

            <h2>Inspect. Understand. Maintain.</h2>

            <p>
              Examine network assets, operational
              observations and maintenance priorities.
            </p>
          </section>

          <section className="ag-analysis-panel ag-engineer-map">
            <div className="ag-panel-heading">
              <div>
                <span className="ag-eyebrow">
                  Asset inspection
                </span>

                <h3>Infrastructure map</h3>
              </div>

              <Map size={25} aria-hidden="true" />
            </div>

            <div className="ag-data-placeholder">
              <Network size={58} aria-hidden="true" />

              <strong>Network inspection workspace</strong>

              <p>
                Selectable pipelines, junctions and
                other infrastructure will appear after
                GIS integration.
              </p>
            </div>

            <button
              type="button"
              className="ag-text-action"
              onClick={() => selectModule('network')}
            >
              Explore network assets
            </button>
          </section>

          <div className="ag-resource-metrics">
            <StatCard
              label="Inspection priorities"
              icon={BrainCircuit}
              featured
            />

            <StatCard
              label="Monitoring incidents"
              icon={Activity}
            />

            <StatCard
              label="Assigned work orders"
              icon={ClipboardList}
            />
          </div>

          <div className="ag-module-grid">
            <ModuleCard
              title="Sensor monitoring"
              description="Pressure, flow and supply observations"
              icon={Activity}
              accent
              onClick={() => selectModule('monitoring')}
            />

            <ModuleCard
              title="Pipeline risk"
              description="Anomalies and inspection assessments"
              icon={BrainCircuit}
              onClick={() => selectModule('analytics')}
            />

            <ModuleCard
              title="Maintenance operations"
              description="Assigned infrastructure activities"
              icon={Wrench}
              onClick={() => selectModule('maintenance')}
            />
          </div>
        </>
      )}
    </DashboardLayout>
  )
}
