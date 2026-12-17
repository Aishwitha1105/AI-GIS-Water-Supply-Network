
import { ArrowUpRight } from 'lucide-react'

export default function ModuleCard({
  title,
  description,
  icon: Icon,
  onClick,
  accent = false,
}) {
  return (
    <button
      type="button"
      className={
        accent
          ? 'ag-module-card ag-module-accent'
          : 'ag-module-card'
      }
      onClick={onClick}
    >
      <span className="ag-module-top">
        {Icon && (
          <Icon size={23} aria-hidden="true" />
        )}

        <ArrowUpRight
          size={17}
          aria-hidden="true"
        />
      </span>

      <strong>{title}</strong>

      <span className="ag-module-description">
        {description}
      </span>

      <span className="ag-module-status">
        Pending integration
      </span>
    </button>
  )
}
