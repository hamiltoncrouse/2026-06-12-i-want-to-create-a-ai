import { test } from 'node:test'
import assert from 'node:assert/strict'
import { selectBreakKind } from '../src/data.ts'
import { createPaulShow, queuedForBreak, slotKind, type PaulSlot } from '../src/paulShow.ts'
import type { BreakPlan } from '../src/types.ts'

test('venue and co-host overrides keep the original rotation', () => {
  const scheduled = Array.from({ length: 8 }, (_, i) => selectBreakKind(i, 'sir-paul'))
  assert.deepEqual(scheduled, [
    'intro', 'songTalk', 'caller', 'commercial', 'songTalk', 'newsWeather', 'bumper', 'songTalk',
  ])
  assert.equal(selectBreakKind(2, 'johnny-london'), 'bumper')
})

const plan = (slot: PaulSlot): BreakPlan => ({
  kind: slotKind(slot), source: 'station', title: slot, tease: '', script: slot,
  promoted: true,
  ...(slot === 'trivia' ? { contest: { id: 'rigby', question: 'How many?' }, feature: slot } : {}),
  ...(slot === 'result' ? { solved: true, feature: slot } : {}),
})

test('the running order varies, remains stable on preload and delivers every teaser', () => {
  const adPositions = new Set<number>(), callPositions = new Set<number>()
  let seed = 55
  const random = () => (seed = seed * 16807 % 2147483647) / 2147483647
  const show = createPaulShow(random)
  const history: PaulSlot[] = []
  const promos: [number, PaulSlot][] = []
  for (let i = 0; i <= 2400; i++) {
    const peek = show.peek()
    const { slot, upcoming } = peek
    show.aired({ ...plan(slot), title: 'Standby liner' }, false)
    show.aired(plan('caller'), true)
    assert.deepEqual(show.peek(), peek)
    if (upcoming) promos.push([i, upcoming])
    if (!i) assert.equal(slot, 'intro')
    else assert.equal(slot === 'songTalk', (i - 1) % 3 === 0)
    if (slot === 'commercial') {
      assert.ok(!history.slice(-3).includes(slot))
      adPositions.add(i % 12)
    }
    if (slot === 'caller') callPositions.add(i % 12)
    if (slot === 'result') {
      assert.equal(history.at(-1), 'trivia')
      assert.equal(peek.contest?.id, 'rigby')
      show.aired({ ...plan(slot), solved: false }, true)
      assert.deepEqual(show.peek(), peek)
    } else assert.equal(peek.contest, undefined)
    history.push(slot)
    show.aired(plan(slot), false)
    if (i && i % 12 === 0) {
      const block = history.slice(-12)
      assert.equal(block.filter(s => s === 'commercial').length, 2)
      for (const s of ['trivia', 'result', 'caller', 'weird', 'newsWeather', 'bumper'] as const)
        assert.equal(block.filter(slot => slot === s).length, 1)
    }
  }
  assert.ok(adPositions.size >= 6 && callPositions.size >= 6)
  assert.ok(promos.length > 200)
  for (const [index, target] of promos) {
    if (index + 4 < history.length) assert.ok(history.slice(index + 1, index + 5).includes(target))
  }
})

test('the earliest recorded call takes priority over text messages', () => {
  const texts = [1, 2, 3].map(id => ({ id: String(id), text: 'Hi', at: '' }))
  const recording = { id: 'first', audioUrl: 'blob:first', text: 'Eight', at: '' }
  const queue = [...texts, recording, { ...recording, id: 'later' }]
  assert.deepEqual(queuedForBreak(queue, true), [recording])
  assert.deepEqual(queuedForBreak(queue, false), texts)
})
