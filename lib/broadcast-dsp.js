// PCM only. The same loudness meter runs here on the server and on sampled
// track audio in the browser. No AudioContext or playback clock is required.
const amplitude = db => 10 ** (db / 20)

// Bilinear biquads. Keep the state in doubles even for Float32 PCM.
function filter(samples, rate, type, hz, db = 0, q = Math.SQRT1_2, reverse = false) {
  const k = Math.tan(Math.PI * Math.min(hz / rate, 0.45))
  const k2 = k * k
  const g = amplitude(db)
  const width = k / q / (type === 'peak' ? Math.sqrt(g) : 1)
  const scale = 1 + width + k2
  const a1 = 2 * (k2 - 1) / scale
  const a2 = (1 - width + k2) / scale
  let b0, b1, b2
  if (type === 'lowpass') {
    b0 = b2 = k2 / scale
    b1 = 2 * b0
  } else if (type === 'highpass' || type === 'rlb') {
    // The RLB stage of K-weighting specifies an unscaled numerator.
    b0 = b2 = type === 'rlb' ? 1 : 1 / scale
    b1 = -2 * b0
  } else {
    const high = type === 'highshelf' ? g : 1
    const low = type === 'lowshelf' ? g : 1
    const mid = type === 'peak' ? g : g ** 0.4996667741545416
    b0 = (high + width * mid + low * k2) / scale
    b1 = 2 * (low * k2 - high) / scale
    b2 = (high - width * mid + low * k2) / scale
  }
  let z1 = 0, z2 = 0
  const step = reverse ? -1 : 1
  for (let i = reverse ? samples.length - 1 : 0; i >= 0 && i < samples.length; i += step) {
    const x = samples[i]
    const y = b0 * x + z1
    z1 = b1 * x - a1 * y + z2
    z2 = b2 * x - a2 * y
    samples[i] = y
  }
}

function gatedMean(blocks, gate) {
  let sum = 0, count = 0
  for (const power of blocks) {
    if (power > gate) {
      sum += power
      count++
    }
  }
  return count ? sum / count : 0
}

// BS.1770 integrated LUFS for mono or stereo. Sum channel energies before
// gating so that playing a mono voice on both channels adds 3.01 LU.
export function measureLoudness(channels, sampleRate) {
  const length = channels[0]?.length
  if (!length) return -Infinity
  if (!Number.isFinite(sampleRate) || sampleRate < 8000 || channels.some(c => c.length !== length)) {
    throw new RangeError('Expected equal-length PCM channels at 8 kHz or higher')
  }
  const hop = Math.round(sampleRate / 10)
  const window = Math.min(length, 4 * hop)
  const blocks = new Float64Array(1 + Math.floor((length - window) / hop))
  const weighted = new Float32Array(length)
  for (const channel of channels) {
    weighted.set(channel)
    filter(weighted, sampleRate, 'highshelf', 1681.974450955533, 3.999843853973347, 0.7071752369554196)
    filter(weighted, sampleRate, 'rlb', 38.13547087602444, 0, 0.5003270373238773)
    // 400 ms windows with 75% overlap. A short interjection gets one window.
    let sum = 0
    for (let i = 0; i < window; i++) sum += weighted[i] ** 2
    blocks[0] += sum / window
    for (let b = 1; b < blocks.length; b++) {
      const end = b * hop
      for (let i = end - hop; i < end; i++) sum += weighted[i + window] ** 2 - weighted[i] ** 2
      blocks[b] += sum / window
    }
  }
  const absolute = 10 ** ((-70 + 0.691) / 10)
  const relative = gatedMean(blocks, absolute) / 10
  return -0.691 + 10 * Math.log10(gatedMean(blocks, Math.max(absolute, relative)))
}

function equalize(samples, rate, speaker) {
  if (speaker === 'caller') {
    filter(samples, rate, 'highpass', 320)
    filter(samples, rate, 'lowpass', 3200)
    filter(samples, rate, 'peak', 1800, 6, 1)
    return
  }
  const remote = speaker === 'reporter'
  const imaging = speaker === 'imaging'
  filter(samples, rate, 'highpass', remote ? 160 : 80)
  if (remote) filter(samples, rate, 'lowpass', 6500)
  else filter(samples, rate, 'lowshelf', 150, 3.5)
  filter(samples, rate, 'peak', 300, -2, 1)
  filter(samples, rate, 'peak', 2900, imaging ? 5 : remote ? 3 : 3.5, 0.9)
  if (!remote) filter(samples, rate, 'highshelf', 10500, imaging ? 3 : 1.8)
}

