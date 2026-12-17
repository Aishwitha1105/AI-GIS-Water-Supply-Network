
export default function StatCard({
  label,
  value = null,
  description = 'Awaiting data integration',
  icon: Icon,
  featured = false,
}) {
  const available =
    value !== null && value !== undefined

  return (
    <article
      className={
        featured
          ? 'ag-stat-card ag-stat-featured'
          : 'ag-stat-card'
      }
    >
      <div className="ag-stat-top">
        <span>{label}</span>

        {Icon && (
          <Icon size={21} aria-hidden="true" />
        )}
      </div>

      <strong className="ag-stat-value">
        {available ? value : '—'}
      </strong>

      <p className="ag-stat-description">
        {description}
      </p>
    </article>
  )
}
