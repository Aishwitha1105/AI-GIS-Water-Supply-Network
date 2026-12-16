
import './AuthForm.css'

function EmailIcon() {
  return (
    <svg
      width="20"
      height="20"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <rect
        x="3"
        y="5"
        width="18"
        height="14"
        rx="2"
      />

      <path d="m3 7 9 6 9-6" />
    </svg>
  )
}

export default function AuthTextField({
  id,
  name,
  label,
  value,
  onChange,
  error,
  hint,
  placeholder,
  autoComplete,
  inputMode,
  disabled = false,
  required = false,
}) {
  const errorId = `${id}-error`
  const hintId = `${id}-hint`

  const describedBy = [
    hint ? hintId : null,
    error ? errorId : null,
  ].filter(Boolean).join(' ') || undefined

  return (
    <div className="auth-field">
      <label
        className="auth-field-label"
        htmlFor={id}
      >
        {label}
      </label>

      <div className="auth-input-wrapper">
        {inputMode === 'email' && (
          <span className="auth-field-icon">
            <EmailIcon />
          </span>
        )}

        <input
          className={
            inputMode === 'email'
              ? 'auth-input auth-input-with-icon'
              : 'auth-input'
          }
          id={id}
          name={name}
          type="text"
          value={value}
          onChange={onChange}
          placeholder={placeholder}
          autoComplete={autoComplete}
          inputMode={inputMode}
          autoCapitalize="none"
          spellCheck={false}
          disabled={disabled}
          required={required}
          aria-invalid={Boolean(error)}
          aria-describedby={describedBy}
        />
      </div>

      {hint && (
        <p
          className="auth-field-hint"
          id={hintId}
        >
          {hint}
        </p>
      )}

      {error && (
        <p
          className="auth-field-error"
          id={errorId}
        >
          {error}
        </p>
      )}
    </div>
  )
}
