import { test } from 'node:test'
import assert from 'node:assert/strict'
import { completeTakes, playLockedBreak } from '../src/lockedBreak.ts'
import { callSegments } from '../src/callSegments.ts'
import type { BreakPlan } from '../src/types.ts'

const call: BreakPlan = {
  kind: 'caller', title: 'Phone', script: 'Call', tease: '', source: 'fallback',
  segments: callSegments([
    { speaker: 'dj', text: 'Hello', audioUrl: 'open' },
    { speaker: 'caller', text: 'Hi', audioUrl: 'caller' },
    { speaker: 'dj', text: 'And?', audioUrl: 'question' },
    { speaker: 'caller', text: 'I’m checking his handwriting.', audioUrl: 'reply' },
    { speaker: 'dj', text: 'Thanks', audioUrl: 'close' },
  ], 'sir-paul'),
}

const ring = '/audio/phone-ring-short.mp3'

function simulate(plan = call) {
  const events: string[] = []
  let active = true
  const audio = {
    src: '', load() {},
    play() { events.push(this.src); return Promise.resolve() },
    onended() {}, onplaying() {}, onerror() {},
  }
  playLockedBreak(audio as unknown as HTMLAudioElement, completeTakes(plan),
    () => active, () => events.push('aired'), () => events.push('music'), id => events.push(id))
  return { audio, events, interrupt: () => { active = false } }
}

test('locked calls keep voice order, log once and never air partial dialogue', () => {
  const { audio, events } = simulate()
  for (let i = 0; i < 6; i++) {
    audio.onplaying()
    audio.onended()
  }
  assert.deepEqual(events, [ring, 'open', 'aired', 'caller', 'question', 'reply', 'close', 'music'])
  assert.deepEqual(completeTakes({ ...call, segments: call.segments?.map(take =>
    take.speaker === 'caller' ? { ...take, audioUrl: undefined } : take) }), [])
})

test('Paul picks up after one ring and only acknowledges a recording once it plays', () => {
  const opening = { speaker: 'dj' as const, text: 'Hello', audioUrl: 'open' }
  const close = { ...opening, text: 'Thanks', audioUrl: 'close' }
  const recording = { id: 'heard', text: 'Hi', audioUrl: 'recording', at: '' }
  const dialogue = [opening, { speaker: 'caller' as const, text: 'Hi' }, close]
  const segments = callSegments(dialogue, 'sir-paul', recording)
  assert.deepEqual(callSegments([opening, close], 'sir-paul', recording), segments)
  assert.deepEqual(callSegments([opening], 'sir-paul'), [opening])
  assert.deepEqual(callSegments(dialogue, 'other'), dialogue)
  const { audio, events } = simulate({ ...call, segments })
  for (let i = 0; i < 2; i++) {
    audio.onplaying()
    audio.onended()
  }
  assert.deepEqual(events, [ring, 'open', 'aired', 'recording'])
  audio.onplaying()
  audio.onended()
  assert.deepEqual(events, [ring, 'open', 'aired', 'recording', 'heard', 'close'])
})

test('a failed take moves on once, a skipped break never restarts playback', () => {
  const failed = simulate()
  const late = failed.audio.onended
  failed.audio.onerror()
  late()
  assert.deepEqual(failed.events, [ring, 'music'])
  const skipped = simulate()
  skipped.interrupt()
  skipped.audio.onplaying()
  skipped.audio.onended()
  assert.deepEqual(skipped.events, [ring])
})
