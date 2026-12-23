import { test } from 'node:test'
import assert from 'node:assert/strict'
import { answersTrivia, paulTrivia } from '../lib/paul-trivia.js'

const item = id => paulTrivia.find(q => q.id === id)

test('each contest has a source, distinct key and a speakable answer', () => {
  assert.ok(paulTrivia.length >= 10)
  assert.equal(new Set(paulTrivia.map(q => q.id)).size, paulTrivia.length)
  for (const q of paulTrivia) {
    assert.equal(new URL(q.source).protocol, 'https:')
    assert.ok(q.question.endsWith('?') && q.answer && q.detail)
    for (const reply of [q.answer, ...q.aliases]) {
      assert.ok(answersTrivia(q, reply), reply)
      assert.ok(answersTrivia(q, 'Hi Paul, my answer is ' + reply + '!'), reply)
      assert.equal(paulTrivia.filter(other => answersTrivia(other, reply)).length, 1, reply)
    }
  }
})

test('recognises a spoken guess and brief introduction', () => {
  assert.ok(answersTrivia(item('motown'), 'Hello, Sir Paul! It’s Jane from Bootle. I think it’s the Funk Brothers.'))
  assert.ok(answersTrivia(item('who'), 'Hi Paul, this is Eric from New York and I think it’s Tommy.'))
  assert.ok(answersTrivia(item('floyd'), 'Hiya, Paul. Was it a pig?'))
  assert.ok(answersTrivia(item('rigby'), 'Eight, I reckon.'))
  assert.ok(answersTrivia(item('dylan'), 'Highway 61 Revisited!'))
  assert.ok(answersTrivia(item('fleetwood'), 'I’ll go with rumors, thanks Paul.'))
  assert.ok(answersTrivia(item('miles'), 'So WHAT?'))
})

test('an unanswered, negated, partial or multiple guess does not win', () => {
  for (const reply of [null, 8, '', 'Blueberry', 'not blue', 'red or blue', 'blue, no red', 'I don’t think it’s Blue', 'Blue is wrong', 'Blue '.repeat(500)]) {
    assert.equal(answersTrivia(item('joni'), reply), false)
  }
  assert.equal(answersTrivia(item('carole'), 'category'), false)
  assert.equal(answersTrivia(item('dylan'), '161'), false)
  assert.equal(answersTrivia(undefined, 'cat'), false)
})
