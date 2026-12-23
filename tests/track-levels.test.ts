import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test, type TestContext } from 'node:test'
import { MPEGDecoder } from 'mpg123-decoder'
import { parseManifestTracks } from '../api/library.js'
import { measureLoudness } from '../lib/broadcast-dsp.js'
import { measureTrackLevel, trackLevel } from '../src/trackLevels.ts'
import type { Track } from '../src/types.ts'

const url = 'https://example.org/library/manifest.json'
const signal = new AbortController().signal
const track: Track = { id: '1', title: 'Speech', artist: 'Host', source: 'folder', url: '/test.mp3' }

function replace(t: TestContext, target: object, key: string, value: unknown) {
  const old = Object.getOwnPropertyDescriptor(target, key)
  Object.defineProperty(target, key, { value, configurable: true })
  t.after(() => {
    if (old) Object.defineProperty(target, key, old)
    else Reflect.deleteProperty(target, key)
  })
}

test('manifest LUFS wins over ReplayGain, honors mono, never boosts and needs no fetch', async t => {
  replace(t, globalThis, 'OfflineAudioContext', class {})
  const fetch = t.mock.method(globalThis, 'fetch', async () => new Response())
  const tracks = parseManifestTracks([
    { file: 'one.mp3', integratedLufs: '-8 LUFS', replayGainDb: 3 },
    { file: 'two.mp3', lufs: -11, channels: 1 },
    { file: 'three.mp3', REPLAYGAIN_TRACK_GAIN: '-10.00 dB' },
    { file: 'quiet.mp3', loudnessLufs: -24 },
  ], url)
  for (const item of tracks.slice(0, 3)) {
    assert.equal(trackLevel(item), 10 ** (-6 / 20))
    assert.equal(await measureTrackLevel(item, signal), trackLevel(item))
  }
  assert.equal(trackLevel(tracks[3]), 1)
  assert.equal(fetch.mock.callCount(), 0)
  const [invalid] = parseManifestTracks([{ file: 'bad.mp3', lufs: ' ', replayGainDb: -900 }], url)
  assert.equal(invalid.integratedLufs, undefined)
  assert.equal(invalid.replayGainDb, undefined)
  assert.equal(trackLevel(invalid), 1)
})

test('a short speech sample sets the cached level without changing the playback URL', async t => {
  const bytes = readFileSync(new URL('../public/audio/joegoldberg.mp3', import.meta.url))
  const decoder = new MPEGDecoder()
  await decoder.ready
  t.after(() => decoder.free())
  const { channelData, sampleRate } = decoder.decode(bytes)
  const speech = channelData[0].subarray(0, sampleRate * 5)
  const adjustment = 10 ** ((-11 - measureLoudness([speech], sampleRate)) / 20)
  const samples = speech.map(sample => sample * adjustment)
  replace(t, globalThis, 'OfflineAudioContext', class {
    async decodeAudioData() {
      return { numberOfChannels: 1, sampleRate, duration: 5, getChannelData: () => samples }
    }
  })
  const fetch = t.mock.method(globalThis, 'fetch', async () => new Response(bytes, { status: 206 }))
  assert.equal(trackLevel(track), 1)
  const level = await measureTrackLevel(track, signal)
  assert.ok(Math.abs(level - 10 ** (-6 / 20)) < 0.001)
  assert.equal(trackLevel(track), level)
  assert.equal(await measureTrackLevel(track, signal), level)
  assert.equal(fetch.mock.callCount(), 1)
  assert.equal(fetch.mock.calls[0].arguments[0], '/test.mp3')
  assert.equal(fetch.mock.calls[0].arguments[1].headers.Range, 'bytes=0-524287')
})

test('skip remote probes on constrained connections and cancel ignored ranges before decode', async t => {
  let decoded = 0
  replace(t, globalThis, 'OfflineAudioContext', class {
    async decodeAudioData() { decoded++ }
  })
  const link = { saveData: true, effectiveType: '4g' }
  replace(t, navigator, 'connection', link)
  let cancelled = false
  const fetch = t.mock.method(globalThis, 'fetch', async () => new Response(
    new ReadableStream({ cancel() { cancelled = true } }), { status: 200 },
  ))
  const remote = { ...track, url: 'https://example.org/test.mp3' }
  assert.equal(await measureTrackLevel(remote, signal), 1)
  link.saveData = false
  link.effectiveType = '3g'
  assert.equal(await measureTrackLevel(remote, signal), 1)
  link.effectiveType = '4g'
  assert.equal(await measureTrackLevel(remote, AbortSignal.abort()), 1)
  assert.equal(fetch.mock.callCount(), 0)
  assert.equal(await measureTrackLevel(remote, signal), 1)
  assert.equal(fetch.mock.callCount(), 1)
  assert.equal(cancelled, true)
  assert.equal(decoded, 0)
})

test('local blobs remain measurable offline, and a cancelled result is discarded', async t => {
  const controller = new AbortController()
  replace(t, navigator, 'onLine', false)
  replace(t, globalThis, 'OfflineAudioContext', class {
    async decodeAudioData() { controller.abort() }
  })
  const fetch = t.mock.method(globalThis, 'fetch', async () => new Response('partial', { status: 206 }))
  const local: Track = { ...track, source: 'local', url: 'blob:local' }
  assert.equal(await measureTrackLevel(local, controller.signal), 1)
  assert.equal(controller.signal.aborted, true)
  assert.equal(await measureTrackLevel(local, signal), 1)
  assert.equal(fetch.mock.callCount(), 2)
})

test('CORS failures leave untagged tracks at unity and do not retry through a proxy', async t => {
  replace(t, globalThis, 'OfflineAudioContext', class {})
  const fetch = t.mock.method(globalThis, 'fetch', async () => { throw new TypeError('Failed to fetch') })
  const remote = { ...track, url: 'https://example.org/blocked.mp3' }
  assert.equal(await measureTrackLevel(remote, signal), 1)
  assert.equal(trackLevel(remote), 1)
  assert.equal(fetch.mock.callCount(), 1)
  assert.equal(fetch.mock.calls[0].arguments[0], remote.url)
})
