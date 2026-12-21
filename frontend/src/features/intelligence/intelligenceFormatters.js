
export function formatNumber(value, digits = 2) {
  if (value === null || value === undefined) {
    return 'Unavailable'
  }

  if (
    typeof value !== 'number' ||
    !Number.isFinite(value)
  ) {
    return 'Unavailable'
  }

  return new Intl.NumberFormat('en-IN', {
    maximumFractionDigits: digits,
  }).format(value)
}

export function formatTimestamp(value) {
  if (!value || !Number.isFinite(Date.parse(value))) {
    return 'Unavailable'
  }

  return new Intl.DateTimeFormat('en-GB', {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: 'UTC',
  }).format(new Date(value)) + ' UTC'
}
