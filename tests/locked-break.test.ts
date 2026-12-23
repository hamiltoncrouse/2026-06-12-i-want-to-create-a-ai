import { test } from 'node:test'
import assert from 'node:assert/strict'
import { completeTakes, playLockedBreak } from '../src/lockedBreak.ts'
import type { BreakPlan } from '../src/types.ts'

const call: BreakPlan = {
  kind: 'caller', title: 'Phone', script: 'Call', tease: '', source: 'fallback',
  segments: [
    { speaker: 'dj', text: 'Hello', audioUrl: 'open' },
    { speaker: 'spot', text: '', audioUrl: 'ring' },
    { speaker: 'caller', text: 'Hi', audioUrl: 'caller' },
    { speaker: 'dj', text: 'Thanks', audioUrl: 'close' },
  ],
}

function simulate() {
  const events: string[] = []
  let active = true
  const audio = {
    src: '', load() {},
    play() { events.push(this.src); return Promise.resolve() },
    onended() {}, onplaying() {}, onerror() {},
  }
  playLockedBreak(audio as unknown as HTMLAudioElement, completeTakes(call),
    () => active, () => events.push('aired'), () => events.push('music'))
  return { audio, events, interrupt: () => { active = false } }
}

test('locked calls keep voice order, log once and never air partial dialogue', () => {
  const { audio, events } = simulate()
  for (let i = 0; i < 4; i++) {
    audio.onplaying()
    audio.onended()
  }
  assert.deepEqual(events, ['open', 'aired', 'ring', 'caller', 'close', 'music'])
  assert.deepEqual(completeTakes({ ...call, segments: call.segments?.map(take =>
    take.speaker === 'caller' ? { ...take, audioUrl: undefined } : take) }), [])
})

test('a failed take moves on once, a skipped break never restarts playback', () => {
  const failed = simulate()
  const late = failed.audio.onended
  failed.audio.onerror()
  late()
  assert.deepEqual(failed.events, ['open', 'music'])
  const skipped = simulate()
  skipped.interrupt()
  skipped.audio.onplaying()
  skipped.audio.onended()
  assert.deepEqual(skipped.events, ['open'])
})
