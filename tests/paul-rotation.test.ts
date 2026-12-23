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
    show.aired({ ...plan(slot), extended: peek.pace === 'extended' }, false)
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

test('Paul spaces out longer stories and calls without extending every break or rerolling on preload', () => {
  let seed = 55
  const show = createPaulShow(() => (seed = seed * 16807 % 2147483647) / 2147483647)
  const extended: number[] = []
  const kinds = new Set<PaulSlot>()
  const intervals = new Set<number>()
  let brief = 0
  for (let i = 0; i < 2400; i++) {
    const current = show.peek()
    const { slot, pace, upcoming } = current
    show.aired(plan('caller'), true)
    assert.deepEqual(show.peek(), current)
    if (pace !== 'regular') assert.equal(upcoming, undefined)
    if (pace === 'brief') {
      assert.equal(slot, 'songTalk')
      brief++
    }
    if (pace === 'extended') {
      if (extended.length) {
        const distance = i - extended.at(-1)!
        assert.ok(distance >= 6 && distance <= 15)
        intervals.add(distance)
      }
      extended.push(i)
      kinds.add(slot)
    }
    show.aired({ ...plan(slot), extended: pace === 'extended' }, false)
  }
  assert.deepEqual(kinds, new Set(['songTalk', 'caller']))
  assert.ok(extended.length > 190 && extended.length < 280)
  assert.ok(brief > 90 && brief < 200)
  assert.ok(intervals.size >= 6)
})

test('a short skip intro leaves room for a story soon after', () => {
  const show = createPaulShow(() => 0)
  show.aired(plan('intro'), false)
  assert.equal(show.peek().pace, 'extended')
  show.aired(plan('songTalk'), false)
  assert.equal(show.peek().pace, 'regular')
  show.aired(plan(show.peek().slot), false)
  if (show.peek().slot !== 'caller') show.aired(plan(show.peek().slot), false)
  assert.equal(show.peek().pace, 'extended')
})

test('the earliest recorded call takes priority over text messages', () => {
  const texts = [1, 2, 3].map(id => ({ id: String(id), text: 'Hi', at: '' }))
  const recording = { id: 'first', audioUrl: 'blob:first', text: 'Eight', at: '' }
  const queue = [...texts, recording, { ...recording, id: 'later' }]
  assert.deepEqual(queuedForBreak(queue, true), [recording])
  assert.deepEqual(queuedForBreak(queue, false), texts)
})
