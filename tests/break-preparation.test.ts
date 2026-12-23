import { test } from 'node:test'
import assert from 'node:assert/strict'
import { awaitPaulBreak, previousForBreak, recordTakes } from '../src/breakPreparation.ts'
import type { BreakPlan, BreakSegment, Track } from '../src/types.ts'

const song: Track = { id: '1', title: 'First', artist: 'Band', url: 'one', source: 'local' }
const plan: BreakPlan = {
  kind: 'songTalk', title: 'Link', script: 'The next record', source: 'openai', tease: '',
  segments: [{ speaker: 'dj', text: 'The next record', audioUrl: 'blob:ready' }],
}

test('Paul can reuse prepared features on skip without back-announcing a skipped track', () => {
  for (const kind of ['caller', 'commercial', 'intro', 'bumper', 'newsWeather'] as const) {
    assert.equal(previousForBreak(true, kind, song), previousForBreak(true, kind))
    assert.equal(previousForBreak(true, kind, song), undefined)
    assert.equal(previousForBreak(false, kind, song), song)
  }
  assert.equal(previousForBreak(true, 'songTalk', song), song)
  assert.equal(previousForBreak(true, 'songTalk'), undefined)
})

test('cold starts and skips allow time to write and record a real break', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const pending = new Promise<BreakPlan>(resolve => setTimeout(() => resolve(plan), 9800))
  const playback = awaitPaulBreak(pending, false, true)
  t.mock.timers.tick(9800)
  assert.equal(await playback, plan)
  const stalled = awaitPaulBreak(new Promise(() => {}), false, true)
  t.mock.timers.tick(18000)
  assert.equal(await stalled, null)
})

test('a late or incomplete break yields to music, locked playback takes only ready audio', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const late = awaitPaulBreak(new Promise(() => {}), false, false)
  t.mock.timers.tick(2500)
  assert.equal(await late, null)
  assert.equal(await awaitPaulBreak(new Promise(() => {}), true, false), null)
  assert.equal(await awaitPaulBreak(Promise.resolve(plan), true, false), plan)
  const partial: BreakPlan = { ...plan, segments: [...plan.segments!, { speaker: 'caller', text: 'Hi' }] }
  assert.equal(await awaitPaulBreak(Promise.resolve(partial), false, false), null)
})

test('a failed recording waits for the other takes and retries only missing voices once', async () => {
  const takes: BreakSegment[] = [
    { speaker: 'spot', text: '', audioUrl: 'blob:ring' },
    { speaker: 'dj', text: 'Hello' },
    { speaker: 'caller', text: 'Hi' },
    { speaker: 'dj', text: 'Goodbye' },
  ]
  const attempts: string[] = []
  await recordTakes(takes, true, async take => {
    attempts.push(take.text)
    if (take.audioUrl) return
    if (take.text === 'Hi' && attempts.length === 3) throw new Error('network')
    if (take.text === 'Goodbye') return
    await new Promise(resolve => setImmediate(resolve))
    take.audioUrl = 'blob:voice'
  })
  assert.deepEqual(attempts, ['', 'Hello', 'Hi', 'Goodbye', 'Hi', 'Goodbye'])
  assert.equal(takes[2].audioUrl, 'blob:voice')
  assert.equal(takes[3].audioUrl, undefined)
})
