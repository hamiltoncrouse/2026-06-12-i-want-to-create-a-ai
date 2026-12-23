import { test } from 'node:test'
import assert from 'node:assert/strict'
import { duckForSpeech, readEnvelope, speechLevel } from '../src/speechLevels.ts'

test('speech fader anticipates words and holds over short pauses', () => {
  const frames = new Uint8Array(50)
  frames[25] = 175
  const levels = readEnvelope(Buffer.from(frames).toString('base64'))!
  assert.equal(speechLevel(levels, 0.87), 0)
  assert.equal(speechLevel(levels, 0.93), 1)
  assert.equal(speechLevel(levels, 1.13), 1)
  assert.equal(speechLevel(levels, 1.17), 0)
  assert.equal(readEnvelope(null), undefined)
  assert.equal(readEnvelope('??'), undefined)
})

test('music dips quickly under speech then rises gradually through a pause', () => {
  const under = duckForSpeech(0.42, 1, 90)
  assert.ok(under >= 0.19 && under < 0.21)
  assert.ok(duckForSpeech(under, 0, 90) < 0.27)
  assert.ok(duckForSpeech(under, 0, 600) > 0.38)
  assert.ok(duckForSpeech(0.42, 0.5, 90) > under)
})
