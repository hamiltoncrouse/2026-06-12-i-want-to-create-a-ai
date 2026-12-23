import type { BreakKind, BreakPlan, DjProfile, ListenerRequest } from './types'

export type PaulSlot = BreakKind | 'trivia' | 'result' | 'weird'
type Pace = 'brief' | 'regular' | 'extended'
export type Contest = { id: string; question: string }

export function isPaulShow(dj: DjProfile) {
  return dj.id === 'sir-paul' && !dj.venue && !dj.coHost?.name
}

export function slotKind(slot: PaulSlot): BreakKind {
  if (slot === 'trivia') return 'bumper'
  if (slot === 'result') return 'caller'
  if (slot === 'weird') return 'newsWeather'
  return slot
}

// Reserve the music links and keep the question and return call together.
// Shuffle everything else, with space between ads and between phone segments.
function schedule(recent: PaulSlot[], random: () => number) {
  const pool: PaulSlot[] = ['caller', 'commercial', 'commercial', 'newsWeather', 'bumper', 'weird', 'trivia']
  const block: PaulSlot[] = []
  function fill(remaining: PaulSlot[]): boolean {
    if (!remaining.length) return true
    const history = [...recent, ...block]
    const choices = [...new Set(remaining)]
    while (choices.length) {
      const [slot] = choices.splice(Math.floor(random() * choices.length), 1)
      if (slot === 'commercial' && history.slice(-3).includes(slot)) continue
      if (slot === 'weird' && history.slice(-5).includes(slot)) continue
      if (slot === 'trivia' && (block.length % 3 === 2 || history.slice(-7).includes(slot))) continue
      if ((slot === 'caller' || slot === 'trivia') &&
          history.slice(-2).some(last => last === 'caller' || last === 'result')) continue
      const start = block.length
      if (start % 3 === 0) block.push('songTalk')
      block.push(slot)
      if (slot === 'trivia') block.push('result')
      const next = [...remaining]
      next.splice(next.indexOf(slot), 1)
      if (fill(next)) return true
      block.length = start
    }
    return false
  }
  // The previous block may constrain the first pair. If the mix changes
  // and becomes impossible, relax the boundary only, never return an empty queue.
  if (!fill(pool) && recent.length) return schedule([], random)
  return block
}

// Reading ahead (including for screen lock) never consumes a break.
export function createPaulShow(random = Math.random) {
  const queue: PaulSlot[] = ['intro']
  const recent: PaulSlot[] = []
  let contest: Contest | undefined
  let teased: PaulSlot | undefined
  // Pick the pace once per slot. The player may check the same slot for
  // preloading, a Skip intro, a retry and a locked-screen handoff.
  let pace: Pace | undefined
  let untilStory = 1 + Math.floor(random() * 7)
  function peek() {
    if (queue.length < 5) queue.push(...schedule([...recent, ...queue].slice(-12), random))
    const slot = queue[0]
    if (!pace) {
      if (slot !== 'songTalk' && slot !== 'caller') pace = 'regular'
      else if (untilStory <= 0) pace = 'extended'
      else if (slot === 'songTalk' && random() < 0.24) pace = 'brief'
      else pace = 'regular'
    }
    // A stray promo can double a quick link or derail a story.
    const upcoming = !teased && (slot === 'intro' || (slot === 'songTalk' && pace === 'regular'))
      ? queue.slice(1, 5).find(item => ['trivia', 'caller', 'newsWeather', 'weird'].includes(item))
      : undefined
    return { slot, upcoming, contest, pace }
  }
  function aired(plan: BreakPlan, recording: boolean) {
    if (plan.title === 'Standby liner') return
    const { slot, upcoming } = peek()
    if (recording && plan.feature !== 'result') return
    if (slot === 'trivia') {
      if (!plan.contest) return
      contest = plan.contest
    }
    if (slot === 'result') {
      if (plan.feature !== 'result' || !plan.solved) return
      contest = undefined
    }
    if (upcoming && plan.promoted) teased = upcoming
    if (slot === teased) teased = undefined
    // A skipped record can use the short forward intro. Give the story
    // another chance soon if the longer take never made it to air.
    if (pace === 'extended') {
      untilStory = plan.extended ? 5 + Math.floor(random() * 8) : 1
    } else {
      untilStory--
    }
    pace = undefined
    recent.push(slot)
    if (recent.length > 12) recent.shift()
    queue.shift()
  }
  return { peek, aired }
}

export function queuedForBreak(requests: ListenerRequest[], paul: boolean) {
  if (paul) {
    const recording = requests.find(item => item.audioUrl)
    if (recording) return [recording]
  }
  return requests.slice(0, 3)
}
