
import {
  Droplets,
  MessageSquare,
  ClipboardList,
  Bell,
  UserRound,
  ArrowUpRight,
} from 'lucide-react'

import DashboardLayout from '../../layouts/DashboardLayout.jsx'
import ModuleCard from '../../components/dashboard/ModuleCard.jsx'

export default function CitizenDashboard() {
  return (
    <DashboardLayout
      intelligence={
        <article className="ag-insight ag-insight-lavender">
          <Bell size={22} aria-hidden="true" />

          <div>
            <strong>Service announcements</strong>
            <p>Announcement service pending integration</p>
          </div>
        </article>
      }
    >
      {({ selectModule }) => (
        <>
          <section className="ag-citizen-hero">
            <div>
              <span className="ag-eyebrow">
                Connected water services
              </span>

              <h2>Water matters. Your voice matters.</h2>

              <p>
                Access water service information,
                report infrastructure issues and
                follow your service requests.
              </p>

              <button
                type="button"
                className="ag-hero-action"
                onClick={() => selectModule('complaints')}
              >
                Explore issue reporting
                <ArrowUpRight
                  size={18}
                  aria-hidden="true"
                />
              </button>
            </div>

            <Droplets
              className="ag-citizen-hero-icon"
              size={110}
              aria-hidden="true"
            />
          </section>

          <div className="ag-citizen-grid">
            <ModuleCard
              title="Report a water issue"
              description="Leakage, shortage and service complaints"
              icon={MessageSquare}
              accent
              onClick={() => selectModule('complaints')}
            />

            <ModuleCard
              title="Track your requests"
              description="Follow complaint resolution"
              icon={ClipboardList}
              onClick={() => selectModule('tracking')}
            />

            <ModuleCard
              title="Water information"
              description="Access available supply information"
              icon={Droplets}
              onClick={() => selectModule('supply')}
            />

            <ModuleCard
              title="Water alerts"
              description="Service-related announcements"
              icon={Bell}
              onClick={() => selectModule('alerts')}
            />

            <ModuleCard
              title="Your account"
              description="Personal profile information"
              icon={UserRound}
              onClick={() => selectModule('profile')}
            />
          </div>
        </>
      )}
    </DashboardLayout>
  )
}
