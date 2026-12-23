import { measureLoudness } from '../lib/broadcast-dsp.js'
import type { Track } from './types'

// A mono voice at -17 LUFS plays at about -14 LUFS over two speakers.
// Native media elements can attenuate but can't safely add gain above unity.
const target = (channels?: number) => channels === 1 ? -17 : -14
const measured = new Map<string, number>()
const gain = (db: number) => 10 ** (Math.max(-14, Math.min(0, db)) / 20)

function taggedLevel(track: Track) {
  if (typeof track.integratedLufs === 'number' && Number.isFinite(track.integratedLufs)) {
    return gain(target(track.channels) - track.integratedLufs)
  }
  if (typeof track.replayGainDb === 'number' && Number.isFinite(track.replayGainDb)) {
    // ReplayGain 2 uses a −18 LUFS reference.
    return gain(track.replayGainDb + (target(track.channels) + 18))
  }
}

export function trackLevel(track: Track) {
  return taggedLevel(track) ?? measured.get(track.url) ?? 1
}

function constrainedNetwork() {
  const link = (navigator as Navigator & {
    connection?: { saveData?: boolean; effectiveType?: string; downlink?: number }
  }).connection
  return navigator.onLine === false || link?.saveData ||
    (link?.effectiveType && link.effectiveType !== '4g') || (link?.downlink ?? Infinity) < 2
}

// A range request is optional. Never read through a whole remote file when
// the origin ignores Range or prevents analysis with CORS.
async function prefix(url: string, local: boolean, signal: AbortSignal) {
  const sampleBytes = 512 * 1024
  const limit = local ? 4 * sampleBytes : sampleBytes
  const response = await fetch(url, {
    headers: { Range: `bytes=0-${limit - 1}` },
    signal, credentials: 'omit', priority: 'low',
  })
  if (!response.body) return
  if ((response.status !== 206 && !(local && response.ok)) ||
      Number(response.headers.get('content-length')) > limit) {
    await response.body.cancel()
    return
  }
  const reader = response.body.getReader()
  // Lossless local files need more bytes for even a few seconds of PCM.
  const lossless = /wav|flac|aiff/i.test(response.headers.get('content-type') || '')
  const bytes = new Uint8Array(lossless ? limit : sampleBytes)
  let size = 0
  while (size < bytes.length) {
    const { done, value } = await reader.read()
    if (done) break
    const part = value.subarray(0, bytes.length - size)
    bytes.set(part, size)
    size += part.length
  }
  await reader.cancel()
  if (size) return size === bytes.length ? bytes.buffer : bytes.buffer.slice(0, size)
}

// Called during preparation, never awaited on the playback path. The sample
// estimates volume only. Keep the original element available for screen lock.
export async function measureTrackLevel(track: Track, signal: AbortSignal): Promise<number> {
  const known = taggedLevel(track) ?? measured.get(track.url)
  if (known !== undefined) return known
  const local = track.source === 'local' && track.url.startsWith('blob:')
  if (signal.aborted || typeof OfflineAudioContext === 'undefined') return 1
  if (!local && (track.source !== 'folder' || !/^(https?:\/\/|\/)/i.test(track.url) || constrainedNetwork())) return 1

  const controller = new AbortController()
  const abort = () => controller.abort()
  signal.addEventListener('abort', abort, { once: true })
  const timer = setTimeout(abort, 5000)
  try {
    const bytes = await prefix(track.url, local, controller.signal)
    if (!bytes || controller.signal.aborted) return 1
    const ctx = new OfflineAudioContext(2, 1, 44100)
    const audio = await ctx.decodeAudioData(bytes)
    if (controller.signal.aborted || audio.duration < 3 || audio.numberOfChannels > 2) return 1
    const channels = Array.from({ length: audio.numberOfChannels }, (_, i) =>
      audio.getChannelData(i).subarray(0, 35 * audio.sampleRate))
    const lufs = measureLoudness(channels, audio.sampleRate)
    if (!Number.isFinite(lufs)) return 1
    const level = gain(target(channels.length) - lufs)
    if (measured.size >= 256) measured.delete(measured.keys().next().value!)
    measured.set(track.url, level)
    return level
  } catch {
    // A partial file may be undecodable. Its ordinary stream still plays.
    return 1
  } finally {
    clearTimeout(timer)
    signal.removeEventListener('abort', abort)
  }
}