// Forward/backward crossover filters keep the bands phase-aligned. The
// complementary mid band makes the three add back to the original at unity.
function lowBand(samples, rate, hz) {
  const band = samples.slice()
  filter(band, rate, 'lowpass', hz)
  filter(band, rate, 'lowpass', hz, 0, Math.SQRT1_2, true)
  return band
}

function rmsDb(band, start, end) {
  let power = 0
  for (let i = start; i < end; i++) power += band[i] ** 2
  return 10 * Math.log10(1e-12 + power / (end - start))
}

function envelope(stepMs, attackMs, releaseMs) {
  const attack = 1 - Math.exp(-stepMs / attackMs)
  const release = 1 - Math.exp(-stepMs / releaseMs)
  let reduction = 0
  return target => {
    reduction += (target - reduction) * (target > reduction ? attack : release)
    return reduction
  }
}

function compress(samples, rate, speaker) {
  const bass = lowBand(samples, rate, 220)
  const mid = lowBand(samples, rate, 4600)
  const high = samples
  for (let i = 0; i < samples.length; i++) {
    high[i] -= mid[i]
    mid[i] -= bass[i]
  }
  const imaging = speaker === 'imaging'
  const depth = imaging ? 0.65 : speaker === 'dj' ? 0.55 : 0.4
  const lowComp = envelope(2, 10, 160)
  const midComp = envelope(2, 6, 115)
  const highComp = envelope(2, 4, 90)
  const deEss = envelope(2, 1, 45)
  const step = Math.round(rate * 0.002)
  let lowGain = 1, midGain = 1, highGain = 1
  for (let start = 0; start < samples.length; start += step) {
    const end = Math.min(samples.length, start + step)
    const lowDb = rmsDb(bass, start, end)
    const midDb = rmsDb(mid, start, end)
    const highDb = rmsDb(high, start, end)
    // Require both absolute and relative HF energy. Leave quiet consonants
    // and the air on voiced syllables alone, even with the brighter imaging EQ.
    const excess = highDb - Math.max(-34, midDb - 6)
    const sibilance = deEss(Math.max(0, Math.min(6, 0.6 * excess)))
    const lowNext = amplitude(-lowComp(depth * Math.max(0, lowDb + 27)))
    const midNext = amplitude(-midComp(depth * Math.max(0, midDb + 23)))
    const highNext = amplitude(-highComp(depth * Math.max(0, highDb + 32)) - sibilance)
    // Interpolate gains over each 2 ms block before gentle soft saturation.
    const n = end - start
    for (let i = start; i < end; i++) {
      const t = (i - start + 1) / n
      const x = bass[i] * (lowGain + t * (lowNext - lowGain))
        + mid[i] * (midGain + t * (midNext - midGain))
        + high[i] * (highGain + t * (highNext - highGain))
      samples[i] = Math.tanh(x * (imaging ? 2 : 1.6))
    }
    lowGain = lowNext
    midGain = midNext
    highGain = highNext
  }
}

// Look ahead by working backwards from the peaks, then release smoothly
// going forwards. Leave sample-peak headroom for MP3 encoding and playback.
function limit(samples, rate, gain) {
  const ceiling = amplitude(-2)
  const attack = Math.exp(-1 / (rate * 0.002))
  const release = Math.exp(-1 / (rate * 0.06))
  const attenuation = new Float32Array(samples.length)
  let reduction = 0
  for (let i = samples.length - 1; i >= 0; i--) {
    const peak = Math.abs(samples[i]) * gain
    reduction = Math.max(reduction * attack, peak > ceiling ? 1 - ceiling / peak : 0)
    attenuation[i] = reduction
  }
  reduction = 0
  for (let i = 0; i < samples.length; i++) {
    reduction = Math.max(reduction * release, attenuation[i])
    samples[i] *= gain * (1 - reduction)
  }
}

// -17 LUFS mono corresponds to -14 LUFS when duplicated to stereo.
export function masterVoice(samples, sampleRate, speaker = 'dj') {
  const output = samples.slice()
  const input = measureLoudness([samples], sampleRate)
  if (!Number.isFinite(input)) return output
  // Establish a common operating level so the same compression thresholds
  // work across voice providers. Bound both boosts to avoid lifting room tone.
  const trim = Math.min(16, -22 - input)
  const gain = amplitude(trim)
  for (let i = 0; i < output.length; i++) output[i] *= gain
  equalize(output, sampleRate, speaker)
  compress(output, sampleRate, speaker)
  const loudness = measureLoudness([output], sampleRate)
  // Our 128 kbps LAME encode trims about 0.45 dB from spoken material.
  const preEncodeTarget = -17 + 0.45
  limit(output, sampleRate, amplitude(Math.min(10, preEncodeTarget - loudness)))
  return output
}
