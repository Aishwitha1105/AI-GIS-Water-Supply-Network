
import './AuthLayout.css'

function WaterMark() {
  return (
    <svg
      viewBox="0 0 48 48"
      width="34"
      height="34"
      fill="none"
      aria-hidden="true"
      focusable="false"
    >
      <path
        d="M24 5C19 13 10 22 10 30a14 14 0 0 0 28 0C38 22 29 13 24 5Z"
        stroke="currentColor"
        strokeWidth="2.4"
        strokeLinejoin="round"
      />

      <path
        d="M17 30c0 4 3 7 7 7"
        stroke="currentColor"
        strokeWidth="2.4"
        strokeLinecap="round"
      />
    </svg>
  )
}

function GlassBackground() {
  return (
    <div
      className="auth-background"
      aria-hidden="true"
    >
      <div className="auth-blob auth-blob-one" />
      <div className="auth-blob auth-blob-two" />
      <div className="auth-blob auth-blob-three" />

      <div className="auth-orb auth-orb-one" />
      <div className="auth-orb auth-orb-two" />
      <div className="auth-orb auth-orb-three" />
      <div className="auth-orb auth-orb-four" />
      <div className="auth-orb auth-orb-five" />

      <div className="auth-ring auth-ring-one" />
      <div className="auth-ring auth-ring-two" />
    </div>
  )
}

export default function AuthLayout({
  title,
  description,
  children,
  footer,
}) {
  return (
    <div className="auth-layout">
      <GlassBackground />

      <main className="auth-main">
        <section
          className="auth-card"
          aria-labelledby="auth-page-title"
        >
          <header className="auth-brand-content">
            <div className="auth-brand-mark">
              <WaterMark />
            </div>

            <p className="auth-brand-name">
              AI-Enabled GIS
            </p>

            <p className="auth-project-title">
              AI-Enabled GIS for Water Supply Network
              Mapping and Monitoring
            </p>

            <p className="auth-brand-eyebrow">
              Map. Monitor. Predict.
            </p>
          </header>

          <header className="auth-card-header">
            <h1
              className="auth-card-title"
              id="auth-page-title"
            >
              {title}
            </h1>

            {description && (
              <p className="auth-card-description">
                {description}
              </p>
            )}
          </header>

          <div className="auth-card-body">
            {children}
          </div>

          {footer && (
            <div className="auth-card-footer">
              {footer}
            </div>
          )}
        </section>
      </main>
    </div>
  )
}
