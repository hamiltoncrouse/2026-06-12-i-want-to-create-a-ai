import { MPEGDecoder } from 'mpg123-decoder'
import { createMp3Encoder } from 'wasm-media-encoders'
import { masterVoice } from './broadcast-dsp.js'

// Reuse the embedded encoder on warm functions. Each configure() starts a
// fresh LAME session. There must be no await between configure and finalize.
let encoderReady
class UnsupportedSpeech extends Error {}

// Carry the level of the finished take alongside it. At 25 bytes/second
// the player can ride the music without decoding a second copy on the phone.
function speechEnvelope(samples, rate) {
  const frame = rate / 25
  const levels = Buffer.alloc(Math.ceil(samples.length / frame))
  for (let i = 0; i < levels.length; i++) {
    const start = i * frame
    const end = Math.min(start + frame, samples.length)
    let power = 0
    for (let j = start; j < end; j++) power += samples[j] * samples[j]
    levels[i] = Math.round(255 * Math.min(1, 4 * Math.sqrt(power / (end - start))))
  }
  return levels.toString('base64')
}

async function encodeTake(bytes, speaker) {
  const decoder = new MPEGDecoder()
  await decoder.ready
  let decoded
  try {
    decoded = decoder.decode(bytes)
  } finally {
    decoder.free()
  }
  const { channelData, samplesDecoded, sampleRate, errors } = decoded
  if (errors.length || ![22050, 24000, 32000, 44100, 48000].includes(sampleRate) ||
      samplesDecoded < sampleRate / 10 || samplesDecoded > sampleRate * 180) {
    throw new UnsupportedSpeech('Unsupported speech format')
  }
  const [mono, right] = channelData
  if (right) {
    for (let i = 0; i < mono.length; i++) mono[i] = (mono[i] + right[i]) / 2
  }
  const samples = masterVoice(mono, sampleRate, speaker)
  const encoder = await (encoderReady ??= createMp3Encoder())
  encoder.configure({ channels: 1, sampleRate, bitrate: 128 })
  const chunks = []
  for (let start = 0; start < samples.length; start += 8192) {
    // LAME reuses the output view on the next call.
    chunks.push(Buffer.from(encoder.encode([samples.subarray(start, start + 8192)])))
  }
  chunks.push(Buffer.from(encoder.finalize()))
  const audio = Buffer.concat(chunks)
  if (!audio.length) throw new Error('Empty speech encode')
  return { audio, envelope: speechEnvelope(samples, sampleRate) }
}

export async function broadcastTake(bytes, speaker) {
  if (bytes.length < 128 || bytes.length > 5_000_000) throw new RangeError('Invalid speech file')
  for (let attempt = 0; ; attempt++) {
    try {
      return await encodeTake(bytes, speaker)
    } catch (error) {
      if (error instanceof UnsupportedSpeech) throw error
      // Retry a transient codec failure once with the same provider bytes.
      // Never retain a rejected initialization promise on a warm function.
      encoderReady = undefined
      if (attempt) throw error
    }
  }
}
