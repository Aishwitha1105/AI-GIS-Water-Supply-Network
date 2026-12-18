
import { useState } from 'react'

export default function DistrictSelector({
  districts,
  selectedDistrict,
  onSelectDistrict,
}) {
  const [search, setSearch] = useState('')
  const [expanded, setExpanded] = useState(false)

  const query = search.trim().toLowerCase()

  const filteredDistricts = districts.filter(
    district =>
      district.district_name
        .toLowerCase()
        .includes(query),
  )

  function selectDistrict(name) {
    onSelectDistrict(name)
    setSearch('')
    setExpanded(false)
  }

  function handleSubmit(event) {
    event.preventDefault()

    const exactMatch = filteredDistricts.find(
      district =>
        district.district_name.toLowerCase() === query,
    )

    if (exactMatch) {
      selectDistrict(exactMatch.district_name)
    } else if (filteredDistricts.length === 1) {
      selectDistrict(
        filteredDistricts[0].district_name,
      )
    } else {
      setExpanded(true)
    }
  }

  return (
    <section className="rg-panel">
      <div className="rg-section-heading">
        <div>
          <h3>Find a district</h3>
          <p>
            Search and locate a Telangana district
            on the geographical map.
          </p>
        </div>
      </div>

      <form
        className="rg-search-form"
        onSubmit={handleSubmit}
      >
        <label
          className="rg-field"
          htmlFor="rg-district-search"
        >
          District name

          <input
            id="rg-district-search"
            type="search"
            value={
              expanded
                ? search
                : selectedDistrict || ''
            }
            placeholder="Search Hyderabad, Warangal..."
            maxLength={100}
            autoComplete="off"
            aria-expanded={expanded}
            aria-controls="rg-district-results"
            onFocus={() => {
              setSearch(selectedDistrict || '')
              setExpanded(true)
            }}
            onChange={event => {
              setSearch(event.target.value)
              setExpanded(true)
            }}
            onKeyDown={event => {
              if (event.key === 'Escape') {
                setExpanded(false)
              }
            }}
          />
        </label>

        <button
          type="submit"
          className="rg-button"
        >
          Search
        </button>
      </form>

      {expanded && (
        <div
          id="rg-district-results"
          className="rg-search-results"
        >
          {filteredDistricts.length === 0 ? (
            <p className="rg-search-empty" role="status">
              No matching districts found.
            </p>
          ) : (
            filteredDistricts.map(district => (
              <button
                key={district.district_name}
                type="button"
                className="rg-search-result"
                onClick={() =>
                  selectDistrict(district.district_name)
                }
              >
                <strong>
                  {district.district_name}
                </strong>

                <span>
                  {district.has_boundary
                    ? 'Telangana, India'
                    : 'Boundary unavailable'}
                </span>
              </button>
            ))
          )}
        </div>
      )}

      {selectedDistrict && (
        <div className="rg-selected-location">
          <p>
            Selected district:
            {' '}
            <strong>{selectedDistrict}</strong>
          </p>

          <button
            type="button"
            className="rg-button"
            onClick={() => {
              setSearch('')
              setExpanded(false)
              onSelectDistrict(null)
            }}
          >
            Clear
          </button>
        </div>
      )}
    </section>
  )
}
