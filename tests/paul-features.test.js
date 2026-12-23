import { test } from 'node:test'
import assert from 'node:assert/strict'
import handler from '../api/dj-break.js'
import { paulTrivia } from '../lib/paul-trivia.js'

async function write(fields) {
  let plan
  await handler({ method: 'POST', body: { dj: { id: 'sir-paul', callsign: 'WORD' },
    nextTrack: { title: 'Help!' }, ...fields } },
  { status(n) { assert.equal(n, 200); return this }, json(data) { plan = data } })
  assert.ok(plan.broadcastId)
  assert.equal(plan.segments.map(s => s.text).join(' '), plan.script)
  return plan
}

test('the contest withholds the answer, honours real calls and resolves a silent phone line', async () => {
  const question = await write({ kind: 'bumper', feature: 'trivia',
    continuity: { triviaIds: paulTrivia.filter(q => q.id !== 'rigby').map(q => q.id) } })
  assert.equal(question.contest.id, 'rigby')
  assert.doesNotMatch(JSON.stringify(question), /eight|double string quartet|thebeatles\.com/i)
  const fields = { kind: 'caller', feature: 'result', contestId: question.contest.id }
  for (const text of ['', 'Seven', 'Not eight']) {
    const miss = await write({ ...fields, listenerCall: { text } })
    assert.equal(miss.solved, false)
    assert.equal(miss.segments[1].text, text)
    assert.equal(miss.evidence.length, 0)
    assert.match(miss.script, /still open/)
  }
  const win = await write({ ...fields, listenerCall: { text: 'I think it’s eight.' } })
  assert.equal(win.solved, true)
  assert.equal(win.segments[1].text, 'I think it’s eight.')
  assert.match(win.script, /Help! is for you/)
  assert.equal(win.evidence.length, 1)
  const played = await write(fields)
  assert.equal(played.solved, true)
  assert.deepEqual(played.segments.map(s => s.speaker), ['dj', 'caller', 'dj'])
  assert.match(played.segments[1].text, /Eight/)
})

test('news has an attributed story and title or becomes a normal report, promos stay on the schedule', async t => {
  const oldKey = process.env.OPENAI_API_KEY
  process.env.OPENAI_API_KEY = 'test'
  t.after(() => { if (oldKey) process.env.OPENAI_API_KEY = oldKey
    else delete process.env.OPENAI_API_KEY })
  const inputs = []
  const source = 'https://www.bbc.co.uk/news/articles/test'
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (url.startsWith('https://feeds.bbci.co.uk')) {
      return new Response('<item><title>Giant carrot wins world record</title><description>A gardener won.</description><link>' +
        source + '</link><pubDate>' + new Date().toUTCString() + '</pubDate></item>')
    }
    if (!url.startsWith('https://api.openai.com')) return new Response('')
    const input = JSON.parse(JSON.parse(options.body).input)
    inputs.push(input)
    return Response.json({ output_text: JSON.stringify({ kind: input.kind, segments: [
      { speaker: 'dj', text: input.context?.story ? 'A gardener has a record carrot.' : 'Here we go.' },
    ] }) })
  })
  const fields = { kind: 'newsWeather', feature: 'weird' }
  const first = await write(fields)
  assert.equal(first.feature, 'weird')
  assert.match(first.script, /^Sir Paul’s News of the Weird\. This one’s from BBC News\./)
  assert.equal(first.evidence[0].source, source)
  assert.equal(inputs[0].context.story.title, 'Giant carrot wins world record')
  const empty = await write({ ...fields, continuity: { storyIds: [first.storyId] } })
  assert.equal(empty.feature, undefined)
  assert.doesNotMatch(empty.script, /Weird/)
  const teaser = await write({ kind: 'intro', upcoming: 'trivia' })
  assert.match(teaser.script, /music (quiz|question)/)
  assert.ok(teaser.promoted)
  const unbooked = await write({ kind: 'intro', upcoming: 'bogus' })
  assert.equal(unbooked.promoted, undefined)
  assert.equal(inputs.at(-1).promo, undefined)
  const other = await write({ ...fields, dj: { id: 'dex-monroe' } })
  assert.equal(other.feature, undefined)
})
