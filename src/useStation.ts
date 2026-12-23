import { spokenStationId } from '../lib/station-id.js'
import { completeTakes, playLockedBreak } from './lockedBreak'
import { duckForSpeech, readEnvelope, speechLevel } from './speechLevels'
import { measureTrackLevel, trackLevel } from './trackLevels'
import { openingBreak, prepareTransition, previousForBreak, readyBreak, recordTakes, waitForMusic } from './breakPreparation'
import { callSegments } from './callSegments'
import { createPaulShow, isPaulShow, queuedForBreak, slotKind, type Contest } from './paulShow'
import { createStationMemory, matchesBackgroundBreak, createDjProfileChangeDetector } from './stationMemory'
import type { BackgroundBreak } from './stationMemory'
import { useCallback, useEffect, useRef, useState } from 'react'
import {
  breakSfxCategory,
  demoTracks,
  djSpots,
  emptySteering,
  hasSteering,
  imagingVoice,
  pickCompanionVoice,
  scoreTrackForSteering,
  selectBreakKind,
  sfxCategories,
  shuffleTracks,
  spotBreakDue,
} from './data'
import type {
  BreakKind,
  BreakPlan,
  BreakSegment,
  BreakSpeaker,
  DjProfile,
  ListenerRequest,
  SessionSteering,
  StationContext,
  Track,
  UsageTip,
  VoiceName,
} from './types'

const silentAudioUrl =
  'data:audio/wav;base64,UklGRigAAABXQVZFZm10IBAAAAABAAEAESsAACJWAAACABAAZGF0YQQAAAAAAA=='

// The DJ speaks dry; the next song fades in under the final seconds of the
// talk-up, then swells to full volume when the voice ends.
const DUCK_LEVEL = 0.25
const SWELL_MS = 1500
// In lock mode, every Nth song gets a longer, song-aware break instead of a
// quick generic liner.
const BG_CUSTOM_EVERY = 3
const TALKUP_OVERLAP_S = 5
// Approximate spoken pace used to time the overlap when no voiced audio exists.
const SPOKEN_WORDS_PER_SECOND = 2.6
// Give slow networks the benefit of the doubt when probing tracks.
const PROBE_TIMEOUT_MS = 8000
// If the full break is still pending at a transition, use the short pre-voiced
// liner instead of a synthetic browser-speech fallback.
const BREAK_GRACE_MS = 900
// Transition beds are normalized to this peak, then trimmed so they sit just
// under the DJ instead of jumping out.
const SFX_TARGET_PEAK = 0.7
const SFX_TRIM = 0.6

export type StationMode = 'idle' | 'loading' | 'break' | 'song' | 'paused'

export type BreakEntry = BreakPlan & { id: number; at: string }

type VoiceFx = {
  voiceBus: GainNode
  dry: GainNode
  phone: GainNode
  echo: GainNode
  output: GainNode
  compressor: DynamicsCompressorNode
  presence: BiquadFilterNode
  air: BiquadFilterNode
}

// Find the first and last samples above a quiet threshold so we can trim dead
// air at the seam between two back-to-back produced assets (e.g. a phone ring
// running into a recorded voice) without clipping the actual sound.
function silenceBounds(buffer: AudioBuffer, threshold = 0.0045) {
  const channels: Float32Array[] = []
  for (let ch = 0; ch < buffer.numberOfChannels; ch++) channels.push(buffer.getChannelData(ch))
  const len = buffer.length
  let start = 0
  let end = len
  for (let i = 0; i < len; i++) {
    let loud = false
    for (const data of channels) {
      if (Math.abs(data[i]) > threshold) {
        loud = true
        break
      }
    }
    if (loud) {
      start = i
      break
    }
  }
  for (let i = len - 1; i >= start; i--) {
    let loud = false
    for (const data of channels) {
      if (Math.abs(data[i]) > threshold) {
        loud = true
        break
      }
    }
    if (loud) {
      end = i + 1
      break
    }
  }
  return { start, end }
}

// Gentle soft-clip curve for the voice bus: adds warmth/density (that
// "processed radio" thickness) without audible distortion at low drive.
function makeSaturationCurve(amount: number) {
  const samples = 1024
  const curve = new Float32Array(samples)
  const norm = Math.tanh(amount)
  for (let i = 0; i < samples; i++) {
    const x = (i * 2) / samples - 1
    curve[i] = Math.tanh(x * amount) / norm
  }
  return curve
}

function artworkDataUrl(color: string) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512"><rect width="512" height="512" fill="#0a0c11"/><circle cx="256" cy="256" r="200" fill="#15181f"/><circle cx="256" cy="256" r="74" fill="${color}"/><circle cx="256" cy="256" r="12" fill="#0a0c11"/></svg>`
  return `data:image/svg+xml,${encodeURIComponent(svg)}`
}

// OpenAI's TTS leaves a heavy pause at a comma, which sounds wrong in a
// trailing direct address ("Sure did, Rex." -> a long gap before the name).
// Drop just that comma so the name stays in the same breath. Only touches
// names that are spoken to the end of a clause, so it never mangles list or
// place commas mid-sentence.
function softenVocatives(text: string, names: string[]) {
  const escaped = names
    .map((name) => name.trim().split(/\s+/)[0])
    .filter(Boolean)
    .map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  if (!escaped.length) return text
  const re = new RegExp(`,(\\s+(?:${escaped.join('|')}))(\\s*[.!?]|\\s*$)`, 'g')
  return text.replace(re, '$1$2')
}

// US radio call signs (WICH, KSONO…) read as a word unless the letters are
// spaced out, which is ElevenLabs' recommended way to spell something letter by
// letter. Pull the call letters from the DJ's station name / call sign and
// space any jammed occurrence in the spoken text ("WICH" -> "W I C H").
// Never match ordinary English words case-insensitively. Sir Paul's WORD
// station ID is handled separately at the point of speech.
const SKIP_GENERIC_SPACING = new Set(['word', 'weird', 'kind', 'hard', 'wave'])

function callLetterTokens(dj: DjProfile) {
  const tokens = new Set<string>()
  const add = (raw: string) => {
    if (/^[KW][A-Za-z]{2,4}$/.test(raw) && !SKIP_GENERIC_SPACING.has(raw.toLowerCase())) {
      tokens.add(raw.toUpperCase())
    }
  }
  add((dj.stationName || '').trim().split(/\s+/)[0])
  add((dj.callsign || '').replace(/[^A-Za-z]/g, ''))
  return [...tokens]
}

function spaceCallLetters(text: string, tokens: string[]) {
  let out = text
  for (const token of tokens) {
    const spaced = token.split('').join(' ')
    out = out.replace(new RegExp(`\\b${token}\\b`, 'gi'), spaced)
  }
  return out
}

// Respell place names the TTS voice gets wrong. These are the local pronunciations
// (the Connecticut "Thames" rhymes with "names," and Norwich keeps its hard "w"),
// applied wherever the word appears — script, backstory, or the live news feed.
const PRONUNCIATION_FIXES: [RegExp, string][] = [
  [/\bThaymes\b/gi, 'Thaymz'],
  [/\bThames\b/gi, 'Thaymz'],
  [/\bNorwich\b/gi, 'Norwitch'],
]

function fixPronunciation(text: string) {
  let out = text
  for (const [pattern, replacement] of PRONUNCIATION_FIXES) out = out.replace(pattern, replacement)
  // "live" the adjective ("a live show", "recorded live") rhymes with "five".
  // Respell only in clearly adjectival spots so the voice stops using the verb
  // pronunciation ("live free or die"); the bare verb ("I live here") is left alone.
  out = out.replace(
    /\blive\b(?=\s+(?:show|shows|recording|recordings|version|versions|tape|tapes|set|sets|cut|cuts|album|albums|track|tracks|performance|performances|broadcast|jam|jams)\b)/gi,
    (m) => (m[0] === 'L' ? 'Lyve' : 'lyve'),
  )
  out = out.replace(/\b(recorded|playing|caught|heard|captured|performed)(\s+)live\b/gi, '$1$2lyve')
  return out
}

function trackBrief(track?: Track) {
  if (!track) return null
  return {
    id: track.id,
    title: track.title,
    artist: track.artist,
    album: track.album,
    year: track.year,
    genre: track.genre?.slice(0, 4),
    mood: track.mood?.slice(0, 4),
    energy: track.energy,
    tempo: track.tempo,
    durationSec: track.durationSec,
    facts: track.metadataConfidence === 'low' ? undefined : track.facts?.slice(0, 2),
    djNotes: track.djNotes,
    requestTags: track.requestTags?.slice(0, 8),
    dayparts: track.dayparts?.slice(0, 4),
    metadataConfidence: track.metadataConfidence,
    version: track.version,
    liveShow: track.liveShow,
  }
}

function isSparseMetadataTrack(track?: Track) {
  if (!track) return false
  return (
    track.metadataConfidence === 'low' ||
    !track.genre?.length ||
    !track.mood?.length ||
    (track.requestTags?.length || 0) <= 1
  )
}

function uniqueCandidates(candidates: { index: number; score: number }[]) {
  const seen = new Set<number>()
  return candidates.filter((candidate) => {
    if (seen.has(candidate.index)) return false
    seen.add(candidate.index)
    return true
  })
}

