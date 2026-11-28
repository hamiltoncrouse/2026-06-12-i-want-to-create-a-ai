export const genreGroups = [
  { id: 'soul-oldies', label: 'Soul & Oldies' },
  { id: 'rock', label: 'Rock & Alternative' },
  { id: 'roots', label: 'Folk & Country' },
  { id: 'jazz', label: 'Jazz & Standards' },
  { id: 'specialty', label: 'Specialty' },
  { id: 'other', label: 'Other' },
] as const

export type GenreGroup = (typeof genreGroups)[number]['id']
export type GenreOption = { file: string; label: string; group: GenreGroup; count?: number }

export const bundledGenres: GenreOption[] = [
  { file: 'oldies.json', label: 'Oldies Mix', group: 'soul-oldies' },
  { file: 'disco.json', label: 'Disco', group: 'soul-oldies' },
  { file: 'rock.json', label: 'Rock', group: 'rock' },
  { file: 'hard-rock.json', label: 'Hard Rock', group: 'rock' },
  { file: 'prog-rock.json', label: 'Prog Rock', group: 'rock' },
  { file: 'punk-newwave.json', label: 'Punk / New Wave Mix', group: 'rock' },
  { file: 'folk.json', label: 'Folk', group: 'roots' },
  { file: 'country.json', label: 'Country', group: 'roots' },
  { file: 'jazz.json', label: 'Jazz', group: 'jazz' },
  { file: 'standards.json', label: 'Great American Songbook', group: 'jazz' },
  { file: 'musicals.json', label: 'Musicals', group: 'specialty' },
  { file: 'grateful-dead-live.json', label: 'Grateful Dead Live', group: 'specialty' },
  { file: 'humorous-novelty.json', label: 'Novelty', group: 'specialty' },
]

const validGroup = new Set<string>(genreGroups.map((group) => group.id))
const isGenreFile = (file: unknown): file is string =>
  typeof file === 'string' && /^[a-z0-9]+(?:-[a-z0-9]+)*\.json$/.test(file) &&
  !['manifest.json', 'index.json', 'genre-index.json', 'playlists.json'].includes(file)

export function genreLabel(file: string) {
  return bundledGenres.find((entry) => entry.file === file)?.label ?? file
    .replace(/\.json$/i, '')
    .split(/[-_]/)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ')
}

export function genreOptions(index: unknown, legacy: unknown, playlists: readonly string[]): GenreOption[] {
  const playlistFiles = new Set(playlists)
  const options = new Map(bundledGenres.map((genre) => [genre.file, genre]))
  const catalog = index && typeof index === 'object' ? index as { version?: number; genres?: unknown } : {}
  if (catalog.version === 1 && Array.isArray(catalog.genres)) {
    for (const raw of catalog.genres as unknown[]) {
      if (!raw || typeof raw !== 'object') continue
      const { file, label, group, count } = raw as Partial<GenreOption>
      if (!isGenreFile(file) || playlistFiles.has(file) || typeof label !== 'string' ||
          !label.trim() || label.length > 42 || !group || !validGroup.has(group) ||
          typeof count !== 'number' || !Number.isInteger(count) || count < 1) continue
      options.set(file, { file, label: label.trim(), group, count })
    }
  }
  if (legacy && typeof legacy === 'object' && !Array.isArray(legacy)) {
    for (const [file, count] of Object.entries(legacy)) {
      if (!isGenreFile(file) || playlistFiles.has(file) || options.has(file) ||
          typeof count !== 'number' || !Number.isInteger(count) || count < 1) continue
      options.set(file, { file, label: genreLabel(file), group: 'other', count })
    }
  }
  return [...options.values()].filter(({ file }) => !playlistFiles.has(file))
}

export function mergeGenreTracks<T extends { url: string }>(lists: readonly (readonly T[])[]): T[] {
  const seen = new Set<string>()
  return lists.flatMap((tracks) => tracks.filter((track) => {
    if (seen.has(track.url)) return false
    seen.add(track.url)
    return true
  }))
}
