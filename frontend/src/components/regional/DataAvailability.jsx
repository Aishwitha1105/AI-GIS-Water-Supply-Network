
import {
  DATASET_LABELS,
} from '../../features/regional/regionalConfig.js'

const MODE_LABELS = Object.freeze({
  HISTORICAL_OBSERVATIONS:
    'Historical observations',

  PREPARED_HISTORICAL_DATA:
    'Prepared historical data',

  RETROSPECTIVE_FORECAST_EVALUATION:
    'Retrospective forecast evaluation',
})

export default function DataAvailability({
  datasets,
}) {
  return (
    <section className="rg-panel">
      <div className="rg-section-heading">
        <div>
          <h3>Dataset availability</h3>
          <p>Historical coverage and analytical data sources</p>
        </div>
      </div>

      <div className="rg-table-scroll">
        <table className="rg-table">
          <thead>
            <tr>
              <th scope="col">Dataset</th>
              <th scope="col">Records</th>
              <th scope="col">Coverage</th>
              <th scope="col">Status</th>
            </tr>
          </thead>

          <tbody>
            {datasets.map(dataset => (
              <tr key={dataset.dataset}>
                <td>
                  <strong>
                    {DATASET_LABELS[dataset.dataset]
                      || dataset.dataset}
                  </strong>

                  <small>
                    {MODE_LABELS[dataset.data_mode]
                      || dataset.data_mode}
                  </small>
                </td>

                <td>
                  {dataset.record_count.toLocaleString('en-IN')}
                </td>

                <td>
                  {dataset.available ? (
                    <>
                      {dataset.start_date}
                      {' to '}
                      {dataset.end_date}
                    </>
                  ) : 'Unavailable'}
                </td>

                <td>
                  <span
                    className={
                      dataset.available
                        ? 'rg-status-available'
                        : 'rg-status-missing'
                    }
                  >
                    {dataset.available
                      ? 'Available'
                      : 'No records'}
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <p className="rg-note">
        Date ranges indicate the earliest and latest
        available records. They do not establish
        continuous observation coverage.
      </p>
    </section>
  )
}
