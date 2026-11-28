import assert from 'node:assert/strict'
import { test } from 'node:test'
import { bundledGenres, genreOptions, mergeGenreTracks } from '../src/genreCatalog.ts'

test('expanded genres retain legacy sources and keep playlists separate', () => {
  const jazz = { file: 'jazz.json', label: 'Jazz', group: 'jazz', count: 278 }
  const bossa = { file: 'bossa-brazil.json', label: 'Bossa Nova & Brazilian', group: 'jazz', count: 26 }
  const files = genreOptions({ version: 1, genres: [
    jazz,
    bossa,
    { ...bossa, file: 'chill.json' },
    { ...bossa, file: '../outside.json' },
    { ...bossa, file: 'funk.json', count: 0 },
    { ...bossa, file: 'dance.json', group: 'unknown' },
  ] }, { 'rockabilly.json': 12, 'discover.json': 100 }, ['chill.json', 'discover.json'])
  assert.deepEqual(files.find((option) => option.file === jazz.file), jazz)
  assert.deepEqual(files.find((option) => option.file === bossa.file), bossa)
  assert.deepEqual(files.at(-1), { file: 'rockabilly.json', label: 'Rockabilly', group: 'other', count: 12 })
  assert.equal(files.length, bundledGenres.length + 2)
})

test('a missing or unsupported category catalog keeps existing mixes', () => {
  assert.deepEqual(genreOptions(null, null, []), bundledGenres)
  assert.deepEqual(genreOptions({ version: 2, genres: [] }, [], []), bundledGenres)
})

test('overlapping categories keep one entry per audio URL and distinct recordings', () => {
  const first = { url: 'https://example.com/song.mp3', title: 'Song' }
  const live = { url: 'https://example.com/song-live.mp3', title: 'Song' }
  const third = { url: 'https://example.com/different.mp3', title: 'Different' }
  assert.deepEqual(mergeGenreTracks([[first, live], [], [{ ...first, title: 'Duplicate' }, third]]), [first, live, third])
})
