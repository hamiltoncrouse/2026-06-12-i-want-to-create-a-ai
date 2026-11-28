import { X } from 'lucide-react'
import { useId, useState } from 'react'
import { genreGroups, genreLabel, type GenreGroup, type GenreOption } from './genreCatalog'
import { StealYourFace } from './StealYourFace'

type Props = {
  genres: GenreOption[]
  selected: readonly string[]
  allActive: boolean
  onClear: () => void
  onToggle: (file: string) => void
  disabled?: boolean
}

export function GenrePicker({ genres, selected, allActive, onClear, onToggle, disabled }: Props) {
  const optionsId = useId()
  const [browsing, setBrowsing] = useState<GenreGroup>()
  const groups = genreGroups.filter(({ id }) => genres.some(({ group }) => group === id))
  const active = groups.some(({ id }) => id === browsing)
    ? browsing
    : genres.find(({ file }) => selected.includes(file))?.group ?? groups[0]?.id

  return (
    <div className="genrePicker">
      <div className="genreGroups" role="group" aria-label="Genre families">
        <button
          type="button"
          className={allActive ? 'genreChip active' : 'genreChip'}
          aria-pressed={allActive}
          onClick={onClear}
          disabled={disabled}
        >
          All
        </button>
        {groups.map(({ id, label }) => {
          const selectedCount = genres.filter(({ file, group }) => group === id && selected.includes(file)).length
          return (
            <button
              key={id}
              type="button"
              className="genreGroup"
              aria-controls={optionsId}
              aria-pressed={id === active}
              onClick={() => setBrowsing(id)}
            >
              {label}
              {selectedCount > 0 && <span className="genreGroupCount">{selectedCount}</span>}
            </button>
          )
        })}
      </div>
      <div className="genreOptions" id={optionsId} role="group" aria-label="Genres">
        {genres.filter(({ group }) => group === active).map(({ file, label, count }) => {
          const isSelected = selected.includes(file)
          return (
            <button
              key={file}
              type="button"
              className={isSelected ? 'genreChip active' : 'genreChip'}
              aria-pressed={isSelected}
              onClick={() => onToggle(file)}
              disabled={disabled}
            >
              {file === 'grateful-dead-live.json' && (
                <span className="genreChipIcon" aria-hidden="true">
                  <StealYourFace size={20} className="genreStealie" />
                </span>
              )}
              {label}
              {count !== undefined && <small className="genreCount" aria-hidden="true">{count}</small>}
            </button>
          )
        })}
      </div>
      {selected.length > 0 && (
        <div className="genreSelections" role="group" aria-label="Selected genres">
          {selected.map((file) => {
            const label = genres.find((genre) => genre.file === file)?.label ?? genreLabel(file)
            return (
              <button
                key={file}
                type="button"
                aria-label={`Remove ${label}`}
                title={`Remove ${label}`}
                onClick={() => onToggle(file)}
                disabled={disabled}
              >
                {label} <X size={13} aria-hidden="true" />
              </button>
            )
          })}
        </div>
      )}
    </div>
  )
}
