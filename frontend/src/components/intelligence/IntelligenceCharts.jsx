
import {
  Chart as ChartJS,
  CategoryScale,
  LinearScale,
  PointElement,
  LineElement,
  BarElement,
  ArcElement,
  Tooltip,
  Legend,
} from 'chart.js'

import {
  Line,
  Bar,
  Doughnut,
} from 'react-chartjs-2'

import {
  MAINTENANCE_CATEGORIES,
  CATEGORY_COLORS,
} from '../../features/intelligence/intelligenceValidation.js'

ChartJS.register(
  CategoryScale,
  LinearScale,
  PointElement,
  LineElement,
  BarElement,
  ArcElement,
  Tooltip,
  Legend,
)

const baseOptions = {
  responsive: true,
  maintainAspectRatio: false,
  animation: false,
  plugins: {
    legend: {
      position: 'bottom',
    },
  },
}

function timeLabel(value) {
  return new Intl.DateTimeFormat('en-GB', {
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'UTC',
  }).format(new Date(value))
}

export function SensorTimelineChart({ data }) {
  if (!data?.rows?.length) {
    return <p>No sensor observations available.</p>
  }

  const rows = data.rows

  const datasets = [
    {
      label: `Observed value (${data.sensor.unit})`,
      data: rows.map(row => row.observed_value),
      borderColor: '#147d85',
      backgroundColor: '#147d85',
      borderWidth: 2,
      pointRadius: 0,
      spanGaps: false,
      tension: 0,
    },
    {
      label: 'Detected sensor anomaly',
      data: rows.map(row =>
        row.sensor_alert
          ? row.observed_value
          : null,
      ),
      borderColor: '#d04444',
      backgroundColor: '#d04444',
      pointRadius: 4,
      showLine: false,
    },
  ]

  if (
    data.sensor.sensor_type === 'pressure' &&
    Number.isFinite(data.pressure_threshold_m)
  ) {
    datasets.push({
      label: 'Pressure screening threshold',
      data: rows.map(
        () => data.pressure_threshold_m,
      ),
      borderColor: '#d4a72c',
      borderDash: [6, 4],
      pointRadius: 0,
      borderWidth: 1.5,
    })
  }

  return (
    <div className="wi-chart">
      <Line
        aria-label="Historical sensor observation chart"
        role="img"
        data={{
          labels: rows.map(row =>
            timeLabel(row.observed_at)
          ),
          datasets,
        }}
        options={{
          ...baseOptions,
          interaction: {
            mode: 'index',
            intersect: false,
          },
          scales: {
            x: {
              title: {
                display: true,
                text: 'Observation time (UTC)',
              },
              ticks: {
                maxTicksLimit: 12,
              },
            },
            y: {
              title: {
                display: true,
                text: data.sensor.unit,
              },
            },
          },
        }}
      />
    </div>
  )
}

export function ZoneTimelineChart({ data }) {
  if (!data?.rows?.length) {
    return <p>No zone observations available.</p>
  }

  return (
    <div className="wi-chart">
      <Line
        aria-label="Zone pressure screening chart"
        role="img"
        data={{
          labels: data.rows.map(row =>
            timeLabel(row.observed_at)
          ),
          datasets: [
            {
              label: 'Screened low-pressure readings',
              data: data.rows.map(
                row => row.screened_low_count,
              ),
              borderColor: '#d04444',
              pointRadius: 0,
              borderWidth: 2,
            },
            {
              label: 'Uncertain low-pressure readings',
              data: data.rows.map(
                row => row.uncertain_low_count,
              ),
              borderColor: '#d4a72c',
              pointRadius: 0,
              borderWidth: 2,
            },
          ],
        }}
        options={{
          ...baseOptions,
          scales: {
            x: {
              ticks: { maxTicksLimit: 12 },
            },
            y: {
              beginAtZero: true,
              ticks: { precision: 0 },
            },
          },
        }}
      />
    </div>
  )
}

export function PipelineCategoryChart({ categories }) {
  return (
    <div className="wi-chart">
      <Doughnut
        aria-label="Pipeline maintenance classifications"
        role="img"
        data={{
          labels: categories.map(row =>
            MAINTENANCE_CATEGORIES[
              row.maintenance_category
            ]
          ),
          datasets: [{
            data: categories.map(
              row => row.pipe_count,
            ),
            backgroundColor: categories.map(row =>
              CATEGORY_COLORS[
                row.maintenance_category
              ]
            ),
            borderWidth: 1,
          }],
        }}
        options={{
          ...baseOptions,
          cutout: '65%',
        }}
      />
    </div>
  )
}

export function PipelineZoneChart({ zones }) {
  const zoneIds = [
    ...new Set(zones.map(row => row.zone_id)),
  ]

  return (
    <div className="wi-chart">
      <Bar
        aria-label="Pipeline classifications by zone"
        role="img"
        data={{
          labels: zoneIds.map(
            id => id ? `Zone ${id}` : 'Unassigned',
          ),
          datasets: Object.entries(
            MAINTENANCE_CATEGORIES,
          ).map(([category, label]) => ({
            label,
            backgroundColor: CATEGORY_COLORS[category],
            data: zoneIds.map(zoneId =>
              zones.filter(row =>
                row.zone_id === zoneId &&
                row.maintenance_category === category
              ).reduce(
                (sum, row) => sum + row.pipe_count,
                0,
              )
            ),
          })),
        }}
        options={{
          ...baseOptions,
          scales: {
            x: { stacked: true },
            y: {
              stacked: true,
              beginAtZero: true,
              ticks: { precision: 0 },
            },
          },
        }}
      />
    </div>
  )
}
