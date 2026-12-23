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

// A cold start or skip can require both writing and recording. On a normal
// segue the song already gave us time to prepare, so allow only a short grace.
// A locked phone must be able to continue without running any timers.
export async function awaitPaulBreak(
  pending: Promise<BreakPlan | null>,
  hidden: boolean,
  cold: boolean,
) {
  let timer: ReturnType<typeof setTimeout> | undefined
  const deadline = hidden ? Promise.resolve(null) : new Promise<null>(resolve => {
    timer = setTimeout(() => resolve(null), cold ? 18000 : 2500)
  })
  try {
    const plan = await Promise.race([pending, deadline])
    return plan && completeTakes(plan).length ? plan : null
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}
