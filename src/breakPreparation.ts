import { completeTakes } from './lockedBreak.ts'
import type { BreakKind, BreakPlan, BreakSegment, Track } from './types'

// Only the music link needs the completed record. A call, ad or feature
// prepared during the song must also be usable when the listener skips it.
export function previousForBreak(paulShow: boolean, kind: BreakKind, previous?: Track) {
  return paulShow && kind !== 'songTalk' ? undefined : previous
}

// A network error on one speaker must not finish the plan while other voices
// are still arriving. Retry only the missing recordings, never a listener clip.
export async function recordTakes(
  takes: BreakSegment[],
  retryMissing: boolean,
  record: (take: BreakSegment) => Promise<void>,
) {
  await Promise.allSettled(takes.map(record))
  if (!retryMissing) return
  const missing = takes.filter(take => !take.audioUrl && take.speaker !== 'spot')
  if (missing.length) await Promise.allSettled(missing.map(record))
}

// Only music commentary needs two versions. Reuse the same call, feature,
// sponsor read or news item whether the record finishes or gets skipped.
export function prepareTransition(
  request: (index: number, kind: BreakKind, previous?: number) => unknown,
  paul: boolean, index: number, kind: BreakKind, previous: number,
) {
  request(index, kind, previous)
  if (paul && kind === 'songTalk') request(index, kind)
}

// Only the opening button can wait on production. At handoff, check for
// already-settled promises in priority order without starting a timer.
export async function readyBreak(...options: Promise<BreakPlan | null>[]) {
  for (const option of options) {
    const plan = await Promise.race([option, null])
    if (plan && completeTakes(plan).length) return plan
  }
  return null
}

export async function openingBreak(pending: Promise<BreakPlan | null>) {
  let timer: ReturnType<typeof setTimeout> | undefined
  const deadline = new Promise<null>(resolve => {
    timer = setTimeout(() => resolve(null), 18000)
  })
  try {
    const plan = await Promise.race([pending, deadline])
    return plan && completeTakes(plan).length ? plan : null
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}

// Leave the current record on air until the browser has playable frames.
// A browser that disables preloading needs play() itself to start loading.
export function waitForMusic(audio: HTMLAudioElement, signal: AbortSignal) {
  if (audio.readyState >= 3 || audio.error || signal.aborted || audio.networkState === 1) {
    return Promise.resolve()
  }
  return new Promise<void>(resolve => {
    const done = () => {
      clearTimeout(timer)
      audio.removeEventListener('canplay', done)
      audio.removeEventListener('error', done)
      signal.removeEventListener('abort', done)
      resolve()
    }
    const timer = setTimeout(done, 3000)
    audio.addEventListener('canplay', done)
    audio.addEventListener('error', done)
    signal.addEventListener('abort', done)
  })
}
