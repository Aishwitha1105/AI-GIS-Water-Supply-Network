
import {
  formatNumber,
} from '../../features/intelligence/intelligenceFormatters.js'

export function Metric({ label, value, description }) {
  return (
    <article className="wi-metric">
      <span>{label}</span>

      <strong>{value}</strong>

      {description && (
        <small>{description}</small>
      )}
    </article>
  )
}

export function RequestState({ state }) {
  if (state.status === 'loading') {
    return (
      <div className="wi-message" role="status">
        Retrieving research data...
      </div>
    )
  }

  if (state.status === 'error') {
    return (
      <div className="wi-message wi-error" role="alert">
        <p>{state.error}</p>

        <button
          type="button"
          onClick={state.retry}
        >
          Retry
        </button>
      </div>
    )
  }

  return null
}

export function ResearchNotice({ type }) {
  return (
    <div className="wi-notice">
      <strong>
        {type === 'monitoring'
          ? 'Historical simulation replay'
          : 'Experimental pipeline assessment'}
      </strong>

      <p>
        {type === 'monitoring'
          ? 'Measurements and detected incidents originate from a synthetic water distribution network. They are not live telemetry or confirmed equipment failures.'
          : 'Pipeline classifications and inspection recommendations are experimental. AI scores are not calibrated failure probabilities.'}
      </p>

      <p>
        Engineering decisions require human review.
        No physical infrastructure is controlled.
      </p>
    </div>
  )
}

export function Pagination({
  page,
  onChange,
}) {
  if (!page || page.total === 0) {
    return null
  }

  return (
    <div className="wi-pagination">
      <span>
        {page.count === 0
          ? 'No records on this page'
          : `${page.offset + 1}–${page.offset + page.count}`}
        {' of '}
        {formatNumber(page.total, 0)}
      </span>

      <div>
        <button
          type="button"
          disabled={page.offset === 0}
          onClick={() =>
            onChange(
              Math.max(0, page.offset - page.limit),
            )
          }
        >
          Previous
        </button>

        <button
          type="button"
          disabled={!page.has_more}
          onClick={() =>
            onChange(page.offset + page.limit)
          }
        >
          Next
        </button>
      </div>
    </div>
  )
}
