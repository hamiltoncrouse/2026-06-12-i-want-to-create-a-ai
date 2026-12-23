import { test } from 'node:test'
import assert from 'node:assert/strict'
import { openingBreak, prepareTransition, previousForBreak, readyBreak, recordTakes, waitForMusic } from '../src/breakPreparation.ts'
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

test('only Paul’s song commentary prepares an extra intro for a skip', () => {
  const calls: unknown[][] = []
  const request = (...args: unknown[]) => calls.push(args)
  prepareTransition(request, true, 5, 'songTalk', 3)
  prepareTransition(request, true, 8, 'caller', 5)
  prepareTransition(request, false, 1, 'songTalk', 8)
  assert.deepEqual(calls, [[5, 'songTalk', 3], [5, 'songTalk'], [8, 'caller', 5], [1, 'songTalk', 8]])
})

test('cold starts allow time to write and record a real break', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const pending = new Promise<BreakPlan>(resolve => setTimeout(() => resolve(plan), 9800))
  const playback = openingBreak(pending)
  t.mock.timers.tick(9800)
  assert.equal(await playback, plan)
  const stalled = openingBreak(new Promise(() => {}))
  t.mock.timers.tick(18000)
  assert.equal(await stalled, null)
})

test('handoffs never wait for the network and prefer a complete back-announce when available', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const stalled = new Promise<BreakPlan>(() => {})
  const fresh = { ...plan, title: 'Fresh intro' }
  assert.equal(await readyBreak(stalled), null)
  assert.equal(await readyBreak(Promise.resolve(plan), Promise.resolve(fresh)), plan)
  assert.equal(await readyBreak(stalled, Promise.resolve(fresh)), fresh)
  const partial: BreakPlan = { ...plan, segments: [...plan.segments!, { speaker: 'caller', text: 'Hi' }] }
  assert.equal(await readyBreak(Promise.resolve(partial)), null)
})

test('a skip waiting for music can be cancelled or released by the buffer', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const audio = Object.assign(new EventTarget(), {readyState: 0, networkState: 2}) as HTMLAudioElement
  for (const action of ['canplay', 'abort', 'timeout']) {
    const controller = new AbortController()
    let done = false
    const handoff = waitForMusic(audio, controller.signal).then(() => { done = true })
    await Promise.resolve()
    assert.equal(done, false)
    if (action === 'abort') controller.abort()
    else if (action === 'canplay') audio.dispatchEvent(new Event('canplay'))
    else t.mock.timers.tick(3000)
    await handoff
    assert.equal(done, true)
  }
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