export function useStation(
  dj: DjProfile,
  context: StationContext,
  breakEvery: number,
  listenerRequests: ListenerRequest[] = [],
  onRequestsAired?: (ids: string[]) => void,
  steering: SessionSteering = emptySteering,
) {
  const [tracks, setTracks] = useState<Track[]>(demoTracks)
  const [currentIndex, setCurrentIndex] = useState(0)
  const [playCount, setPlayCount] = useState(0)
  const [breakSeq, setBreakSeq] = useState(0)
  const contestBusyRef = useRef(false)
  const [contest, setContest] = useState<Contest>()
  const paulShow = useRef(createPaulShow())
  const [mode, setMode] = useState<StationMode>('idle')
  const [status, setStatus] = useState('Ready to broadcast')
  const [nowScript, setNowScript] = useState('')
  const [bufferStatus, setBufferStatus] = useState('Next break not loaded')
  const [breakLog, setBreakLog] = useState<BreakEntry[]>([])
  const [progress, setProgress] = useState({ time: 0, duration: 0 })
  const [volume, setVolumeState] = useState(1)
  const [analyser, setAnalyser] = useState<AnalyserNode | null>(null)
  const [plannedNextIndex, setPlannedNextIndex] = useState<number | null>(null)

  const songRef = useRef<HTMLAudioElement | null>(null)
  const nextSongRef = useRef<HTMLAudioElement | null>(null)
  const stallRef = useRef({ time: 0, at: 0 })
  const singlePlayerRef = useRef(false)
  const queuedSkip = useRef<AbortController | null>(null)
  const breakRef = useRef<HTMLAudioElement | null>(null)
  const fxAudioRef = useRef<HTMLAudioElement | null>(null)
  const directAudioRef = useRef<HTMLAudioElement | null>(null)
  const envelopeRef = useRef<Uint8Array | undefined>(undefined)
  const sfxRef = useRef<HTMLAudioElement | null>(null)
  // A silent loop that runs for the whole on-air session. Phones freeze a
  // backgrounded page the instant no audio is playing — even the millisecond
  // gap of a track change can do it — and a frozen page can never restart
  // itself. This keeps the audio session alive through every transition.
  const keepAliveRef = useRef<HTMLAudioElement | null>(null)
  // Pre-recorded DJ liners (the host's own voice) used as background bridges:
  // while the screen is locked the live Web Audio break can't play, so we slip
  // one of these between songs instead. Keyed so we only regenerate per DJ.
  const bgLinersRef = useRef<string[]>([])
  const bgLinersKeyRef = useRef<string>('')
  // Every few songs in lock mode, play a longer break that actually talks about
  // the music. We pre-build it (script + voice -> a single blob) during the song
  // so it's ready to play through the song element when the track ends.
  const bgSongsRef = useRef(0)
  const bgCustomDueRef = useRef(false)
  const bgBreakRef = useRef<BackgroundBreak | null>(null)
  const bgGenRef = useRef(false)
  const sfxManifestRef = useRef<Record<string, string[]> | null>(null)
  const preparedSfx = useRef(new Map<string, string>())
  const stationClips = useRef(new Map<string, string>())
  const sfxRuntimeCacheRef = useRef<Map<string, Promise<string | null>>>(new Map())
  const sfxLimiterRef = useRef<DynamicsCompressorNode | null>(null)
  const sfxBufferCacheRef = useRef<Map<string, { buffer: AudioBuffer; gain: number } | null>>(
    new Map(),
  )
  const spotBufferCacheRef = useRef<Map<string, AudioBuffer | null>>(new Map())
  const audioCtxRef = useRef<AudioContext | null>(null)
  const analyserNodeRef = useRef<AnalyserNode | null>(null)
  const fxRef = useRef<VoiceFx | null>(null)
  const stopRef = useRef(false)
  // Bumped whenever the listener interrupts the show (pause, skip, picking a
  // track, loading a library). An in-flight break or transition compares its
  // captured value and quietly retires instead of racing the one that replaced it.
  const runRef = useRef(0)
  // Web Audio buffer sources (spots, transition beds) that pause() on the
  // <audio> elements cannot reach; tracked so an interruption silences them too.
  const activeSourcesRef = useRef<Set<AudioBufferSourceNode>>(new Set())
  const phaseRef = useRef<StationMode>('idle')
  const tracksRef = useRef(tracks)
  const djRef = useRef(dj)
  const contextRef = useRef(context)
  const listenerRequestsRef = useRef(listenerRequests)
  const onRequestsAiredRef = useRef(onRequestsAired)
  const steeringRef = useRef(steering)
  const indexRef = useRef(0)
  const countRef = useRef(0)
  const breakSeqRef = useRef(0)
  const songsSinceBreakRef = useRef(0)
  const breakEveryRef = useRef(breakEvery)
  const masterRef = useRef(1)
  const duckRef = useRef(1)
  const musicLevel = useRef(1)
  const musicUrl = useRef('')
  const measuring = useRef(new Map<string, AbortController>())
  const rampRef = useRef<number | null>(null)
  const rampTargetRef = useRef(1)
  const memoryStore = useRef(createStationMemory(() => window.localStorage))
  const djProfileChanged = useRef(createDjProfileChangeDetector())
  const recentScriptsRef = useRef<string[]>([])
  const showScriptsRef = useRef<string[]>([])
  const lockedBreakRef = useRef(false)
  const showNotesRef = useRef<string[]>([])
  const recentTrackIdsRef = useRef<string[]>([])
  const recentArtistsRef = useRef<string[]>([])
  const passPlayedRef = useRef<Set<string>>(new Set())
  const preloadRef = useRef<Map<string, Promise<BreakPlan>>>(new Map())
  // The log displays text only. Retire generated voice blobs when the
  // corresponding plan ages out, giving any active playback time to finish.
  const discardBreak = useCallback((key: string) => {
    const cached = preloadRef.current.get(key)
    preloadRef.current.delete(key)
    if (!cached) return
    void cached.then(plan => {
      for (const take of plan.segments ?? []) {
        const url = take.audioUrl
        if (take.speaker !== 'spot' && url?.startsWith('blob:')) {
          window.setTimeout(() => URL.revokeObjectURL(url), 180000)
        }
      }
    })
  }, [])
  const discardBreaks = useCallback(() => {
    for (const key of preloadRef.current.keys()) discardBreak(key)
  }, [discardBreak])
  const standbyLinerRef = useRef<Map<string, Promise<BreakPlan | null>>>(new Map())
  const goodTracksRef = useRef<Set<string>>(new Set())
  const badTracksRef = useRef<Set<string>>(new Set())
  const nextIndexPromiseRef = useRef<Promise<number> | null>(null)
  const cueVersionRef = useRef(0)
  const lastUsageTipBreakRef = useRef(-12)
  const lastUsageTipIdRef = useRef('')
  const chainRef = useRef<(index: number, count: number, previousIndex?: number) => Promise<void>>(
    async () => undefined,
  )

  useEffect(() => {
    tracksRef.current = tracks
  }, [tracks])

  useEffect(() => {
    if (djRef.current.id !== dj.id) showScriptsRef.current = []
    if (isPaulShow(djRef.current) !== isPaulShow(dj)) {
      paulShow.current = createPaulShow()
      setContest(undefined)
    }
    djRef.current = dj
    if (!djProfileChanged.current(dj)) return
    const saved = memoryStore.current.read(dj.id)
    recentScriptsRef.current = saved.recentScripts
    showNotesRef.current = saved.showNotes
    discardBreaks()
    if (bgBreakRef.current) URL.revokeObjectURL(bgBreakRef.current.url)
    bgBreakRef.current = null
  }, [dj, discardBreaks])

  useEffect(() => {
    contextRef.current = context
  }, [context])

  useEffect(() => {
    listenerRequestsRef.current = listenerRequests
  }, [listenerRequests])

  useEffect(() => {
    onRequestsAiredRef.current = onRequestsAired
  }, [onRequestsAired])

  useEffect(() => {
    steeringRef.current = steering
    discardBreaks()
    nextIndexPromiseRef.current = null
  }, [steering, discardBreaks])

  useEffect(() => {
    breakEveryRef.current = Math.max(1, breakEvery)
  }, [breakEvery])

  // Cached breaks were written for the old city; drop them so the next break
  // (including the warmed opener) reflects the new station context.
  useEffect(() => {
    discardBreaks()
  }, [context.city, discardBreaks])

  const selectUsageTip = useCallback((kind: BreakKind): UsageTip | undefined => {
    if (kind !== 'songTalk') return undefined
    const currentBreak = breakSeqRef.current
    if (currentBreak < 4 || currentBreak - lastUsageTipBreakRef.current < 8) return undefined
    const tips: UsageTip[] = [
      {
        id: 'request-line',
        feature: 'requestLine',
        text: 'The request line is open if you want to send one up to the booth.',
      },
      {
        id: 'steering',
        feature: 'steering',
        text: 'If you want the hour warmer, louder, or less of a style, steer the music and I will follow it.',
      },
      {
        id: 'custom-dj',
        feature: 'customDj',
        text: 'You can build your own host anytime, but I am keeping the chair warm.',
      },
    ]
    const preferred = !listenerRequestsRef.current.length
      ? tips[0]
      : hasSteering(steeringRef.current)
        ? tips[1]
        : tips[currentBreak % tips.length]
    if (preferred.id !== lastUsageTipIdRef.current) return preferred
    return tips.find((tip) => tip.id !== lastUsageTipIdRef.current)
  }, [])

  const getSongAudio = useCallback(() => {
    if (!songRef.current) {
      const audio = new Audio()
      audio.preload = 'auto'
      songRef.current = audio
    }
    return songRef.current
  }, [])

  // Never attach the mastered player to an AudioContext. A lock in the
  // middle of a sentence can suspend the graph even with the element playing.
  const getBreakAudio = useCallback((direct = false) => {
    const ref = direct ? directAudioRef : fxAudioRef
    if (!ref.current) {
      ref.current = new Audio()
      ref.current.preload = 'auto'
    }
    return ref.current
  }, [])

  const micLevel = useCallback(() => {
    const audio = breakRef.current
    const levels = envelopeRef.current
    if (audio && levels && !audio.paused) return speechLevel(levels, audio.currentTime)
  }, [])

  const applyVolumes = useCallback(() => {
    if (songRef.current) {
      const song = songRef.current
      song.volume = song.loop ? 0 : Math.min(1, Math.max(0, duckRef.current * musicLevel.current * masterRef.current))
    }
    if (breakRef.current && !breakRef.current.loop) {
      breakRef.current.volume = masterRef.current
    }
  }, [])

  // Never delay a handoff for level analysis. Keep only the current song
  // and its successor in flight, even after repeated skips.
  const prepareLevel = useCallback((track?: Track) => {
    if (!track || measuring.current.has(track.url)) return
    for (const [url, job] of measuring.current) {
      if (url !== musicUrl.current) {
        job.abort()
        measuring.current.delete(url)
      }
    }
    const job = new AbortController()
    measuring.current.set(track.url, job)
    void measureTrackLevel(track, job.signal).then(level => {
      if (!job.signal.aborted && musicUrl.current === track.url && musicLevel.current !== level) {
        musicLevel.current = level
        applyVolumes()
      }
    }).finally(() => {
      if (measuring.current.get(track.url) === job) measuring.current.delete(track.url)
    })
  }, [applyVolumes])

  const setVolume = useCallback(
    (value: number) => {
      masterRef.current = Math.min(1, Math.max(0, value))
      setVolumeState(masterRef.current)
      applyVolumes()
    },
    [applyVolumes],
  )

  // Stop everything audible and retire any in-flight break or transition.
  const interrupt = useCallback(() => {
    queuedSkip.current?.abort()
    queuedSkip.current = null
    runRef.current += 1
    if (lockedBreakRef.current && songRef.current) {
      const audio = songRef.current
      audio.onplaying = audio.onended = audio.onerror = null
      lockedBreakRef.current = false
    }
    if (rampRef.current) cancelAnimationFrame(rampRef.current)
    rampRef.current = null
    window.speechSynthesis?.cancel()
    sfxRef.current?.pause()
    fxAudioRef.current?.pause()
    directAudioRef.current?.pause()
    breakRef.current = null
    envelopeRef.current = undefined
    songRef.current?.pause()
    for (const source of activeSourcesRef.current) {
      try {
        source.stop()
      } catch {
        // Already finished.
      }
    }
    activeSourcesRef.current.clear()
  }, [])

  const rampDuck = useCallback(
    (target: number, ms: number) => {
      if (rampRef.current) cancelAnimationFrame(rampRef.current)
      rampRef.current = null
      rampTargetRef.current = target
      // Animation frames do not run with the screen off; jump straight to the
      // target so the song is not stuck quiet until the phone unlocks.
      if (document.hidden) {
        duckRef.current = target
        applyVolumes()
        return
      }
      const from = duckRef.current
      const startedAt = performance.now()
      const step = (now: number) => {
        const t = Math.min(1, (now - startedAt) / ms)
        duckRef.current = from + (target - from) * t
        applyVolumes()
        rampRef.current = t < 1 ? requestAnimationFrame(step) : null
      }
      rampRef.current = requestAnimationFrame(step)
    },
    [applyVolumes],
  )

  // Share the ramp slot so Skip, Pause, a listener recording, screen lock
  // and the final swell can each take over without leaving a second timer.
  const rideSpeech = useCallback(() => {
    if (!envelopeRef.current || document.hidden) return
    if (rampRef.current) cancelAnimationFrame(rampRef.current)
    rampTargetRef.current = DUCK_LEVEL
    let last = performance.now()
    const update = (now: number) => {
      const level = micLevel()
      if (level === undefined) {
        rampRef.current = null
        return
      }
      duckRef.current = duckForSpeech(duckRef.current, level, Math.max(0, now - last))
      last = now
      applyVolumes()
      rampRef.current = requestAnimationFrame(update)
    }
    rampRef.current = requestAnimationFrame(update)
  }, [applyVolumes, micLevel])

  // Pull the music way down while the listener records a call, so they can
  // talk over it and the mic isn't fighting the speakers. Restores only when
  // a song is playing (a break manages its own ducking).
  const setCallDucking = useCallback(
    (active: boolean) => {
      if (active) rampDuck(0.08, 300)
      else if (phaseRef.current === 'song') rampDuck(1, 700)
    },
    [rampDuck],
  )

  const ensureAudioGraph = useCallback(() => {
    // Route unmastered takes through Web Audio with a dry path, a phone-line path
    // (band-passed with a presence peak) for callers and remote reporters, and
    // a slap-echo path for station imaging. Voice audio is always a local
    // blob, so piping it through Web Audio is CORS-safe.
    try {
      if (!audioCtxRef.current) {
        const Ctor =
          window.AudioContext ||
          (window as typeof window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
        if (!Ctor) return
        const ctx = new Ctor()
        const source = ctx.createMediaElementSource(getBreakAudio())
        const node = ctx.createAnalyser()
        node.fftSize = 256
        node.smoothingTimeConstant = 0.8

        const voiceBus = ctx.createGain()
        voiceBus.gain.value = 1

        const dry = ctx.createGain()
        dry.gain.value = 1
        source.connect(dry)
        dry.connect(voiceBus)

        const phoneHp = ctx.createBiquadFilter()
        phoneHp.type = 'highpass'
        phoneHp.frequency.value = 320
        const phoneLp = ctx.createBiquadFilter()
        phoneLp.type = 'lowpass'
        phoneLp.frequency.value = 3200
        const phonePeak = ctx.createBiquadFilter()
        phonePeak.type = 'peaking'
        phonePeak.frequency.value = 1800
        phonePeak.gain.value = 7
        phonePeak.Q.value = 1
        const phone = ctx.createGain()
        phone.gain.value = 0
        source.connect(phoneHp)
        phoneHp.connect(phoneLp)
        phoneLp.connect(phonePeak)
        phonePeak.connect(phone)
        phone.connect(voiceBus)

        const echoDelay = ctx.createDelay(1)
        echoDelay.delayTime.value = 0.17
        const echoFeedback = ctx.createGain()
        echoFeedback.gain.value = 0.36
        const echo = ctx.createGain()
        echo.gain.value = 0
        source.connect(echoDelay)
        echoDelay.connect(echoFeedback)
        echoFeedback.connect(echoDelay)
        echoDelay.connect(echo)
        echo.connect(voiceBus)

        const voiceLowCut = ctx.createBiquadFilter()
        voiceLowCut.type = 'highpass'
        voiceLowCut.frequency.value = 80
        voiceLowCut.Q.value = 0.7

        // Proximity warmth: the close, full-chested low end of a radio voice.
        const warmth = ctx.createBiquadFilter()
        warmth.type = 'lowshelf'
        warmth.frequency.value = 150
        warmth.gain.value = 3.5

        const mudCut = ctx.createBiquadFilter()
        mudCut.type = 'peaking'
        mudCut.frequency.value = 300
        mudCut.gain.value = -2
        mudCut.Q.value = 1

        const presence = ctx.createBiquadFilter()
        presence.type = 'peaking'
        presence.frequency.value = 2900
        presence.gain.value = 3
        presence.Q.value = 0.9

        // De-esser: tame the sibilance/harshness that makes TTS sound brittle.
        const deEss = ctx.createBiquadFilter()
        deEss.type = 'peaking'
        deEss.frequency.value = 6500
        deEss.gain.value = -3
        deEss.Q.value = 2.2

        const air = ctx.createBiquadFilter()
        air.type = 'highshelf'
        air.frequency.value = 10500
        air.gain.value = 2

        // Subtle harmonic saturation for that dense, "produced" radio thickness.
        const saturator = ctx.createWaveShaper()
        saturator.curve = makeSaturationCurve(1.6)
        saturator.oversample = '2x'

        const compressor = ctx.createDynamicsCompressor()
        compressor.threshold.value = -26
        compressor.knee.value = 16
        compressor.ratio.value = 6
        compressor.attack.value = 0.005
        compressor.release.value = 0.18

        const limiter = ctx.createDynamicsCompressor()
        limiter.threshold.value = -4
        limiter.knee.value = 0
        limiter.ratio.value = 18
        limiter.attack.value = 0.002
        limiter.release.value = 0.08

        const output = ctx.createGain()
        output.gain.value = 1

        voiceBus.connect(voiceLowCut)
        voiceLowCut.connect(warmth)
        warmth.connect(mudCut)
        mudCut.connect(presence)
        presence.connect(deEss)
        deEss.connect(air)
        air.connect(saturator)
        saturator.connect(compressor)
        compressor.connect(limiter)
        limiter.connect(output)
        output.connect(node)

        // Sound effects get their own brickwall limiter so a hot bed can never
        // overshoot the DJ; per-bed normalization happens before this node.
        const sfxLimiter = ctx.createDynamicsCompressor()
        sfxLimiter.threshold.value = -3
        sfxLimiter.knee.value = 0
        sfxLimiter.ratio.value = 20
        sfxLimiter.attack.value = 0.002
        sfxLimiter.release.value = 0.12
        sfxLimiter.connect(node)
        sfxLimiterRef.current = sfxLimiter

        node.connect(ctx.destination)
        audioCtxRef.current = ctx
        analyserNodeRef.current = node
        fxRef.current = { voiceBus, dry, phone, echo, output, compressor, presence, air }
        setAnalyser(node)
      }
      audioCtxRef.current.resume().catch(() => undefined)
    } catch {
      // The visualizer and voice effects fall back gracefully.
    }
  }, [getBreakAudio])

  const setVoiceEffect = useCallback((speaker: BreakSpeaker) => {
    const fx = fxRef.current
    if (!fx) return
    if (speaker === 'caller') {
      fx.dry.gain.value = 0
      fx.phone.gain.value = 1.25
      fx.echo.gain.value = 0
      fx.output.gain.value = 0.95
      fx.presence.gain.value = 2.5
      fx.air.gain.value = 0.5
      fx.compressor.threshold.value = -22
      fx.compressor.ratio.value = 4.5
    } else if (speaker === 'reporter') {
      // A lighter "remote line" blend for field reports.
      fx.dry.gain.value = 0.35
      fx.phone.gain.value = 1.1
      fx.echo.gain.value = 0
      fx.output.gain.value = 0.96
      fx.presence.gain.value = 3
      fx.air.gain.value = 1.2
      fx.compressor.threshold.value = -24
      fx.compressor.ratio.value = 5
    } else if (speaker === 'imaging') {
      fx.dry.gain.value = 1.05
      fx.phone.gain.value = 0
      fx.echo.gain.value = djRef.current.id === 'sir-paul' ? 0 : 0.5
      fx.output.gain.value = 1
      fx.presence.gain.value = 5
      fx.air.gain.value = 3
      fx.compressor.threshold.value = -30
      fx.compressor.ratio.value = 8
    } else if (speaker === 'spot') {
      // Pre-recorded assets (phone ring, guest recording): play clean and
      // natural with only gentle leveling, no presence/air hyping. Lifted ~20%
      // so the vintage recording sits up with the DJ instead of feeling quiet.
      fx.dry.gain.value = 1
      fx.phone.gain.value = 0
      fx.echo.gain.value = 0
      fx.output.gain.value = 1.18
      fx.presence.gain.value = 1.5
      fx.air.gain.value = 0.5
      fx.compressor.threshold.value = -24
      fx.compressor.ratio.value = 4
    } else {
      fx.dry.gain.value = 1
      fx.phone.gain.value = 0
      fx.echo.gain.value = 0
      fx.output.gain.value = 0.98
      fx.presence.gain.value = 3.5
      fx.air.gain.value = 1.8
      fx.compressor.threshold.value = -25
      fx.compressor.ratio.value = 5.5
    }
  }, [])

  // Transition beds are pre-generated into public/sfx/ and listed in a
  // manifest. Load it once; if it is missing we fall back to runtime
  // generation, then to the synth stinger.
  const loadSfxManifest = useCallback(async () => {
    if (sfxManifestRef.current) return sfxManifestRef.current
    try {
      const response = await fetch('/sfx/manifest.json')
      // A missing manifest may 404 or (under the SPA dev server) return the
      // HTML shell; only parse a real JSON document.
      const isJson = response.ok && response.headers.get('content-type')?.includes('json')
      sfxManifestRef.current = isJson ? ((await response.json()) as Record<string, string[]>) : {}
    } catch {
      sfxManifestRef.current = {}
    }
    return sfxManifestRef.current
  }, [])

  // Fallback only: generate one bed on demand if no pre-generated pool exists.
  const getRuntimeSfx = useCallback((category: string) => {
    const config = sfxCategories[category]
    if (!config) return Promise.resolve(null)
    const cached = sfxRuntimeCacheRef.current.get(category)
    if (cached) return cached
    const promise = (async (): Promise<string | null> => {
      const response = await fetch('/api/sfx', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ prompt: config.prompts[0], durationSeconds: config.durationSeconds }),
      })
      if (!response.ok || !response.headers.get('content-type')?.includes('audio')) return null
      return URL.createObjectURL(await response.blob())
    })().catch(() => null)
    sfxRuntimeCacheRef.current.set(category, promise)
    return promise
  }, [])

  // Decode a bed once and measure its peak so we can normalize every effect to
  // the same level — ElevenLabs renders vary a lot in loudness.
  const loadSfxBuffer = useCallback(async (url: string) => {
    const ctx = audioCtxRef.current
    if (!ctx) return null
    const cached = sfxBufferCacheRef.current.get(url)
    if (cached !== undefined) return cached
    try {
      const response = await fetch(url)
      if (!response.ok) {
        sfxBufferCacheRef.current.set(url, null)
        return null
      }
      const buffer = await ctx.decodeAudioData(await response.arrayBuffer())
      let peak = 0
      for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
        const data = buffer.getChannelData(ch)
        for (let i = 0; i < data.length; i++) {
          const value = Math.abs(data[i])
          if (value > peak) peak = value
        }
      }
      // Bring each bed to a common target peak; cap the boost so near-silent
      // files don't explode.
      const gain = peak > 0.0001 ? Math.min(SFX_TARGET_PEAK / peak, 4) : 1
      const entry = { buffer, gain }
      sfxBufferCacheRef.current.set(url, entry)
      return entry
    } catch {
      sfxBufferCacheRef.current.set(url, null)
      return null
    }
  }, [])

  const warmSfx = useCallback(async (kind: BreakKind) => {
    const category = breakSfxCategory[kind]
    if (!category || kind === 'caller' || kind === 'commercial') return
    const pool = (await loadSfxManifest())[category]
    if (!pool?.length) return
    const url = pool[Math.floor(Math.random() * pool.length)]
    if (await loadSfxBuffer(url)) preparedSfx.current.set(category, url)
  }, [loadSfxManifest, loadSfxBuffer])

  const playSfx = useCallback(
    async (category: string, cachedOnly: boolean, stale: () => boolean) => {
      const prepared = preparedSfx.current.get(category)
      if (cachedOnly && (!prepared || audioCtxRef.current?.state !== 'running')) return false
      const manifest = cachedOnly ? {} : await loadSfxManifest()
      const pool = manifest[category]
      // Prefer a random bed from the pre-generated pool; else generate once.
      const url = cachedOnly ? prepared : pool?.length
        ? pool[Math.floor(Math.random() * pool.length)]
        : await getRuntimeSfx(category)
      if (!url || stale()) return false

      const ctx = audioCtxRef.current
      const limiter = sfxLimiterRef.current
      // Preferred path: decode, peak-normalize, and play through the SFX
      // limiter so the bed sits a notch under the DJ and never spikes.
      if (ctx && limiter) {
        const entry = cachedOnly ? sfxBufferCacheRef.current.get(url) : await loadSfxBuffer(url)
        if (entry && !stale()) {
          ctx.resume().catch(() => undefined)
          return new Promise<boolean>((resolve) => {
            let settled = false
            const done = (ok: boolean) => {
              if (settled) return
              settled = true
              resolve(ok)
            }
            const source = ctx.createBufferSource()
            source.buffer = entry.buffer
            const gain = ctx.createGain()
            gain.gain.value = entry.gain * SFX_TRIM * masterRef.current
            source.connect(gain)
            gain.connect(limiter)
            source.onended = () => {
              activeSourcesRef.current.delete(source)
              done(true)
            }
            activeSourcesRef.current.add(source)
            source.start()
            window.setTimeout(() => done(true), entry.buffer.duration * 1000 + 400)
          })
        }
      }

      if (cachedOnly || stale()) return false
      // Fallback: plain element playback at a trimmed volume.
      return new Promise<boolean>((resolve) => {
        if (!sfxRef.current) {
          sfxRef.current = new Audio()
          sfxRef.current.preload = 'auto'
        }
        const audio = sfxRef.current
        let settled = false
        const done = (ok: boolean) => {
          if (settled) return
          settled = true
          resolve(ok)
        }
        audio.onended = () => done(true)
        audio.onerror = () => done(false)
        audio.volume = Math.min(1, masterRef.current * SFX_TRIM)
        audio.src = url
        audio.load()
        audio.play().catch(() => done(false))
        window.setTimeout(() => done(true), 2600)
      })
    },
    [getRuntimeSfx, loadSfxBuffer, loadSfxManifest],
  )

  const playStinger = useCallback(() => {
    // A synthesized whoosh-and-boom under station bumpers.
    const ctx = audioCtxRef.current
    const out = analyserNodeRef.current
    if (!ctx || !out) return
    try {
      const t = ctx.currentTime
      const level = masterRef.current

      const length = Math.floor(ctx.sampleRate * 0.7)
      const buffer = ctx.createBuffer(1, length, ctx.sampleRate)
      const data = buffer.getChannelData(0)
      for (let i = 0; i < length; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / length)
      const noise = ctx.createBufferSource()
      noise.buffer = buffer
      const sweep = ctx.createBiquadFilter()
      sweep.type = 'bandpass'
      sweep.Q.value = 1.2
      sweep.frequency.setValueAtTime(3400, t)
      sweep.frequency.exponentialRampToValueAtTime(220, t + 0.62)
      const noiseGain = ctx.createGain()
      noiseGain.gain.setValueAtTime(0.0001, t)
      noiseGain.gain.exponentialRampToValueAtTime(Math.max(0.001, 0.5 * level), t + 0.07)
      noiseGain.gain.exponentialRampToValueAtTime(0.0001, t + 0.68)
      noise.connect(sweep)
      sweep.connect(noiseGain)
      noiseGain.connect(out)

      const boom = ctx.createOscillator()
      boom.type = 'sine'
      boom.frequency.setValueAtTime(170, t + 0.08)
      boom.frequency.exponentialRampToValueAtTime(45, t + 0.5)
      const boomGain = ctx.createGain()
      boomGain.gain.setValueAtTime(0.0001, t)
      boomGain.gain.exponentialRampToValueAtTime(Math.max(0.001, 0.6 * level), t + 0.12)
      boomGain.gain.exponentialRampToValueAtTime(0.0001, t + 0.62)
      boom.connect(boomGain)
      boomGain.connect(out)

      noise.start(t)
      noise.stop(t + 0.72)
      boom.start(t)
      boom.stop(t + 0.66)
    } catch {
      // Sweetener only.
    }
  }, [])

  const rememberAired = useCallback((djId: string, plan: BreakPlan) => {
    if (djId === 'sir-paul' && djRef.current.id === djId && plan.broadcastId &&
        plan.title !== 'Standby liner' && !memoryStore.current.read(djId).broadcastIds.includes(plan.broadcastId) &&
        !plan.segments?.some(take => take.speaker === 'spot' && take.text)) {
      showScriptsRef.current = [...showScriptsRef.current, plan.script].slice(-5)
    }
    const saved = memoryStore.current.record(djId, plan)
    if (djRef.current.id === djId) {
      recentScriptsRef.current = saved.recentScripts
      showNotesRef.current = saved.showNotes
    }
  }, [])

  const clearDjMemory = useCallback(() => {
    showScriptsRef.current = []
    memoryStore.current.clear(djRef.current.id)
    recentScriptsRef.current = []
    showNotesRef.current = []
    discardBreaks()
    if (bgBreakRef.current) URL.revokeObjectURL(bgBreakRef.current.url)
    bgBreakRef.current = null
    setStatus('DJ memory cleared on this device')
  }, [discardBreaks])

  const speakFallback = useCallback((text: string, onStarted?: () => void) => {
    return new Promise<void>((resolve) => {
      if (!('speechSynthesis' in window)) {
        globalThis.setTimeout(resolve, 1200)
        return
      }
      window.speechSynthesis.cancel()
      const utterance = new SpeechSynthesisUtterance(text.replace(/\[[^\]]*(?:\]|$)/g, '').replace(/[[\]]/g, '').replace(/ {2,}/g, ' ').trim())
      utterance.onstart = () => onStarted?.()
      utterance.rate = 0.98
      utterance.pitch = 1
      utterance.onend = () => resolve()
      utterance.onerror = () => resolve()
      window.speechSynthesis.speak(utterance)
    })
  }, [])

  const playAudioUrl = useCallback(
    (url: string, onNearEnd?: () => void, onStarted?: () => void, take?: BreakSegment) => {
      return new Promise<boolean>((resolve) => {
        const audio = getBreakAudio(take?.mastered)
        breakRef.current = audio
        envelopeRef.current = take?.envelope
        // Mobile browsers suspend the Web Audio context on screen lock; wake
        // it up so the voice is audible, not silently routed into a dead graph.
        if (!take?.mastered) audioCtxRef.current?.resume().catch(() => undefined)
        let started = false
        audio.onplaying = () => {
          audio.onplaying = null
          onStarted?.()
          started = true
        }
        audio.onended = () => { audio.onplaying = null; resolve(true) }
        audio.onerror = () => { audio.onplaying = null; resolve(false) }
        audio.ontimeupdate = () => {
          const remaining = audio.duration - audio.currentTime
          if (started && Number.isFinite(remaining) && remaining <= TALKUP_OVERLAP_S) {
            audio.ontimeupdate = null
            if (!take?.mastered || !document.hidden) onNearEnd?.()
          }
        }
        audio.loop = false
        audio.volume = masterRef.current
        audio.src = url
        audio.load()
        audio.play().catch(() => resolve(false))
      })
    },
    [getBreakAudio],
  )

  const decodeSpotBuffer = useCallback(async (url: string) => {
    const ctx = audioCtxRef.current
    if (!ctx) return null
    const cached = spotBufferCacheRef.current.get(url)
    if (cached !== undefined) return cached
    try {
      const response = await fetch(url)
      if (!response.ok) {
        spotBufferCacheRef.current.set(url, null)
        return null
      }
      const buffer = await ctx.decodeAudioData(await response.arrayBuffer())
      // Spot assets arrive as fresh blob URLs each airing, so cap the cache.
      if (spotBufferCacheRef.current.size > 12) {
        const oldest = spotBufferCacheRef.current.keys().next().value
        if (oldest) spotBufferCacheRef.current.delete(oldest)
      }
      spotBufferCacheRef.current.set(url, buffer)
      return buffer
    } catch {
      spotBufferCacheRef.current.set(url, null)
      return null
    }
  }, [])

  // Play a run of consecutive pre-recorded spot assets (e.g. a phone ring
  // running straight into a recorded voice) as one gapless take: decode each to
  // a buffer, trim the dead air at the seams, splice them together, and play
  // the single buffer through the voice chain. This removes the audible gap you
  // get from swapping the source on a shared <audio> element between clips.
  const playSpotRun = useCallback(
    async (urls: string[], onNearEnd?: () => void, isStale: () => boolean = () => stopRef.current) => {
      const ctx = audioCtxRef.current
      const fx = fxRef.current
      if (!ctx || !fx) {
        // No Web Audio graph: fall back to plain sequential element playback.
        for (let i = 0; i < urls.length; i++) {
          if (isStale()) return
          await playAudioUrl(urls[i], i === urls.length - 1 ? onNearEnd : undefined)
        }
        return
      }

      const buffers: AudioBuffer[] = []
      for (const url of urls) {
        const buffer = await decodeSpotBuffer(url)
        if (buffer) buffers.push(buffer)
      }
      if (!buffers.length || isStale()) return

      const rate = ctx.sampleRate
      const channelCount = Math.max(...buffers.map((b) => b.numberOfChannels))
      // A short breath between clips so the join is tight but not unnatural.
      const seamPad = Math.floor(0.06 * rate)
      const ranges = buffers.map((buffer, i) => {
        const { start, end } = silenceBounds(buffer)
        return {
          // Keep the natural head of the first clip and tail of the last; trim
          // only the silence at the internal seams.
          start: i === 0 ? 0 : start,
          end: i === buffers.length - 1 ? buffer.length : end,
        }
      })

      let total = 0
      ranges.forEach((range, i) => {
        total += range.end - range.start
        if (i < buffers.length - 1) total += seamPad
      })
      if (total <= 0) return

      const spliced = ctx.createBuffer(channelCount, total, rate)
      for (let ch = 0; ch < channelCount; ch++) {
        const dst = spliced.getChannelData(ch)
        let offset = 0
        buffers.forEach((buffer, i) => {
          const src = buffer.getChannelData(Math.min(ch, buffer.numberOfChannels - 1))
          const { start, end } = ranges[i]
          for (let s = start; s < end; s++) dst[offset++] = src[s]
          if (i < buffers.length - 1) offset += seamPad
        })
      }
      ctx.resume().catch(() => undefined)
      return new Promise<void>((resolve) => {
        const source = ctx.createBufferSource()
        source.buffer = spliced
        const gain = ctx.createGain()
        gain.gain.value = masterRef.current
        source.connect(gain)
        gain.connect(fx.voiceBus)
        let nearEndTimer: number | undefined
        if (onNearEnd) {
          const lead = Math.max(0, spliced.duration - TALKUP_OVERLAP_S)
          nearEndTimer = window.setTimeout(() => onNearEnd(), lead * 1000)
        }
        source.onended = () => {
          activeSourcesRef.current.delete(source)
          // Cut short by an interruption: do not start the song under it later.
          if (isStale()) window.clearTimeout(nearEndTimer)
          resolve()
        }
        activeSourcesRef.current.add(source)
        source.start()
        // Safety net in case onended never fires.
        window.setTimeout(() => resolve(), spliced.duration * 1000 + 300)
      })
    },
    [decodeSpotBuffer, playAudioUrl],
  )

  const playPlanAudio = useCallback(
    async (
      plan: BreakPlan,
      onNearEnd: () => void,
      onStarted?: () => void,
      isStale: () => boolean = () => stopRef.current,
      onRecording?: (id: string) => void,
      manual = false,
    ) => {
      const voiced: BreakSegment[] = (plan.segments || []).filter((segment) => segment.audioUrl)
      if (!voiced.length && plan.audioUrl) {
        voiced.push({ speaker: 'dj', text: plan.script, audioUrl: plan.audioUrl })
      }

      // Occasionally open a talking break with a produced station jingle (a
      // sung WICH ID, etc.) right before the DJ speaks. Plays clean, and stands
      // in for the usual opening sweep when it fires.
      const jingles = djRef.current.jingles
      let playedJingle = false
      if (
        !manual && jingles?.length &&
        plan.kind !== 'bumper' &&
        plan.kind !== 'commercial' &&
        voiced.length &&
        Math.random() < 0.35
      ) {
        setVoiceEffect('spot')
        await playAudioUrl(jingles[Math.floor(Math.random() * jingles.length)])
        if (isStale()) return
        playedJingle = true
      }

      // Open the transition with a produced sound effect, whatever voice
      // follows. Prefer a pre-generated ElevenLabs bed; if none is available,
      // bumpers still get the synth stinger so the imaging never falls flat.
      const paulCommercial = djRef.current.id === 'sir-paul' && plan.kind === 'commercial'
      const liveRead = paulCommercial && voiced.length === 1 && voiced[0].speaker === 'dj'
      const hasRing = djRef.current.id === 'sir-paul' && plan.kind === 'caller' &&
        voiced.some(take => take.speaker === 'spot')
      // The produced ads have their own cue. Paul reads solo from a clean mic.
      const sfxCategory = !paulCommercial && !hasRing && breakSfxCategory[plan.kind]
      const playedSfx = !playedJingle && sfxCategory
        ? await playSfx(sfxCategory, manual || djRef.current.id === 'sir-paul', isStale) : false
      if (isStale()) return
      if (!playedSfx && plan.kind === 'bumper') {
        playStinger()
        await new Promise((resolve) => window.setTimeout(resolve, 260))
      }
      if (isStale()) return

      if (!voiced.length) {
        const spoken = spokenStationId(plan.script || '', djRef.current.id)
        const words = spoken.split(/\s+/).length
        const overlapDelay = Math.max(
          0,
          (words / SPOKEN_WORDS_PER_SECOND - TALKUP_OVERLAP_S) * 1000,
        )
        const overlapTimer = window.setTimeout(onNearEnd, overlapDelay)
        await speakFallback(spoken, onStarted)
        window.clearTimeout(overlapTimer)
        return
      }

      const paulCall = djRef.current.id === 'sir-paul' && plan.kind === 'caller'
      for (let i = 0; i < voiced.length; i++) {
        if (isStale()) break
        // Play a run of back-to-back pre-recorded spot assets gaplessly (the
        // phone ring straight into the recorded voice) instead of swapping the
        // <audio> source between them, which leaves an audible gap.
        if (djRef.current.id !== 'sir-paul' && voiced[i].speaker === 'spot') {
          let j = i
          while (j + 1 < voiced.length && voiced[j + 1].speaker === 'spot') j++
          setVoiceEffect('spot')
          const urls = voiced.slice(i, j + 1).map((segment) => segment.audioUrl as string)
          const runIsLast = j === voiced.length - 1
          await playSpotRun(urls, runIsLast ? onNearEnd : undefined, isStale)
          i = j
          continue
        }
        // WORD's ring, listener recording and commercial cue take separate
        // turns on the direct player, just like the dialogue.
        const { speaker, requestId, audioUrl } = voiced[i]
        setVoiceEffect(speaker)
        const isLast = i === voiced.length - 1
        const started = speaker === 'spot' ? () => { if (requestId) onRecording?.(requestId) } : onStarted
        const played = await playAudioUrl(audioUrl as string, isLast && !liveRead && !plan.feature ? onNearEnd : undefined, started, voiced[i])
        if (isStale()) return
        if (!played && paulCall) break
      }
      setVoiceEffect('dj')
    },
    [playAudioUrl, playSfx, playSpotRun, playStinger, setVoiceEffect, speakFallback],
  )

  const hasVoicedAudio = useCallback((plan: BreakPlan) => {
    return Boolean(plan.audioUrl || plan.segments?.some((segment) => segment.audioUrl))
  }, [])

  const requestStandbyLiner = useCallback(() => {
    const activeDj = djRef.current
    if (activeDj.id === 'sir-paul') return Promise.resolve(null)
    const key = `${activeDj.id}:${activeDj.voice}:${activeDj.style}:${activeDj.callsign || ''}`
    const existing = standbyLinerRef.current.get(key)
    if (existing) return existing

    const station = activeDj.callsign || activeDj.stationName || 'Airbreak'
    const text = `You're listening to ${activeDj.name} on ${station}. Keep listening.`
    const promise = (async (): Promise<BreakPlan | null> => {
      const voiceResponse = await fetch('/api/voice', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text,
          voice: activeDj.voice,
          speaker: 'dj',
          style: activeDj.style,
          elevenVoiceId: activeDj.elevenVoice,
          djId: activeDj.id,
        }),
      })
      if (!voiceResponse.ok || !voiceResponse.headers.get('content-type')?.includes('audio')) {
        return null
      }
      const blob = await voiceResponse.blob()
      const audioUrl = URL.createObjectURL(blob)
      return {
        kind: 'bumper',
        title: 'Standby liner',
        source: 'fallback',
        tease: 'Keep listening',
        script: text,
        segments: [{ speaker: 'dj', text, audioUrl }],
      }
    })().catch(() => null)

    standbyLinerRef.current.set(key, promise)
    if (standbyLinerRef.current.size > 4) {
      const oldest = standbyLinerRef.current.keys().next().value
      if (oldest) standbyLinerRef.current.delete(oldest)
    }
    return promise
  }, [])

  // Pre-record a handful of short, generic liners in the current DJ's voice so
  // there's something to play between songs while the screen is locked (when
  // live, Web-Audio-processed breaks can't run). Generated once per DJ.
  const prepareBackgroundLiners = useCallback(async () => {
    const activeDj = djRef.current
    if (activeDj.id === 'sir-paul') return
    const key = `${activeDj.id}:${activeDj.voice}:${activeDj.elevenVoice || ''}`
    if (bgLinersKeyRef.current === key && bgLinersRef.current.length) return
    bgLinersKeyRef.current = key
    const station = activeDj.callsign || activeDj.stationName || 'Airbreak'
    const lines = [
      `You're locked into ${station}. Stay right here.`,
      `${activeDj.name}, keeping the music going.`,
      `More music, coming up on ${station}.`,
      `You're in the mix on ${station}.`,
    ]
    const tokens = callLetterTokens(activeDj)
    const urls = await Promise.all(
      lines.map(async (line) => {
        try {
          const response = await fetch('/api/voice', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              text: spaceCallLetters(fixPronunciation(line), tokens),
              voice: activeDj.voice,
              speaker: 'dj',
              style: activeDj.style,
              elevenVoiceId: activeDj.elevenVoice,
              djId: activeDj.id,
            }),
          })
          if (response.ok && response.headers.get('content-type')?.includes('audio')) {
            return URL.createObjectURL(await response.blob())
          }
        } catch {
          // Skip a liner that fails to generate.
        }
        return null
      }),
    )
    if (bgLinersKeyRef.current !== key) return
    bgLinersRef.current = urls.filter((url): url is string => Boolean(url))
  }, [])

  // Pre-build one longer, song-aware break for lock mode: ask the writer for a
  // real song-talk script about the track that just played and what's next,
  // voice it as a single DJ take, and stash the blob to play when the song ends.
  const prepareBackgroundBreak = useCallback(async (prevIndex: number, nextIndex: number) => {
    if (bgGenRef.current) return
    bgGenRef.current = true
    try {
      const activeDj = djRef.current
      const previousTrack = tracksRef.current[prevIndex]
      const nextTrack = tracksRef.current[nextIndex]
      const breakResponse = await fetch('/api/dj-break', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          dj: activeDj,
          context: contextRef.current,
          kind: 'songTalk',
          previousTrack: trackBrief(previousTrack),
          nextTrack: trackBrief(nextTrack),
          continuity: memoryStore.current.read(activeDj.id),
          recentScripts: recentScriptsRef.current,
          showNotes: showNotesRef.current,
        }),
      })
      if (!breakResponse.ok) return
      const plan = (await breakResponse.json()) as BreakPlan
      // Background playback is single-voice through the song element, so flatten
      // any segments into one DJ take.
      const script =
        (plan.segments?.length
          ? plan.segments.map((segment) => segment.text).filter(Boolean).join(' ')
          : plan.script) || ''
      if (!script.trim()) return
      const tokens = callLetterTokens(activeDj)
      const voiceResponse = await fetch('/api/voice', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text: spaceCallLetters(fixPronunciation(softenVocatives(script, [activeDj.name])), tokens),
          voice: activeDj.voice,
          speaker: 'dj',
          style: activeDj.style,
          elevenVoiceId: activeDj.elevenVoice,
          djId: activeDj.id,
        }),
      })
      if (voiceResponse.ok && voiceResponse.headers.get('content-type')?.includes('audio')) {
        const url = URL.createObjectURL(await voiceResponse.blob())
        if (djRef.current.id !== activeDj.id || stopRef.current) { URL.revokeObjectURL(url); return }
        if (bgBreakRef.current) URL.revokeObjectURL(bgBreakRef.current.url)
        bgBreakRef.current = { url, plan, djId: activeDj.id, previousTrackId: previousTrack?.id || '', nextTrackId: nextTrack?.id || '' }
      }
    } catch {
      // No customized break this round; we'll fall back to a quick liner.
    } finally {
      bgGenRef.current = false
    }
  }, [])

  // Keep one extra player. Use the same element for the probe, buffering
  // and actual playback so a handoff never has to reopen a buffered stream.
  const bufferNext = useCallback((track: Track) => {
    const audio = nextSongRef.current ??= new Audio()
    if (audio.getAttribute('src') !== track.url || audio.error) {
      audio.pause()
      audio.loop = false
      audio.preload = 'auto'
      audio.src = track.url
      audio.load()
    }
    return audio
  }, [])

  const probeTrack = useCallback((track: Track, buffer = false) => {
    if (badTracksRef.current.has(track.id)) return Promise.resolve(false)
    const buffered = buffer && !singlePlayerRef.current ? bufferNext(track) : undefined
    if (goodTracksRef.current.has(track.id)) return Promise.resolve(true)
    return new Promise<boolean>((resolve) => {
      const probe = buffered ?? new Audio()
      let settled = false
      const finish = (ok: boolean, remember: boolean) => {
        if (settled) return
        settled = true
        window.clearTimeout(timer)
        probe.removeEventListener('loadedmetadata', loaded)
        probe.removeEventListener('error', failed)
        if (remember && probe.getAttribute('src') === track.url) {
          if (ok) goodTracksRef.current.add(track.id)
          else if (navigator.onLine && probe.error?.code !== 2) badTracksRef.current.add(track.id)
        }
        if (!buffered) probe.removeAttribute('src')
        resolve(ok)
      }
      const timer = window.setTimeout(() => finish(true, false), PROBE_TIMEOUT_MS)
      const loaded = () => finish(true, true)
      const failed = () => {
        if (probe.getAttribute('src') !== track.url) return finish(true, false)
        const temporary = !navigator.onLine || probe.error?.code === 2
        finish(temporary, !temporary)
      }
      probe.addEventListener('loadedmetadata', loaded)
      probe.addEventListener('error', failed)
      if (!buffered) {
        probe.preload = 'metadata'
        probe.src = track.url
        probe.load()
      } else if (probe.readyState >= 1) {
        loaded()
      }
    })
  }, [bufferNext])

  const findPlayableIndex = useCallback(
    async (from: number, excluded = new Set<number>(), buffer = false) => {
      const activeTracks = tracksRef.current
      if (!hasSteering(steeringRef.current)) {
        for (let step = 0; step < activeTracks.length; step++) {
          const index = (from + step) % activeTracks.length
          if (excluded.has(index)) continue
          const track = activeTracks[index]
          if (!track) break
          if (await probeTrack(track, buffer)) return index
        }
        return from
      }

      const candidates: { index: number; score: number }[] = []
      const blocked: { index: number; score: number }[] = []
      for (let step = 0; step < activeTracks.length; step++) {
        const index = (from + step) % activeTracks.length
        if (excluded.has(index)) continue
        const track = activeTracks[index]
        if (!track) break
        const score = scoreTrackForSteering(
          track,
          steeringRef.current,
          recentTrackIdsRef.current,
          recentArtistsRef.current,
        )
        if (score <= -900) blocked.push({ index, score })
        else candidates.push({ index, score })
      }

      const rotationCandidates = [...candidates]
      const sparseCandidates = rotationCandidates.filter((candidate) =>
        isSparseMetadataTrack(activeTracks[candidate.index]),
      )
      candidates.sort((a, b) => b.score - a.score)
      const explorationTurn = countRef.current > 0 && countRef.current % 5 === 0
      const probeCandidates = uniqueCandidates(
        explorationTurn
          ? [
              ...sparseCandidates.slice(0, 8),
              ...rotationCandidates.slice(0, 8),
              ...candidates.slice(0, 18),
            ]
          : [
              ...candidates.slice(0, 20),
              ...sparseCandidates.slice(0, 6),
              ...rotationCandidates.slice(0, 6),
            ],
      )

      for (const candidate of probeCandidates) {
        const track = activeTracks[candidate.index]
        if (track && (await probeTrack(track, buffer))) return candidate.index
      }

      // If all preferred candidates are unavailable, keep the station moving
      // with the normal rotation before relaxing explicit avoid rules.
      for (let step = 0; step < activeTracks.length; step++) {
        const index = (from + step) % activeTracks.length
        if (excluded.has(index) || blocked.some((candidate) => candidate.index === index)) continue
        const track = activeTracks[index]
        if (track && (await probeTrack(track, buffer))) return index
      }

      blocked.sort((a, b) => b.score - a.score)
      for (const candidate of blocked.slice(0, 8)) {
        const track = activeTracks[candidate.index]
        if (track && (await probeTrack(track, buffer))) return candidate.index
      }
      return from
    },
    [probeTrack],
  )

  const findPlayableSequence = useCallback(
    async (from: number, count: number) => {
      const activeTracks = tracksRef.current
      if (!activeTracks.length || count <= 0) return []
      const sequence: number[] = []
      const excluded = new Set<number>()
      let cursor = from
      const maxAttempts = Math.max(activeTracks.length * count, count)
      for (let attempt = 0; attempt < maxAttempts && sequence.length < count; attempt++) {
        const index = await findPlayableIndex(cursor % activeTracks.length, excluded)
        sequence.push(index)
        excluded.add(index)
        cursor = (index + 1) % activeTracks.length
      }
      return sequence
    },
    [findPlayableIndex],
  )

  const makeBackupBreak = useCallback(
    (index: number, kind: BreakKind, previousIndex?: number): BreakPlan => {
      const activeDj = djRef.current
      const city = contextRef.current.city || activeDj.city
      const stationName = activeDj.stationName || 'Airbreak'
      const previousTrack =
        typeof previousIndex === 'number' ? tracksRef.current[previousIndex] : undefined
      const nextTrack = tracksRef.current[index]
      const nextTitle = nextTrack?.title || 'another cut'
      const previousTitle = previousTrack?.title || 'the last track'
      const scripts: Record<BreakKind, string> = {
        intro: `${activeDj.name} on ${stationName}, live from ${city}. We are starting with ${nextTitle}. Stay close.`,
        songTalk: previousTrack
          ? `${activeDj.name} here. That was ${previousTitle}, and up next we have ${nextTitle} on a ${contextRef.current.weather.toLowerCase()} day in ${city}.`
          : `${activeDj.name} here. Up next we have ${nextTitle} on a ${contextRef.current.weather.toLowerCase()} day in ${city}.`,
        newsWeather: `Quick check-in from ${city}: ${contextRef.current.weather}. ${contextRef.current.headlines[0] || 'More music straight ahead.'} Now back to it with ${nextTitle}.`,
        commercial: `This hour of ${stationName} comes courtesy of Needle Drop Coffee, keeping the control room awake since forever. Back to the music with ${nextTitle}.`,
        bumper: `${activeDj.callsign || 'Airbreak'}. ${activeDj.name}. ${city}. More music right now.`,
        caller: `Just had a listener on the line asking for ${nextTitle} - you got it. This one is for you.`,
      }
      const script = scripts[kind] || scripts.songTalk
      return {
        kind,
        title: 'Live backup break',
        source: 'fallback',
        tease: `Next: ${nextTitle}`,
        script,
        segments: [{ speaker: kind === 'bumper' ? 'imaging' : 'dj', text: script }],
      }
    },
    [],
  )

  // Resolve the kind for the break at the current sequence number. For a DJ
  // with a produced spot, force its commercial onto the spot cadence and
  // suppress the rotation's other commercials so the spot is the only ad.
  const resolveKind = useCallback((): BreakKind => {
    // A recorded listener call takes over the next break: the caller's actual
    // voice goes on the air and the DJ responds.
    if (listenerRequestsRef.current.some((request) => request.audioUrl)) return 'caller'
    if (isPaulShow(djRef.current)) return slotKind(paulShow.current.peek().slot)
    const seq = breakSeqRef.current
    const hasSpot = Boolean(djSpots[djRef.current.id]?.length)
    if (hasSpot && spotBreakDue(seq)) return 'commercial'
    const base = selectBreakKind(seq, djRef.current.id)
    if (hasSpot && base === 'commercial') return 'songTalk'
    return base
  }, [])

  const requestBreak = useCallback((index: number, kind: BreakKind, previousIndex?: number, cachedOnly = false) => {
    const activeTracks = tracksRef.current
    const nextTrack = activeTracks[index]
    const queuedAfter = activeTracks[(index + 1) % activeTracks.length]
    const show = isPaulShow(djRef.current) ? paulShow.current.peek() : undefined
    const previousTrack = previousForBreak(Boolean(show), kind,
      typeof previousIndex === 'number' ? activeTracks[previousIndex] : undefined)
    const queuedRequests = queuedForBreak(listenerRequestsRef.current, Boolean(show))
    const queuedCall = queuedRequests.find(request => request.audioUrl)
    const scheduled = !queuedCall || (show?.contest && queuedCall.contestId === show.contest.id)
    const feature = scheduled && show && ['weird', 'trivia', 'result'].includes(show.slot) ? show.slot : undefined
    const pace = show && !queuedCall && (previousTrack || show.slot === 'caller') ? show.pace : undefined
    const requestKey = queuedRequests.map((request) => request.id).join(',') || 'no-requests'
    const usageTip = pace === 'extended' || pace === 'brief' ? undefined : selectUsageTip(kind)
    const steeringKey = JSON.stringify({
      targetMoods: steeringRef.current.targetMoods,
      targetGenres: steeringRef.current.targetGenres,
      avoidGenres: steeringRef.current.avoidGenres,
      avoidMoods: steeringRef.current.avoidMoods,
      avoidArtists: steeringRef.current.avoidArtists,
      tempos: steeringRef.current.tempos,
      dayparts: steeringRef.current.dayparts,
      energyRange: steeringRef.current.energyRange,
    })
    const key = [
      index,
      kind,
      feature || '',
      pace || '',
      show?.contest?.id || '',
      show?.upcoming || '',
      previousTrack?.id || 'no-prev',
      nextTrack?.id || 'empty',
      queuedAfter?.id || 'no-after',
      requestKey,
      usageTip?.id || 'no-tip',
      steeringKey,
      djRef.current.id,
      djRef.current.id === 'sir-paul' ? breakSeqRef.current : '',
      memoryStore.current.read(djRef.current.id).airedCount,
    ].join(':')
    const existing = preloadRef.current.get(key)
    if (existing) return existing
    if (cachedOnly || !navigator.onLine) return Promise.resolve(null)
    if (djRef.current.id === 'sir-paul') void warmSfx(kind)

    // A produced spot (e.g. Johnny London's Blue Ribbon Pontiac ad) replaces
    // the AI commercial on its scheduled cadence: host lines are still voiced
    // live, but the ring and the guest recording are fixed assets.
    const spots =
      kind === 'commercial' && spotBreakDue(breakSeqRef.current)
        ? djSpots[djRef.current.id]
        : undefined
    const spot = spots?.length ? spots[Math.floor(Math.random() * spots.length)] : undefined

    const promise = (async (): Promise<BreakPlan> => {
      setBufferStatus('Writing the next break')
      const activeDj = djRef.current
      let plan: BreakPlan
      let segments: BreakSegment[]

      if (spot) {
        segments = spot.parts.map((part) =>
          part.speaker === 'spot'
            ? { speaker: 'spot', text: '', audioUrl: part.audioUrl }
            : { speaker: 'dj', text: part.texts[Math.floor(Math.random() * part.texts.length)] },
        )
        plan = {
          kind: 'commercial',
          title: spot.title,
          source: 'fallback',
          tease: spot.title,
          script: segments.map((segment) => segment.text).filter(Boolean).join(' '),
          segments,
        }
        setBufferStatus('Cueing the spot')
      } else {
        // A recorded call: the caller's real voice airs; the transcript lets
        // the writer script the DJ's answer around what was actually said.
        const breakResponse = await fetch('/api/dj-break', {
          method: 'POST',
          signal: AbortSignal.timeout(60000),
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            dj: djRef.current,
            context: contextRef.current,
            kind,
            feature,
            pace,
            contestId: show?.contest?.id,
            upcoming: scheduled ? show?.upcoming : undefined,
            thisShow: activeDj.id === 'sir-paul' ? showScriptsRef.current : undefined,
            previousTrack: trackBrief(previousTrack),
            nextTrack: trackBrief(nextTrack),
            queue: activeTracks.slice(index, index + 6).map(trackBrief).filter(Boolean),
            listenerRequests: feature ? [] : queuedRequests.map(({ id, text }) => ({ id, text })),
            listenerCall: queuedCall
              ? {
                  text: queuedCall.text,
                  // Only promise the song when it is genuinely the next track.
                  granted: Boolean(
                    queuedCall.cuedTrackId && nextTrack?.id === queuedCall.cuedTrackId,
                  ),
                }
              : undefined,
            steering: steeringRef.current,
            usageTip,
            continuity: memoryStore.current.read(activeDj.id),
            recentScripts: recentScriptsRef.current,
            showNotes: showNotesRef.current,
          }),
        })
        // An error page or error JSON is not a break; use the offline backup.
        if (!breakResponse.ok) throw new Error(`Break writer returned ${breakResponse.status}`)
        plan = (await breakResponse.json()) as BreakPlan
        if (!plan || typeof plan.script !== 'string') throw new Error('Malformed break')
        plan.usageTipId = usageTip?.id
        segments = plan.segments?.length ? plan.segments : [{ speaker: 'dj', text: plan.script }]

        if (kind === 'caller') {
          segments = callSegments(segments, activeDj.id, queuedCall)
        } else if (activeDj.id === 'sir-paul' && kind === 'commercial' &&
                   segments.some(take => take.speaker === 'imaging')) {
          segments.unshift({ speaker: 'spot', text: '', audioUrl: '/audio/word-spot.mp3' })
        }
      }
      setBufferStatus('Recording the voice takes')

      // Keep callers/reporters from colliding with either host's voice.
      const hostVoices = [activeDj.voice, activeDj.coHost?.voice].filter(Boolean) as VoiceName[]
      const hostNames = [activeDj.name, activeDj.coHost?.name].filter(Boolean) as string[]
      const callLetters = callLetterTokens(activeDj)
      const callerVoice = pickCompanionVoice(hostVoices, key)
      const reporterVoice = pickCompanionVoice([...hostVoices, callerVoice], `${key}:reporter`)

      await recordTakes(
        segments,
        activeDj.id === 'sir-paul',
        async (segment) => {
          if (segment.audioUrl) {
            // WORD cues and listener recordings are ready-to-play assets.
            if (activeDj.id === 'sir-paul' && segment.speaker === 'spot') segment.mastered = true
            // Pre-recorded assets (ring, guest spot) point at a static file.
            // Preload them into an in-memory blob so playback at the transition
            // can't lose a network race and get silently skipped.
            if (segment.speaker === 'spot' && !segment.audioUrl.startsWith('blob:')) {
              try {
                const url = segment.audioUrl
                let clip = stationClips.current.get(url)
                if (!clip) {
                  const response = await fetch(url, { signal: AbortSignal.timeout(5000) })
                  if (!response.ok) throw new Error('Missing cue')
                  const blob = await response.blob()
                  if (!blob.size || !blob.type.startsWith('audio/')) throw new Error('Invalid cue')
                  clip = URL.createObjectURL(blob)
                  stationClips.current.set(url, clip)
                }
                segment.audioUrl = clip
              } catch {
                // A remote URL is not proof that the clip can play offline.
                if (activeDj.id === 'sir-paul') segment.audioUrl = undefined
              }
            }
            return
          }
          const voice =
            segment.speaker === 'caller'
              ? callerVoice
              : segment.speaker === 'reporter'
                ? reporterVoice
                : segment.speaker === 'cohost'
                  ? activeDj.coHost?.voice || callerVoice
                  : segment.speaker === 'imaging'
                    ? imagingVoice(activeDj.voice)
                    : activeDj.voice
          const style =
            segment.speaker === 'dj' || segment.speaker === 'imaging'
              ? activeDj.style
              : segment.speaker === 'cohost'
                ? activeDj.coHost?.style || activeDj.style
                : undefined
          // For ElevenLabs, the host and co-host carry their own chosen voice;
          // callers/reporters/imaging fall back to the name-based mapping.
          const elevenVoiceId =
            segment.speaker === 'dj'
              ? activeDj.elevenVoice
              : segment.speaker === 'cohost'
                ? activeDj.coHost?.elevenVoice
                : undefined
          const voiceResponse = await fetch('/api/voice', {
            method: 'POST',
            signal: AbortSignal.timeout(55000),
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              text:
                segment.speaker === 'spot'
                  ? segment.text
                  : fixPronunciation(
                      spaceCallLetters(softenVocatives(segment.text, hostNames), callLetters),
                    ),
              voice,
              speaker: segment.speaker,
              style,
              elevenVoiceId,
              djId: activeDj.id,
            }),
          })
          if (voiceResponse.ok && voiceResponse.headers.get('content-type')?.includes('audio')) {
            const blob = await voiceResponse.blob()
            if (blob.size) {
              segment.audioUrl = URL.createObjectURL(blob)
              segment.mastered = voiceResponse.headers.get('X-Voice-Processing') === 'word-v1'
              segment.envelope = segment.mastered ? readEnvelope(voiceResponse.headers.get('X-Voice-Envelope')) : undefined
            }
          }
        },
      )

      plan.segments = segments
      setBufferStatus(completeTakes(plan).length ? 'Next break is loaded' : 'Voice recording incomplete')
      return plan
    })().catch((): BreakPlan => {
      const fallback = makeBackupBreak(index, kind, previousIndex)
      setBufferStatus('Break writer unavailable')
      return fallback
    })

    preloadRef.current.set(key, promise)
    if (djRef.current.id === 'sir-paul') {
      void promise.then(plan => {
        if (!completeTakes(plan).length && preloadRef.current.get(key) === promise) {
          discardBreak(key)
        }
      })
    }
    if (preloadRef.current.size > 10) {
      const oldest = preloadRef.current.keys().next().value
      if (oldest) discardBreak(oldest)
    }
    return promise
  }, [discardBreak, makeBackupBreak, selectUsageTip, warmSfx])

  const warmTransition = useCallback((next: number, previous: number) => {
    prepareTransition(requestBreak, djRef.current.id === 'sir-paul', next, resolveKind(), previous)
  }, [requestBreak, resolveKind])

  useEffect(() => {
    if (!tracksRef.current.length) return
    let cancelled = false
    const timer = window.setTimeout(() => {
      void (async () => {
        const fromIndex = indexRef.current
        const nextIndex = await findPlayableIndex(
          (fromIndex + 1) % Math.max(1, tracksRef.current.length),
        )
        if (cancelled || fromIndex !== indexRef.current || nextIndexPromiseRef.current) return
        setPlannedNextIndex(nextIndex)
        nextIndexPromiseRef.current = Promise.resolve(nextIndex)
        if (phaseRef.current === 'song') {
          warmTransition(nextIndex, fromIndex)
        }
      })()
    }, 250)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [findPlayableIndex, warmTransition, steering])

  const requestBreakForAir = useCallback(
    async (index: number, kind: BreakKind, previousIndex?: number, opening = false, manual = false) => {
      const paul = djRef.current.id === 'sir-paul'
      if (manual || !navigator.onLine || (paul && (!opening || document.hidden))) {
        const preferred = requestBreak(index, kind, previousIndex, true)
        if (paul && kind === 'songTalk' && previousIndex !== undefined) {
          return readyBreak(preferred, requestBreak(index, kind, undefined, true))
        }
        return readyBreak(preferred)
      }
      const breakPromise = requestBreak(index, kind, previousIndex)
      if (paul) return openingBreak(breakPromise)
      const standbyPromise = requestStandbyLiner()
      let fallbackTimer: number | undefined
      const gracePromise = new Promise<'grace'>((resolve) => {
        fallbackTimer = window.setTimeout(() => {
          resolve('grace')
        }, BREAK_GRACE_MS)
      })

      const result = await Promise.race([breakPromise, gracePromise])
      if (fallbackTimer) window.clearTimeout(fallbackTimer)

      if (result !== 'grace') {
        if (result && hasVoicedAudio(result)) return result
        const standby = await standbyPromise
        return standby || result
      }

      const backupResult = await Promise.race([
        standbyPromise.then((plan) => ({ type: 'standby' as const, plan })),
        breakPromise.then((plan) => ({ type: 'break' as const, plan })),
      ])

      if (backupResult.type === 'standby' && backupResult.plan) {
        setBufferStatus('Using the standby liner')
        breakPromise.catch(() => undefined)
        return backupResult.plan
      }

      if (backupResult.type === 'break') return backupResult.plan

      setBufferStatus('Waiting for the voiced break')
      const plan = await breakPromise
      breakPromise.catch(() => undefined)
      return plan
    },
    [hasVoicedAudio, requestBreak, requestStandbyLiner],
  )

  // While a song plays, verify the next track is playable and, when the next
  // scheduled transition includes a break, write and voice it as early as we can.
  const prepareNext = useCallback(
    (index: number) => {
      const promise = (async () => {
        const length = Math.max(1, tracksRef.current.length)
        return findPlayableIndex((index + 1) % length, new Set(), true)
      })()
      promise.catch(() => undefined)
      nextIndexPromiseRef.current = promise
      void (async () => {
        const nextIndex = await promise
        if (nextIndexPromiseRef.current !== promise) return
        setPlannedNextIndex(nextIndex)
        prepareLevel(tracksRef.current[nextIndex])
        // Use the same probed/steered successor that advance() will play.
        // Guessing index + 1 produces a stale custom break when that track is
        // unavailable or steering chooses another song.
        if (djRef.current.id !== 'sir-paul' && document.hidden && bgCustomDueRef.current) {
          void prepareBackgroundBreak(index, nextIndex)
        }
        const songsUntilBreak = Math.max(0, breakEveryRef.current - songsSinceBreakRef.current)
        if (songsUntilBreak === 0 || listenerRequestsRef.current.some(request => request.audioUrl)) {
          warmTransition(nextIndex, index)
          return
        }

        const sequence = await findPlayableSequence(nextIndex, songsUntilBreak + 1)
        const previousBreakIndex = sequence[songsUntilBreak - 1]
        const nextBreakIndex = sequence[songsUntilBreak]
        if (nextIndexPromiseRef.current === promise &&
            typeof previousBreakIndex === 'number' && typeof nextBreakIndex === 'number') {
          warmTransition(nextBreakIndex, previousBreakIndex)
        }
      })()
    },
    [findPlayableIndex, findPlayableSequence, warmTransition, prepareBackgroundBreak, prepareLevel],
  )

  const updateMediaSession = useCallback((track: Track) => {
    if (!('mediaSession' in navigator)) return
    try {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: track.title,
        artist: track.artist,
        album: `${djRef.current.stationName || 'Airbreak'} · ${djRef.current.name}`,
        artwork: [
          { src: artworkDataUrl(djRef.current.color), sizes: '512x512', type: 'image/svg+xml' },
        ],
      })
    } catch {
      // Metadata is a nice-to-have.
    }
  }, [])

  const advanceRef = useRef<(fromIndex: number, prevCount: number, ended: boolean) => void>(() => undefined)

  const beginSong = useCallback(
    (index: number, count: number, duck = DUCK_LEVEL) => {
      const track = tracksRef.current[index]
      if (!track) return
      const old = getSongAudio()
      const prepared = nextSongRef.current
      if (!singlePlayerRef.current && prepared?.getAttribute('src') === track.url && !prepared.error) {
        old.onended = old.onerror = old.ontimeupdate = old.onplaying = null
        old.pause()
        old.removeAttribute('src')
        old.load()
        nextSongRef.current = old
        songRef.current = prepared
      }
      let audio = getSongAudio()
      stallRef.current = { time: 0, at: 0 }
      audio.onended = () => {
        if (stopRef.current) return
        advanceRef.current(index, count, true)
      }
      audio.onerror = () => {
        if (stopRef.current || songRef.current !== audio || indexRef.current !== index) return
        if (!navigator.onLine && (nextSongRef.current?.readyState ?? 0) < 3) {
          setStatus('Waiting for connection')
          return
        }
        if (track.id && navigator.onLine && audio.error?.code !== 2) {
          goodTracksRef.current.delete(track.id)
          badTracksRef.current.add(track.id)
        }
        advanceRef.current(index, count, false)
      }
      audio.ontimeupdate = () => {
        setProgress({
          time: audio.currentTime,
          duration: Number.isFinite(audio.duration) ? audio.duration : 0,
        })
      }
      audio.loop = false
      musicUrl.current = track.url
      musicLevel.current = trackLevel(track)
      duckRef.current = duck
      applyVolumes()
      if (audio.getAttribute('src') !== track.url || audio.error) {
        audio.src = track.url
        audio.load()
      }
      try {
        if (audio.currentTime !== 0) audio.currentTime = 0
      } catch {
        // Some remote files cannot seek until metadata is available.
      }
      recentTrackIdsRef.current = [
        track.id,
        ...recentTrackIdsRef.current.filter((id) => id !== track.id),
      ].slice(0, 12)
      const artist = (track.artist || '').trim().toLowerCase()
      if (artist) {
        recentArtistsRef.current = [
          artist,
          ...recentArtistsRef.current.filter((name) => name !== artist),
        ].slice(0, 8)
      }
      updateMediaSession(track)
      // In lock mode, pre-build a longer song-aware break every few songs so a
      // customized take is ready to air when this track ends.
      if (document.hidden && djRef.current.id !== 'sir-paul') {
        bgSongsRef.current += 1
        if (bgSongsRef.current % BG_CUSTOM_EVERY === 0) {
          bgCustomDueRef.current = true
        } else {
          bgCustomDueRef.current = false
        }
      }
      const run = runRef.current
      audio.play().catch(error => {
        if (run !== runRef.current || stopRef.current || songRef.current !== audio ||
            indexRef.current !== index || error.name !== 'NotAllowedError') return
        if (audio === old) return setStatus('Tap play to enable audio')
        // Some phones grant autoplay only to the original element.
        singlePlayerRef.current = true
        old.onended = audio.onended
        old.onerror = audio.onerror
        old.ontimeupdate = audio.ontimeupdate
        audio.onended = audio.onerror = audio.ontimeupdate = null
        nextSongRef.current = audio
        songRef.current = old
        audio = old
        audio.src = track.url
        audio.loop = false
        applyVolumes()
        audio.play().catch(() => setStatus('Tap play to enable audio'))
      })
      try {
        if ('mediaSession' in navigator) navigator.mediaSession.playbackState = 'playing'
      } catch {
        // Optional hint for lock-screen controls.
      }
    },
    [applyVolumes, getSongAudio, updateMediaSession],
  )

  const segueToSong = useCallback(
    (index: number, count: number) => {
      phaseRef.current = 'song'
      setMode('song')
      setStatus('On air')
      indexRef.current = index
      setCurrentIndex(index)
      setProgress({ time: 0, duration: 0 })
      beginSong(index, count, 1)
      prepareNext(index)
    },
    [beginSong, prepareNext],
  )

  // Background bridge: play a clip (a quick generic liner, or a longer
  // pre-built song-aware break) through the already-unlocked, non-Web-Audio
  // song element, then roll into the next song. This is what runs in place of a
  // live break while the screen is locked.
  const playBackgroundLiner = useCallback(
    (index: number, count: number, clip?: BackgroundBreak) => {
      const liners = bgLinersRef.current
      const url = clip?.url || (liners.length ? liners[Math.floor(Math.random() * liners.length)] : '')
      if (!url) {
        segueToSong(index, count)
        return
      }
      const audio = getSongAudio()
      const goNext = () => {
        audio.onplaying = null
        if (clip) URL.revokeObjectURL(clip.url)
        if (stopRef.current) return
        songsSinceBreakRef.current = 1
        segueToSong(index, count)
      }
      audio.ontimeupdate = null
      audio.onplaying = () => { if (clip) rememberAired(clip.djId, clip.plan) }
      audio.onended = goNext
      audio.onerror = goNext
      audio.loop = false
      musicUrl.current = ''
      duckRef.current = musicLevel.current = 1
      applyVolumes()
      audio.src = url
      audio.load()
      setStatus('On air')
      audio.play().catch(goNext)
    },
    [applyVolumes, getSongAudio, segueToSong, rememberAired],
  )

  const playBreakThenSong = useCallback(
    async (index: number, count: number, previousIndex?: number, action: 'opening' | 'manual' | 'auto' = 'auto') => {
      const activeTracks = tracksRef.current
      if (!activeTracks.length || stopRef.current) return
      const run = runRef.current
      const stale = () => stopRef.current || run !== runRef.current

      const airingDjId = djRef.current.id
      const paul = airingDjId === 'sir-paul'
      const show = isPaulShow(djRef.current) ? paulShow.current : undefined
      const getQueue = () => queuedForBreak(listenerRequestsRef.current, Boolean(show))
      const queued = getQueue()
      const requests = queued.map(request => request.id)
      const queuedIds = () => getQueue().map(request => request.id)
      const cueVersion = cueVersionRef.current
      const breakKind = resolveKind()
      phaseRef.current = 'loading'
      setMode('loading')
      setStatus('Cueing the mic')
      if (paul) {
        indexRef.current = index
        setCurrentIndex(index)
        setNowScript('Preparing Sir Paul’s next break…')
      }
      const breakPlan = await requestBreakForAir(index, breakKind, previousIndex, action === 'opening', action === 'manual')
      if (stale()) return
      const rollMusic = () => {
        if (stale()) return
        lockedBreakRef.current = false
        songsSinceBreakRef.current = 1
        segueToSong(index, count)
      }
      if (!breakPlan || (show && (show !== paulShow.current ||
          (breakPlan.feature === 'result' && contestBusyRef.current))) || (paul && (
        djRef.current.id !== airingDjId || tracksRef.current !== activeTracks ||
        cueVersion !== cueVersionRef.current || requests.join(',') !== queuedIds().join(',')
      ))) {
        if (paul) setNowScript('Music continues while the next break gets ready.')
        rollMusic()
        return
      }
      breakPlan.broadcastId ??=
        globalThis.crypto?.randomUUID?.() ?? `local-${Date.now()}-${Math.random().toString(36).slice(2)}`
      let started = false
      const markStarted = () => {
        if (started || stale()) return
        started = true
        if (breakPlan.title !== 'Standby liner') {
          if (show && show === paulShow.current) {
            show.aired(breakPlan, queued.some(request => Boolean(request.audioUrl)))
            setContest(show.peek().contest)
          }
          if (requests.length && !breakPlan.feature && !(paul && queued.some(request => request.audioUrl))) {
            onRequestsAiredRef.current?.(requests)
          }
          if (breakPlan.usageTipId) {
            lastUsageTipBreakRef.current = breakSeqRef.current
            lastUsageTipIdRef.current = breakPlan.usageTipId
          }
        }
        breakSeqRef.current += 1
        setBreakSeq(breakSeqRef.current)
        setBreakLog((prev) =>
          [
            {
              ...breakPlan,
              id: Date.now(),
              at: new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }),
            },
            ...prev,
          ].slice(0, 12),
        )
      }
      if (!paul) markStarted()
      const onRecording = (id: string) => {
        if (!stale()) onRequestsAiredRef.current?.([id])
      }
      const onVoice = () => {
        if (stale()) return
        markStarted()
        rememberAired(airingDjId, breakPlan)
      }

      phaseRef.current = 'break'
      setMode('break')
      setStatus('On the mic')
      musicUrl.current = ''
      setNowScript(breakPlan.script)
      indexRef.current = index
      setCurrentIndex(index)
      setProgress({ time: 0, duration: 0 })

      if ((paul || action === 'manual') && document.hidden) {
        lockedBreakRef.current = true
        duckRef.current = musicLevel.current = 1
        const audio = getSongAudio()
        audio.loop = false
        applyVolumes()
        playLockedBreak(audio, completeTakes(breakPlan), () => !stale(), onVoice, rollMusic, onRecording)
        return
      }

      // The song fades in under the last seconds of the talk.
      let songStarted = false
      const startSongUnder = () => {
        if (songStarted || stale()) return
        songStarted = true
        songsSinceBreakRef.current = 1
        beginSong(index, count)
        prepareNext(index)
      }

      // Keep the song element rolling on a silent loop through the dry voice.
      // If it ever fully stops, mobile browsers tear down background playback
      // and reject the next play() once the screen is locked.
      const bed = getSongAudio()
      bed.onended = null
      bed.onerror = null
      bed.loop = true
      bed.volume = 0
      if (bed.currentSrc !== silentAudioUrl) {
        bed.src = silentAudioUrl
        bed.load()
      }
      bed.play().catch(() => undefined)
      await playPlanAudio(breakPlan, () => {
        if (songStarted || stale()) return
        // Some phones reserve element volume for hardware controls.
        // Avoid playing a full-volume record over Paul's last sentence.
        if (paul && (document.hidden || bed.volume !== 0)) return
        startSongUnder()
        rideSpeech()
      }, onVoice, stale, onRecording, action === 'manual')
      if (stale()) return

      startSongUnder()
      phaseRef.current = 'song'
      setMode('song')
      setStatus('On air')
      rampDuck(1, SWELL_MS)
    },
    [applyVolumes, beginSong, getSongAudio, playPlanAudio, prepareNext, rampDuck, requestBreakForAir, resolveKind, rememberAired, rideSpeech, segueToSong],
  )

  useEffect(() => {
    chainRef.current = playBreakThenSong
  }, [playBreakThenSong])

  const advance = useCallback(
    async (fromIndex: number, prevCount: number, ended: boolean) => {
      if (stopRef.current) return
      queuedSkip.current?.abort()
      queuedSkip.current = null
      const run = runRef.current
      const nextCount = prevCount + 1
      countRef.current = nextCount
      setPlayCount(nextCount)

      // Track coverage for this pass. Once every playable song has aired,
      // reshuffle so the next pass through the library plays in a fresh order.
      const finishedTrack = tracksRef.current[fromIndex]
      if (finishedTrack?.id) passPlayedRef.current.add(finishedTrack.id)
      const playable = Math.max(1, tracksRef.current.length - badTracksRef.current.size)
      let reshuffled = false
      if (tracksRef.current.length > 2 && passPlayedRef.current.size >= playable) {
        const newOrder = shuffleTracks(tracksRef.current)
        tracksRef.current = newOrder
        setTracks(newOrder)
        discardBreaks()
        nextIndexPromiseRef.current = null
        passPlayedRef.current.clear()
        reshuffled = true
      }

      const pending = reshuffled ? null : nextIndexPromiseRef.current
      nextIndexPromiseRef.current = null
      let nextIndex: number
      if (pending) {
        nextIndex = await pending
      } else if (reshuffled) {
        // Avoid replaying the song that just finished as the first of the
        // new pass.
        const excluded = new Set<number>()
        const justPlayed = tracksRef.current.findIndex((track) => track.id === finishedTrack?.id)
        if (justPlayed >= 0) excluded.add(justPlayed)
        nextIndex = await findPlayableIndex(0, excluded)
      } else {
        nextIndex = await findPlayableIndex((fromIndex + 1) % Math.max(1, tracksRef.current.length))
      }
      // A skip or pause while the next track was being verified wins.
      if (stopRef.current || run !== runRef.current) return
      if (!pending) prepareLevel(tracksRef.current[nextIndex])
      // Sir Paul uses the same scheduled plan on both sides of screen lock.
      // Other stations keep their separate single-voice background bridges.
      // A queued call jumps the break cadence: the caller goes on the air at
      // the very next transition instead of waiting out "every N songs".
      const callWaiting = listenerRequestsRef.current.some((request) => request.audioUrl)
      if (songsSinceBreakRef.current >= breakEveryRef.current || callWaiting) {
        if (document.hidden && djRef.current.id !== 'sir-paul') {
          // Locked/backgrounded: a live break would be silent. Every few songs
          // air the longer, song-aware break we pre-built during the track;
          // otherwise slip in a quick liner. A full break resumes in foreground.
          if (bgCustomDueRef.current && bgBreakRef.current) {
            bgCustomDueRef.current = false
            const clip = bgBreakRef.current
            bgBreakRef.current = null
            if (matchesBackgroundBreak(clip, djRef.current.id, finishedTrack?.id, tracksRef.current[nextIndex]?.id)) {
              playBackgroundLiner(nextIndex, nextCount, clip)
            } else {
              URL.revokeObjectURL(clip.url)
              playBackgroundLiner(nextIndex, nextCount)
            }
          } else {
            playBackgroundLiner(nextIndex, nextCount)
          }
        } else {
          // A failed stream must not reuse Paul's prepared back-announce.
          let previous: number | undefined = fromIndex
          if (djRef.current.id === 'sir-paul') {
            if (!ended) previous = undefined
            else if (reshuffled) previous = tracksRef.current.findIndex(track => track.id === finishedTrack?.id)
          }
          chainRef.current(nextIndex, nextCount, previous)
        }
      } else {
        songsSinceBreakRef.current += 1
        segueToSong(nextIndex, nextCount)
      }
    },
    [discardBreaks, findPlayableIndex, playBackgroundLiner, prepareLevel, segueToSong],
  )

  useEffect(() => {
    advanceRef.current = advance
  }, [advance])

  useEffect(() => {
    // A profile or city change can drop a warm plan without changing songs.
    const due = dj.id === 'sir-paul' && songsSinceBreakRef.current >= breakEvery
    if ((!listenerRequests.length && !due) || phaseRef.current !== 'song' || !tracksRef.current.length) return
    const timer = window.setTimeout(() => {
      void (async () => {
        const fromIndex = indexRef.current
        const nextIndex =
          nextIndexPromiseRef.current ||
          findPlayableIndex((fromIndex + 1) % Math.max(1, tracksRef.current.length))
        const resolvedIndex = await nextIndex
        if (fromIndex === indexRef.current && phaseRef.current === 'song') warmTransition(resolvedIndex, fromIndex)
      })()
    }, 300)
    return () => window.clearTimeout(timer)
  }, [findPlayableIndex, listenerRequests, warmTransition, dj.id, breakEvery, context.city])

  useEffect(() => {
    if (mode !== 'song') return
    const refresh = async () => {
      const pending = nextIndexPromiseRef.current
      if (!pending || !navigator.onLine) return
      const next = await pending
      if (pending !== nextIndexPromiseRef.current || phaseRef.current !== 'song' || stopRef.current) return
      const nextTrack = tracksRef.current[next]
      if (!nextTrack) return
      bufferNext(nextTrack)
      if (songsSinceBreakRef.current >= breakEveryRef.current ||
          listenerRequestsRef.current.some(request => request.audioUrl)) {
        warmTransition(next, indexRef.current)
      }
    }
    const reconnect = () => {
      if (phaseRef.current !== 'song' || stopRef.current) return
      const audio = songRef.current
      if (audio?.error && audio.src) {
        const position = audio.currentTime
        audio.load()
        if (position > 0) audio.currentTime = position
        audio.play().then(() => setStatus('On air')).catch(() => undefined)
      }
      void refresh()
    }
    window.addEventListener('online', reconnect)
    // A brief cellular drop may never trigger an online event. Retry an
    // evicted plan once during the song. Ready and in-flight work dedupes.
    const retry = window.setTimeout(refresh, 20000)
    return () => {
      window.removeEventListener('online', reconnect)
      window.clearTimeout(retry)
    }
  }, [bufferNext, currentIndex, mode, warmTransition])

  // Self-healing watchdog: mobile browsers reject play() or stall streams
  // after interruptions (screen lock, phone calls, flaky cell data). Retry
  // paused audio that should be playing, and skip tracks that stop advancing.
  useEffect(() => {
    const interval = window.setInterval(() => {
      if (stopRef.current) return
      const phase = phaseRef.current
      if (phase !== 'song' && phase !== 'break') return
      audioCtxRef.current?.resume().catch(() => undefined)
      const keepAlive = keepAliveRef.current
      if (keepAlive?.src && keepAlive.paused) keepAlive.play().catch(() => undefined)
      if (phase === 'song') {
        const audio = songRef.current
        if (!audio?.src) return
        if (!navigator.onLine && audio.error) return
        if (audio.paused && !audio.ended) {
          // Not a stall: restart the clock so time spent paused never counts.
          stallRef.current = { time: audio.currentTime, at: 0 }
          audio.play().catch(() => undefined)
          return
        }
        const now = Date.now()
        // Start the clock on the first look too, so a track that never gets
        // past zero is still caught.
        if (!stallRef.current.at || Math.abs(audio.currentTime - stallRef.current.time) > 0.5) {
          stallRef.current = { time: audio.currentTime, at: now }
        } else if (now - stallRef.current.at > ((nextSongRef.current?.readyState ?? 0) >= 3 ? 8000 : 45000)) {
          // Move on sooner if the queued song can play. Losing reception
          // does not mean a file should be blacklisted for the entire drive.
          if (!navigator.onLine && (nextSongRef.current?.readyState ?? 0) < 3) return
          stallRef.current = { time: 0, at: 0 }
          advanceRef.current(indexRef.current, countRef.current, false)
        }
      } else {
        const audio = lockedBreakRef.current ? songRef.current : breakRef.current
        if (audio?.src && audio.paused && !audio.ended && !window.speechSynthesis?.speaking) {
          audio.play().catch(() => undefined)
        }
      }
    }, 4000)
    return () => window.clearInterval(interval)
  }, [])

  // When the app comes back to the foreground, wake the audio graph and
  // restart anything an interruption left paused.
  useEffect(() => {
    const onVisibilityChange = () => {
      if (document.hidden) {
        // Animation frames stop with the screen off: finish a volume ramp that
        // was mid-flight so the song is not left ducked until the phone unlocks.
        if (rampRef.current) {
          cancelAnimationFrame(rampRef.current)
          rampRef.current = null
          duckRef.current = rampTargetRef.current
          applyVolumes()
        }
        return
      }
      if (stopRef.current) return
      audioCtxRef.current?.resume().catch(() => undefined)
      const keepAlive = keepAliveRef.current
      if (keepAlive?.src && keepAlive.paused) keepAlive.play().catch(() => undefined)
      const phase = phaseRef.current
      if (phase === 'song') {
        const audio = songRef.current
        if (audio?.src && audio.paused && !audio.ended) audio.play().catch(() => undefined)
      } else if (phase === 'break') {
        const audio = lockedBreakRef.current ? songRef.current : breakRef.current
        if (audio?.src && audio.paused && !audio.ended && !window.speechSynthesis?.speaking) {
          audio.play().catch(() => undefined)
        }
      }
    }
    document.addEventListener('visibilitychange', onVisibilityChange)
    return () => document.removeEventListener('visibilitychange', onVisibilityChange)
  }, [applyVolumes])

  // Keep a short, real-voice station liner ready as the emergency on-air bridge.
  useEffect(() => {
    if (mode !== 'idle') return
    requestStandbyLiner()
  }, [mode, dj.id, requestStandbyLiner])

  // Refresh the background liners in the new DJ's voice when the host changes
  // mid-show (self-dedupes, so song/break toggles don't trigger regeneration).
  useEffect(() => {
    if (mode === 'idle') return
    void prepareBackgroundLiners()
  }, [mode, dj.id, dj.voice, dj.elevenVoice, prepareBackgroundLiners])

  // Warm the opening break (script + voice) while the station is idle so
  // pressing Start goes straight to air with no dead time. Re-warms when the
  // DJ, library, or station context changes; the cache dedupes repeats.
  useEffect(() => {
    if (mode !== 'idle' || !tracks.length) return
    const timer = window.setTimeout(
      () => {
        requestBreak(indexRef.current, resolveKind())
      },
      context.generatedAt || dj.id === 'sir-paul' ? 300 : 4000,
    )
    return () => window.clearTimeout(timer)
  }, [mode, tracks, currentIndex, dj.id, context.generatedAt, requestBreak, resolveKind])

  const start = useCallback(() => {
    if (!tracksRef.current.length) {
      setStatus('Add music first')
      return
    }
    ensureAudioGraph()
    requestStandbyLiner()
    // Pre-record the DJ's background liners now (foreground) so they're ready
    // to bridge between songs once the screen is locked.
    void prepareBackgroundLiners()
    // Load the transition-bed manifest so the first produced break is instant.
    if (djRef.current.id === 'sir-paul') void warmSfx(resolveKind())
    else void loadSfxManifest()
    // Unlock the SFX element inside the user gesture for mobile autoplay.
    if (!sfxRef.current) {
      sfxRef.current = new Audio()
      sfxRef.current.preload = 'auto'
    }
    sfxRef.current.src = silentAudioUrl
    sfxRef.current.play().catch(() => undefined)
    // Session-long silent loop: keeps the page's audio session alive across
    // track-change gaps so the OS never freezes a backgrounded show.
    if (!keepAliveRef.current) {
      keepAliveRef.current = new Audio()
      keepAliveRef.current.preload = 'auto'
      keepAliveRef.current.loop = true
    }
    keepAliveRef.current.src = silentAudioUrl
    keepAliveRef.current.play().catch(() => undefined)
    // Prime both voice paths inside the user gesture for mobile autoplay.
    for (const direct of [false, true]) {
      const breakAudio = getBreakAudio(direct)
      breakAudio.loop = false
      breakAudio.volume = 0
      breakAudio.src = silentAudioUrl
      breakAudio.play().catch(() => undefined)
    }
    const songAudio = getSongAudio()
    // Unlock both alternating elements during the same mobile gesture.
    const spare = nextSongRef.current ??= new Audio()
    spare.src = silentAudioUrl
    spare.play().catch(() => undefined)
    const track = tracksRef.current[indexRef.current]
    if (track) {
      songAudio.loop = true
      songAudio.volume = 0
      songAudio.src = songAudio.volume === 0 ? track.url : silentAudioUrl
      songAudio.play().catch(() => undefined)
    }
    stopRef.current = false
    runRef.current += 1
    const run = runRef.current
    stallRef.current = { time: 0, at: 0 }
    setBufferStatus('Writing the opening break')
    showScriptsRef.current = []
    countRef.current = 0
    setPlayCount(0)
    breakSeqRef.current = 0
    setBreakSeq(0)
    songsSinceBreakRef.current = 0
    bgSongsRef.current = 0
    bgCustomDueRef.current = false
    const savedMemory = memoryStore.current.read(djRef.current.id)
    recentScriptsRef.current = savedMemory.recentScripts
    showNotesRef.current = savedMemory.showNotes
    passPlayedRef.current.clear()
    void (async () => {
      const startIndex = await findPlayableIndex(indexRef.current)
      if (stopRef.current || run !== runRef.current) return
      prepareLevel(tracksRef.current[startIndex])
      indexRef.current = startIndex
      setCurrentIndex(startIndex)
      playBreakThenSong(startIndex, 0, undefined, 'opening')
    })()
  }, [
    ensureAudioGraph,
    findPlayableIndex,
    prepareLevel,
    getBreakAudio,
    getSongAudio,
    loadSfxManifest,
    resolveKind,
    warmSfx,
    playBreakThenSong,
    prepareBackgroundLiners,
    requestStandbyLiner,
  ])

  const pause = useCallback(() => {
    stopRef.current = true
    interrupt()
    keepAliveRef.current?.pause()
    setMode('paused')
    setStatus('Paused')
    try {
      if ('mediaSession' in navigator) navigator.mediaSession.playbackState = 'paused'
    } catch {
      // Optional hint for lock-screen controls.
    }
  }, [interrupt])

  const resume = useCallback(() => {
    stopRef.current = false
    stallRef.current = { time: 0, at: 0 }
    ensureAudioGraph()
    keepAliveRef.current?.play().catch(() => undefined)
    const audio = songRef.current
    if (phaseRef.current === 'song' && audio?.src) {
      duckRef.current = 1
      applyVolumes()
      audio.play().catch(() => undefined)
      setMode('song')
      setStatus('On air')
      return
    }
    playBreakThenSong(indexRef.current, countRef.current)
  }, [applyVolumes, ensureAudioGraph, playBreakThenSong])

  const skip = useCallback(() => {
    if (!tracksRef.current.length) return
    // Skip can bypass a cold opener as well.
    if (phaseRef.current === 'loading' && djRef.current.id === 'sir-paul') {
      interrupt()
      stopRef.current = false
      songsSinceBreakRef.current = 1
      setNowScript('Music continues while the next break gets ready.')
      segueToSong(indexRef.current, countRef.current)
      return
    }
    const playing = phaseRef.current === 'song' && !stopRef.current
    const previousIndex = playing && djRef.current.id !== 'sir-paul' ? indexRef.current : undefined
    const controller = new AbortController()
    queuedSkip.current?.abort()
    queuedSkip.current = controller
    void (async () => {
      // Resolve the same successor we prepared. Keep the old track playing
      // through any remaining network work and cancel on pause or a new cue.
      if (playing && (nextSongRef.current?.readyState ?? 0) < 3) setStatus('Buffering next song')
      const nextIndex = await (nextIndexPromiseRef.current ??
        findPlayableIndex((indexRef.current + 1) % tracksRef.current.length, new Set(), true))
      if (controller.signal.aborted) return
      if (playing && !singlePlayerRef.current) {
        const next = bufferNext(tracksRef.current[nextIndex])
        await waitForMusic(next, controller.signal)
        if (controller.signal.aborted) return
        if (next.readyState < 3 && (!navigator.onLine || next.error || next.networkState === 2)) {
          queuedSkip.current = null
          setStatus('Next song unavailable · keeping this one on air')
          return
        }
      }
      queuedSkip.current = null
      interrupt()
      stopRef.current = false
      const nextCount = countRef.current + 1
      countRef.current = nextCount
      setPlayCount(nextCount)
      nextIndexPromiseRef.current = null
      playBreakThenSong(nextIndex, nextCount, previousIndex, 'manual')
    })()
  }, [bufferNext, findPlayableIndex, interrupt, playBreakThenSong, segueToSong])

  const playTrack = useCallback(
    (index: number) => {
      // Paul only comments on completed records, never a manual skip.
      const previousIndex =
        phaseRef.current === 'song' && indexRef.current !== index && djRef.current.id !== 'sir-paul'
          ? indexRef.current : undefined
      indexRef.current = index
      setCurrentIndex(index)
      if (phaseRef.current === 'idle' || mode === 'idle' || mode === 'paused') {
        // Just cue the track; resume/start will pick it up from the top.
        phaseRef.current = 'idle'
        return
      }
      interrupt()
      const nextCount = countRef.current + 1
      countRef.current = nextCount
      setPlayCount(nextCount)
      stopRef.current = false
      nextIndexPromiseRef.current = null
      prepareLevel(tracksRef.current[index])
      playBreakThenSong(index, nextCount, previousIndex, 'manual')
    },
    [interrupt, mode, playBreakThenSong, prepareLevel],
  )

  const seek = useCallback((time: number) => {
    const audio = songRef.current
    if (!audio || !Number.isFinite(time)) return
    try {
      audio.currentTime = time
    } catch {
      // Stream may not be seekable yet.
    }
  }, [])

  const setLibrary = useCallback((next: Track[]) => {
    showScriptsRef.current = []
    paulShow.current = createPaulShow()
    setContest(undefined)
    stopRef.current = true
    interrupt()
    keepAliveRef.current?.pause()
    discardBreaks()
    nextSongRef.current?.removeAttribute('src')
    nextSongRef.current?.load()
    musicUrl.current = ''
    for (const job of measuring.current.values()) job.abort()
    measuring.current.clear()
    goodTracksRef.current.clear()
    badTracksRef.current.clear()
    passPlayedRef.current.clear()
    nextIndexPromiseRef.current = null
    breakSeqRef.current = 0
    setBreakSeq(0)
    songsSinceBreakRef.current = 0
    phaseRef.current = 'idle'
    setMode('idle')
    setStatus('Ready to broadcast')
    setTracks(next)
    indexRef.current = 0
    setCurrentIndex(0)
    setPlannedNextIndex(next.length > 1 ? 1 : null)
    setProgress({ time: 0, duration: 0 })
  }, [discardBreaks, interrupt])

  const pauseRef = useRef(pause)
  const resumeRef = useRef(resume)
  const skipRef = useRef(skip)
  useEffect(() => {
    pauseRef.current = pause
    resumeRef.current = resume
    skipRef.current = skip
  }, [pause, resume, skip])

  useEffect(() => {
    if (!('mediaSession' in navigator)) return
    const session = navigator.mediaSession
    try {
      session.setActionHandler('play', () => resumeRef.current())
      session.setActionHandler('pause', () => pauseRef.current())
      session.setActionHandler('nexttrack', () => skipRef.current())
    } catch {
      return
    }
    return () => {
      try {
        session.setActionHandler('play', null)
        session.setActionHandler('pause', null)
        session.setActionHandler('nexttrack', null)
      } catch {
        // Ignore teardown failures.
      }
    }
  }, [])

  useEffect(() => {
    const jobs = measuring.current
    return () => {
      stopRef.current = true
      for (const job of jobs.values()) job.abort()
      interrupt()
      keepAliveRef.current?.pause()
      sfxRef.current?.pause()
      nextSongRef.current?.removeAttribute('src')
      nextSongRef.current?.load()
      audioCtxRef.current?.close().catch(() => undefined)
    }
  }, [interrupt])

  // Jump a requested song to the front of the line: it becomes the next
  // track, and the upcoming break gets written around it.
  const cueTrack = useCallback((trackId: string) => {
    const index = tracksRef.current.findIndex((track) => track.id === trackId)
    if (index < 0) return false
    cueVersionRef.current += 1
    queuedSkip.current?.abort()
    bufferNext(tracksRef.current[index])
    prepareLevel(tracksRef.current[index])
    nextIndexPromiseRef.current = Promise.resolve(index)
    setPlannedNextIndex(index)
    return true
  }, [bufferNext, prepareLevel])

  const isOnAir = mode === 'break' || mode === 'song' || mode === 'loading'

  return {
    tracks,
    contest: isPaulShow(dj) && mode === 'song' ? contest : undefined,
    contestBusyRef,
    clearDjMemory,
    cueTrack,
    setCallDucking,
    setLibrary,
    currentIndex,
    currentTrack: tracks[currentIndex] as Track | undefined,
    nextTrack:
      plannedNextIndex !== null
        ? (tracks[plannedNextIndex] as Track | undefined)
        : tracks.length
          ? tracks[(currentIndex + 1) % tracks.length]
          : undefined,
    mode,
    status,
    isOnAir,
    nowScript,
    bufferStatus,
    breakLog,
    playCount,
    breakSeq,
    progress,
    volume,
    setVolume,
    analyser,
    micLevel,
    start,
    pause,
    resume,
    skip,
    playTrack,
    seek,
  }
}
