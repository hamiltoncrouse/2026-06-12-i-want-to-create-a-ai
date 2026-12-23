import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { MPEGDecoder } from 'mpg123-decoder'
import { masterVoice, measureLoudness } from '../lib/broadcast-dsp.js'

const bytes = readFileSync(new URL('../public/audio/joegoldberg.mp3', import.meta.url))
const decoder = new MPEGDecoder()
await decoder.ready
const { channelData: [speech], sampleRate } = decoder.decode(bytes)
decoder.free()

// Reference from ffmpeg's ebur128 filter on the bundled mono recording.
test('K-weighted meter agrees with reference, gates silence and sums stereo power', () => {
  const mono = measureLoudness([speech], sampleRate)
  assert.ok(Math.abs(mono + 21.5) < 0.1)
  const stereo = measureLoudness([speech, speech], sampleRate)
  assert.ok(Math.abs(stereo - mono - 3.01) < 0.01)
  const padded = new Float32Array(speech.length * 3)
  padded.set(speech)
  assert.ok(Math.abs(measureLoudness([padded], sampleRate) - mono) < 0.1)
})

test('all mic profiles preserve timing, leave MP3 headroom and balance spoken levels', () => {
  const original = speech.slice()
  for (const speaker of ['dj', 'imaging', 'reporter', 'caller']) {
    const out = masterVoice(speech, sampleRate, speaker)
    assert.ok(out instanceof Float32Array)
    assert.equal(out.length, speech.length)
    assert.ok(out.every(x => Math.abs(x) <= 10 ** (-2 / 20) + 1e-6))
    assert.ok(Math.abs(measureLoudness([out], sampleRate) + 17) < 0.5)
  }
  assert.deepEqual(speech, original)
})

test('announcer is brighter than DJ and remote lines progressively roll off bass', () => {
  function tone(speaker) {
    const out = masterVoice(speech, sampleRate, speaker)
    let power = 0, differences = 0, bass = 0, sum = 0
    for (let i = 0; i < out.length; i++) {
      power += out[i] ** 2
      differences += (out[i] - (out[i - 1] ?? 0)) ** 2
      // A 30-sample moving average measures the low end of this 11 kHz clip.
      sum += out[i] - (out[i - 30] ?? 0)
      bass += (sum / 30) ** 2
    }
    return { brightness: differences / power, bass: bass / power }
  }
  const dj = tone('dj')
  const remote = tone('reporter')
  assert.ok(tone('imaging').brightness > dj.brightness)
  assert.ok(remote.bass < dj.bass)
  assert.ok(tone('caller').bass < remote.bass)
})

test('compression narrows a 12 dB delivery change without flattening both phrases', () => {
  const phrase = speech.slice(4 * sampleRate, 7 * sampleRate)
  const take = new Float32Array(2 * phrase.length)
  take.set(phrase)
  take.set(phrase.map(sample => sample * 0.25), phrase.length)
  const out = masterVoice(take, sampleRate, 'dj')
  const loud = measureLoudness([out.subarray(0, phrase.length)], sampleRate)
  const quiet = measureLoudness([out.subarray(phrase.length)], sampleRate)
  assert.ok(loud - quiet > 3 && loud - quiet < 10)
})

test('announcer leaves no delayed repeat after the line', () => {
  const take = new Float32Array(2 * sampleRate)
  take.set(speech.subarray(4 * sampleRate, 5 * sampleRate))
  const out = masterVoice(take, sampleRate, 'imaging')
  // Allow 100 ms for the EQ to settle. The old echo repeated at 170 ms.
  assert.ok(out.subarray(1.1 * sampleRate).every(x => Math.abs(x) < 1e-5))
})

test('silence stays silent, and very short spoken cues can be metered', () => {
  const silence = new Float32Array(sampleRate)
  assert.equal(measureLoudness([silence], sampleRate), -Infinity)
  assert.deepEqual(masterVoice(silence, sampleRate), silence)
  const cue = speech.slice(4 * sampleRate, 4.2 * sampleRate)
  assert.ok(Number.isFinite(measureLoudness([cue], sampleRate)))
  assert.equal(masterVoice(cue, sampleRate).length, cue.length)
})
