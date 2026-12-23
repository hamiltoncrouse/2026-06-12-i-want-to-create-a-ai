// The mastering service sends one RMS reading per 40 ms of the voice.
export function readEnvelope(header: string | null) {
  if (!header || header.length > 6000) return
  try {
    return Uint8Array.from(atob(header), c => c.charCodeAt(0))
  } catch {
    // Older responses and missing metadata still play at the normal duck.
    return
  }
}

export function speechLevel(levels: Uint8Array, time: number) {
  const frame = Math.floor(time * 25)
  // Look ahead 80 ms for the start of words. Hold 120 ms across consonants.
  let peak = 0
  for (let i = Math.max(0, frame - 3); i <= frame + 2 && i < levels.length; i++) {
    peak = Math.max(peak, levels[i])
  }
  return Math.min(1, peak / 150)
}

export function duckForSpeech(gain: number, level: number, elapsedMs: number) {
  const target = 0.44 - 0.25 * Math.sqrt(level)
  const response = target < gain ? 30 : 360
  return target + (gain - target) * Math.exp(-elapsedMs / response)
}
