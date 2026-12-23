import type { BreakSegment, ListenerRequest } from './types'

export function callSegments(
  dialogue: BreakSegment[],
  djId: string,
  recording?: ListenerRequest,
): BreakSegment[] {
  const takes = [...dialogue]
  const caller = takes.findIndex(take => take.speaker === 'caller')
  if (caller < 0 && !recording?.audioUrl) return takes
  const at = caller < 0 ? Math.min(1, takes.length) : caller
  if (recording?.audioUrl) {
    takes.splice(at, caller < 0 ? 0 : 1, {
      speaker: 'spot', text: recording.text || 'Listener call', audioUrl: recording.audioUrl,
      requestId: recording.id,
    })
  }
  if (djId === 'sir-paul') {
    // One incoming call, however many times the caller speaks. Paul picks up after the ring.
    takes.unshift({ speaker: 'spot', text: '', audioUrl: '/audio/phone-ring-short.mp3' })
  } else if (recording?.audioUrl) {
    takes.splice(at, 0, { speaker: 'spot', text: '', audioUrl: '/audio/phone-ring.mp3' })
  }
  return takes
}
