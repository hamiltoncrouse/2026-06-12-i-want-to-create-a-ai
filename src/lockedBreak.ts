import type { BreakPlan, BreakSegment } from './types'

// A missing take changes who appears to be speaking. Never air half a dialogue.
export function completeTakes(plan: BreakPlan) {
  const takes = plan.segments?.length
    ? plan.segments
    : [{ speaker: 'dj' as const, text: plan.script, audioUrl: plan.audioUrl }]
  return takes.every(take => take.audioUrl) ? takes as (BreakSegment & { audioUrl: string })[] : []
}

// The already-unlocked music element can play while Web Audio is suspended.
// The preload cache owns these URLs. Don't revoke them as each take finishes.
export function playLockedBreak(
  audio: HTMLAudioElement,
  takes: ReturnType<typeof completeTakes>,
  current: () => boolean,
  onVoice: () => void,
  finish: () => void,
  onRecording?: (id: string) => void,
) {
  let position = 0
  let started = false
  function playNext() {
    if (!current()) return
    const take = takes[position++]
    if (!take) return finish()
    const end = (failed: boolean) => {
      // A late play() rejection or second error must not skip the next take
      // or start music after an interruption.
      if (audio.onended !== ended || !current()) return
      audio.onplaying = audio.onended = audio.onerror = null
      if (failed) finish()
      else playNext()
    }
    const ended = () => end(false)
    audio.onended = ended
    audio.onerror = () => end(true)
    audio.onplaying = () => {
      if (!current() || audio.onended !== ended) return
      audio.onplaying = null
      if (take.requestId) onRecording?.(take.requestId)
      if (!started && take.speaker !== 'spot') {
        started = true
        onVoice()
      }
    }
    audio.ontimeupdate = null
    audio.loop = false
    audio.src = take.audioUrl
    audio.load()
    audio.play().catch(() => end(true))
  }
  playNext()
}
