import { test } from 'node:test'
import assert from 'node:assert/strict'
import { selectBreakKind } from '../src/data.ts'

test('Paul talks about the first record and every third scheduled break thereafter', () => {
  const scheduled = Array.from({ length: 8 }, (_, i) => selectBreakKind(i, 'sir-paul'))
  assert.deepEqual(scheduled, [
    'intro', 'songTalk', 'caller', 'commercial', 'songTalk', 'newsWeather', 'bumper', 'songTalk',
  ])
  assert.equal(selectBreakKind(2, 'johnny-london'), 'bumper')
})
