import { test, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import handler from '../api/dj-break.js'
import cardHandler from '../api/song-card.js'
import { validPaulBackSell } from '../lib/sir-paul.js'
const oldFetch = globalThis.fetch, env = { ...process.env }
afterEach(() => { globalThis.fetch = oldFetch; process.env = { ...env } })
const response = () => ({ headers: {}, setHeader(k, v) { this.headers[k] = v }, status(n) { this.code = n; return this }, json(value) { this.body = value; return this } })
test('writer gets craft instructions, library notes and host bits, and remembers what aired', async () => {
  process.env.OPENAI_API_KEY = 'test-only'
  process.env.VOICE_PROVIDER = 'elevenlabs'
  let request, bitId
  globalThis.fetch = async (_, options) => {
    request = JSON.parse(options.body)
    const input = JSON.parse(request.input)
    bitId = input.patter.material.find((item) => item.type === 'bit').id
    return new Response(JSON.stringify({ output_text: JSON.stringify({ kind: 'songTalk', title: 'Song', tease: '', showNote: '  The corner booth is betting on rain.  ', usedMaterialIds: ['miles-so-what:release', bitId, 'made-up'], segments: [{ speaker: 'dj', text: '[excited] Fifty-nine, Columbia, 30th Street. **Miles** counted this one off. [warm] Stay a while.' }] }) }))
  }
  const body = { kind: 'songTalk', dj: { id: 'dex-monroe', name: 'Dex' }, nextTrack: { artist: 'Miles Davis', title: 'So What', facts: ['Cut in two sessions.'], djNotes: 'Opens side one.' }, recentScripts: ['Evening. That was Ella, and here is Nat.'], continuity: { usedFactIds: ['miles-so-what:opener'], airedCount: 2 } }
  const res = response(); await handler({ method: 'POST', body }, res)
  assert.equal(res.code, 200); assert.equal(request.model, 'gpt-5.4-mini')
  assert.match(request.instructions, /HOW A REAL JOCK SOUNDS/); assert.match(request.instructions, /Never hype/)
  assert.match(request.instructions, /Shape of this break/); assert.match(request.instructions, /words total/)
  const input = JSON.parse(request.input)
  assert.deepEqual(input.nextTrack.facts, ['Cut in two sessions.']); assert.equal(input.nextTrack.djNotes, 'Opens side one.')
  assert.deepEqual(input.avoidOpeners, ['Evening. That was Ella, and'])
  assert(input.patter.material.some((item) => item.type === 'library'))
  assert(!input.patter.material.some((item) => item.id === 'miles-so-what:opener'))
  // The writer's own knowledge airs untouched; only delivery tags and markdown are tidied.
  assert.match(res.body.script, /Fifty-nine, Columbia, 30th Street\. Miles counted/)
  assert(!res.body.script.includes('[excited]')); assert(res.body.script.includes('[warm]'))
  assert.deepEqual(res.body.usedFactIds, ['miles-so-what:release']); assert.deepEqual(res.body.usedAnecdoteIds, [bitId])
  assert.equal(res.body.showNote, 'The corner booth is betting on rain.')
  assert.equal(res.body.evidence.length, 1); assert.equal(res.body.writerModel, 'gpt-5.4-mini'); assert(res.body.broadcastId)
})
test('an unavailable OPENAI_SCRIPT_MODEL falls back to the default writer', async () => {
  process.env.OPENAI_API_KEY = 'test-only'
  process.env.OPENAI_SCRIPT_MODEL = 'not-a-real-model'
  const models = []
  globalThis.fetch = async (_, options) => {
    const { model } = JSON.parse(options.body)
    models.push(model)
    if (model === 'not-a-real-model') return new Response('{"error":{"message":"model not found"}}', { status: 404 })
    return new Response(JSON.stringify({ output_text: JSON.stringify({ kind: 'songTalk', title: 'Song', tease: '', showNote: '', usedMaterialIds: [], segments: [{ speaker: 'dj', text: 'Here is one.' }] }) }))
  }
  const res = response(); await handler({ method: 'POST', body: { kind: 'songTalk', dj: { name: 'Custom' }, nextTrack: { artist: 'A', title: 'B' } } }, res)
  assert.deepEqual(models, ['not-a-real-model', 'gpt-5.4-mini'])
  assert.equal(res.body.source, 'openai'); assert.equal(res.body.writerModel, 'gpt-5.4-mini')
})
test('unknown music produces no claimed research and does not trigger external lookup', () => {
  const res = response()
  cardHandler({ method: 'GET', query: { artist: 'Unknown', title: 'Untitled' } }, res)
  assert.deepEqual(res.body, { card: null, coverage: 'no-reviewed-card' })
  assert.match(res.headers['Cache-Control'], /s-maxage/)
})

test('Sir Paul routes through Astra and keeps the current call when using the station backup', async () => {
  process.env.OPENAI_API_KEY = 'test-only'
  process.env.OPENAI_SCRIPT_MODEL = 'gpt-6.1-sol'
  const requests = []
  const heard = ['Fran is waiting by the ferry for her hat.', 'A fictional ad for spanners.']
  globalThis.fetch = async (_, options) => {
    const request = JSON.parse(options.body)
    requests.push(request)
    if (request.model === 'gpt-6.3-astra') throw new Error('timeout')
    return Response.json({ output_text: JSON.stringify({
      kind: 'newsWeather', showNote: 'Fran has her hat.',
      segments: [{ speaker: 'dj', text: 'Jean?' }, { speaker: 'reporter', text: 'Her hat is back!' }, { speaker: 'dj', text: 'Lovely.' }],
    }) })
  }
  const res = response()
  await handler({ method: 'POST', body: { kind: 'newsWeather', dj: { id: 'sir-paul', callsign: 'WORD' },
    thisShow: heard, recentScripts: ['Previous show', ...heard], model: 'ignore-client-model' } }, res)
  assert.deepEqual(requests.map(r => r.model), ['gpt-6.3-astra', 'gpt-6.1-sol'])
  assert.deepEqual(JSON.parse(requests[0].input).thisShow, heard)
  assert.equal(requests[0].input, requests[1].input)
  assert.deepEqual(res.body.segments.map(s => s.speaker), ['dj', 'reporter', 'dj'])
  assert.equal(res.body.writerModel, 'gpt-6.1-sol')
})

test('Paul reacts to the finished recording using its notes and retries a next-only link', async () => {
  process.env.OPENAI_API_KEY = 'test-only'
  process.env.OPENAI_SCRIPT_MODEL = 'gpt-6.1-sol'
  const requests = []
  const script = 'I love how those strings answer the voice. Eleanor Rigby, the Beatles. Now for Miles Davis, So What.'
  globalThis.fetch = async (_, options) => {
    requests.push(JSON.parse(options.body))
    return Response.json({ output_text: JSON.stringify({
      kind: 'songTalk', usedMaterialIds: ['beatles-eleanor-rigby:strings', 'miles-so-what:opener'],
      segments: [{ speaker: 'dj', text: requests.length === 1 ? 'Here is Miles Davis, So What.' : script }],
    }) })
  }
  const res = response()
  const body = { kind: 'songTalk', dj: { id: 'sir-paul' },
    previousTrack: { title: 'Eleanor Rigby', artist: 'The Beatles', album: 'Revolver',
      version: 'original studio recording', djNotes: 'Previous note' },
    nextTrack: { title: 'So What', artist: 'Miles Davis', djNotes: 'Next note' },
  }
  await handler({ method: 'POST', body }, res)
  assert.deepEqual(requests.map(r => r.model), ['gpt-6.3-astra', 'gpt-6.1-sol'])
  assert.match(requests[0].instructions, /Back-announce previousTrack by title and artist/)
  assert.match(requests[0].instructions, /personal, specific reaction/)
  const input = JSON.parse(requests[0].input)
  assert.equal(input.previousTrack.title, 'Eleanor Rigby')
  assert.equal(input.nextTrack.title, 'So What')
  assert.deepEqual(input.patter.material.filter(m => m.type === 'library').map(m => m.text), ['Previous note'])
  assert.deepEqual(res.body.usedFactIds, ['beatles-eleanor-rigby:strings'])
  assert.equal(res.body.script, script)
})

test('longer links drop the quick exit and promo, preserving the previous and next record IDs', async () => {
  process.env.OPENAI_API_KEY = 'test-only'
  const requests = []
  const script = 'That was Blue in Green, Miles Davis. I had my hand on the fader and I left it there. ' +
    'There’s a chap downstairs who whistles while he sorts the post. He stopped in the middle of an envelope. ' +
    'I thought he was listening. Then I realised he was waiting for the next note, just like me. ' +
    'Now here’s Tony Bennett, I Could Write a Book.'
  globalThis.fetch = async (_, options) => {
    requests.push(JSON.parse(options.body))
    return Response.json({ output_text: JSON.stringify({ kind: 'songTalk',
      segments: [{ speaker: 'dj', text: requests.length === 1 ? 'and '.repeat(125) + script : script }],
    }) })
  }
  const body = { kind: 'songTalk', dj: { id: 'sir-paul' }, pace: 'extended', upcoming: 'trivia',
    previousTrack: { title: 'Blue in Green', artist: 'Miles Davis' },
    nextTrack: { title: 'I Could Write a Book', artist: 'Tony Bennett' } }
  const res = response()
  await handler({ method: 'POST', body }, res)
  assert.equal(requests.length, 2)
  for (const request of requests) {
    assert.match(request.instructions, /70–95 words/)
    assert.doesNotMatch(request.instructions, /hit the title, get out|25–45 words/)
    assert.equal(JSON.parse(request.input).promo, undefined)
  }
  assert.equal(res.body.extended, true)
  assert.equal(res.body.script, script)
  assert.equal(res.body.segments.length, 1)
  for (const [fields, rule] of [
    [{ pace: 'brief' }, /15–23 words/],
    [{ pace: 'regular' }, /25–45 words/],
    [{ previousTrack: undefined }, /15–38 words/],
    [{ dj: { id: 'dex-monroe' } }, /Shape of this break/],
  ]) {
    const normal = response()
    await handler({ method: 'POST', body: { ...body, ...fields } }, normal)
    assert.match(requests.at(-1).instructions, rule)
    assert.equal(normal.body.extended, undefined)
  }
})

test('a longer fictional call keeps its pickup and five turns while a real call stays untouched', async () => {
  process.env.OPENAI_API_KEY = 'test-only'
  let request
  globalThis.fetch = async (_, options) => {
    request = JSON.parse(options.body)
    const recorded = Boolean(JSON.parse(request.input).listenerCall)
    const segments = ['dj', 'caller', 'dj', 'caller', 'dj'].slice(0, recorded ? 3 : 5)
      .map(speaker => ({ speaker, text: 'I thought I knew exactly what was in that box until I got it home.' }))
    return Response.json({ output_text: JSON.stringify({ kind: 'caller', segments }) })
  }
  const body = { kind: 'caller', dj: { id: 'sir-paul' }, pace: 'extended' }
  const res = response()
  await handler({ method: 'POST', body }, res)
  assert.match(request.instructions, /80–105 words/)
  assert.doesNotMatch(request.instructions, /40–65 words/)
  assert.equal(res.body.extended, true)
  assert.equal(res.body.segments[0].text, JSON.parse(request.input).pickup)
  assert.equal(res.body.segments.length, 5)
  const real = response()
  await handler({ method: 'POST', body: { ...body, listenerCall: { text: 'Hi Paul.' } } }, real)
  assert.doesNotMatch(request.instructions, /80–105 words/)
  assert.equal(real.body.extended, undefined)
  assert.equal(real.body.segments[1].text, 'Hi Paul.')
})

test('spoken IDs allow edition labels, numbers and punctuation without dropping the song', () => {
  const link = script => ({ kind: 'songTalk', segments: [{ speaker: 'dj', text: script }], script })
  const previous = { title: 'Summer of ’69 (Live)', artist: 'Bryan Adams' }
  assert.ok(validPaulBackSell(link('Summer of sixty-nine, Bryan Adams. Some title, that.'), previous))
  assert.ok(!validPaulBackSell(link('Bryan Adams. What a voice.'), previous))
  assert.ok(validPaulBackSell(link('Kinks, You Really Got Me.'), {
    title: 'You Really Got Me - Mono Mix', artist: 'The Kinks',
  }))
})

test('Paul never back-announces an empty slot or a library placeholder', async () => {
  process.env.OPENAI_API_KEY = 'test-only'
  const requests = []
  globalThis.fetch = async (_, options) => {
    requests.push(JSON.parse(options.body))
    return Response.json({ output_text: JSON.stringify({ kind: 'songTalk',
      segments: [{ speaker: 'dj', text: 'Here comes So What.' }],
    }) })
  }
  for (const previousTrack of [null, { title: 'Untitled Track', artist: 'Unknown Artist' }]) {
    const res = response()
    await handler({ method: 'POST', body: { kind: 'songTalk', dj: { id: 'sir-paul' }, previousTrack,
      nextTrack: { title: 'So What', artist: 'Miles Davis' } } }, res)
    assert.equal(res.body.source, 'openai')
    const request = requests.at(-1)
    assert.equal(JSON.parse(request.input).previousTrack, null)
    assert.doesNotMatch(request.instructions, /Back-announce previousTrack/)
    assert.ok(JSON.parse(request.input).patter.material.some(m => m.id === 'miles-so-what:opener'))
  }
})

test('a failed writer preserves the previous ID without inventing credits', async () => {
  delete process.env.OPENAI_API_KEY
  const res = response()
  await handler({ method: 'POST', body: { kind: 'songTalk', dj: { id: 'sir-paul' },
    previousTrack: { title: 'Blue in Green', artist: 'Unknown Artist' },
    nextTrack: { title: 'So What' } } }, res)
  assert.equal(res.body.script, 'You just heard Blue in Green. Up next, So What.')
})

test('Paul reads the second and fifth ads solo. The others keep the announcer.', async () => {
  process.env.OPENAI_API_KEY = 'test-only'
  const produced = ['imaging', 'dj', 'imaging']
  const expected = [produced, ['dj'], produced, produced, ['dj'], produced]
  const prompts = []
  globalThis.fetch = async (_, options) => {
    const { instructions } = JSON.parse(options.body)
    prompts.push(instructions)
    const roles = instructions.includes('live sponsor read') ? ['dj'] : produced
    return Response.json({ output_text: JSON.stringify({ kind: 'commercial',
      segments: roles.map(speaker => ({ speaker, text: 'A word from our shop.' })),
    }) })
  }
  for (const [commercialCount, roles] of expected.entries()) {
    const res = response()
    const body = { dj: { id: 'sir-paul' }, kind: 'commercial', continuity: { commercialCount } }
    await handler({ method: 'POST', body }, res)
    assert.equal(res.body.source, 'openai')
    assert.deepEqual(res.body.segments.map(s => s.speaker), roles)
    assert.equal(prompts[commercialCount].includes('imaging, dj, imaging'), roles === produced)
  }
})

test('a stray announcer cannot turn a solo read into a produced ad, even on fallback', async () => {
  process.env.OPENAI_API_KEY = 'test-only'
  globalThis.fetch = async () => Response.json({ output_text: JSON.stringify({
    kind: 'commercial', segments: [{ speaker: 'imaging', text: 'Try this.' }],
  }) })
  const res = response()
  const body = { dj: { id: 'sir-paul' }, kind: 'commercial', continuity: { commercialCount: 1 } }
  await handler({ method: 'POST', body }, res)
  assert.equal(res.body.source, 'fallback')
  assert.deepEqual(res.body.segments.map(s => s.speaker), ['dj'])
  assert.equal(res.body.script, res.body.segments[0].text)
})

test('Paul cannot know about Maureen or her book before she speaks', async () => {
  process.env.OPENAI_API_KEY = 'test-only'
  const segments = [
    { speaker: 'dj', text: 'Go on, Maureen. What’s it say?' },
    { speaker: 'caller', text: 'Maureen in Crosby. I bought a second-hand book signed “To Maureen, all my love, Alan.”' },
    { speaker: 'dj', text: 'Are you looking for Alan?' },
    { speaker: 'caller', text: 'I’m married to an Alan. I’m checking his handwriting.' },
    { speaker: 'dj', text: 'Good luck, Alan. Maureen, here’s Tony Bennett, I Could Write a Book.' },
  ]
  const recentScripts = []
  globalThis.fetch = async (_, options) => {
    const request = JSON.parse(options.body)
    assert.match(request.instructions, /introduces herself by name/)
    assert.match(request.instructions, /No Jean/)
    assert.ok(!recentScripts.includes(JSON.parse(request.input).pickup))
    return Response.json({ output_text: JSON.stringify({ kind: 'caller', segments }) })
  }
  for (let i = 0; i < 2; i++) {
    const res = response()
    await handler({ method: 'POST', body: { kind: 'caller', dj: { id: 'sir-paul' }, recentScripts } }, res)
    assert.equal(res.body.writerModel, 'gpt-6.3-astra')
    const [pickup, ...conversation] = res.body.segments
    assert.doesNotMatch(pickup.text, /Maureen|book|Alan|what’s it say/i)
    assert.deepEqual(conversation, segments.slice(1))
    assert.equal(res.body.script, res.body.segments.map(s => s.text).join(' '))
    recentScripts.push(pickup.text)
  }
})

test('Paul rejects a stray reporter turn and retries with a clean phone exchange', async () => {
  process.env.OPENAI_API_KEY = 'test-only'
  process.env.OPENAI_SCRIPT_MODEL = 'gpt-6.1-sol'
  const segments = [
    { speaker: 'dj', text: 'Hello' }, { speaker: 'caller', text: 'For my mum.' },
    { speaker: 'dj', text: 'For your mum, then.' },
  ]
  let attempts = 0
  globalThis.fetch = async () => Response.json({ output_text: JSON.stringify({
    kind: 'caller', segments: ++attempts === 1 ? [...segments, { speaker: 'reporter', text: 'Jean here.' }] : segments,
  }) })
  const res = response()
  await handler({ method: 'POST', body: { kind: 'caller', dj: { id: 'sir-paul' }, listenerCall: { text: 'For my mum.' } } }, res)
  assert.equal(res.body.writerModel, 'gpt-6.1-sol')
  assert.deepEqual(res.body.segments.map(s => s.speaker), ['dj', 'caller', 'dj'])
})

test('recorded callers keep their own words, other hosts stay on the station model', async () => {
  process.env.OPENAI_API_KEY = 'test-only'
  process.env.OPENAI_SCRIPT_MODEL = 'gpt-6.1-sol'
  globalThis.fetch = async () => Response.json({ output_text: JSON.stringify({ kind: 'caller',
    segments: [{ speaker: 'dj', text: 'Hello' }, { speaker: 'caller', text: 'Fake' }, { speaker: 'dj', text: 'Cheers' }],
  }) })
  for (const id of ['sir-paul', 'johnny-london']) {
    const res = response()
    await handler({ method: 'POST', body: { kind: 'caller', dj: { id }, listenerCall: { text: 'For my mum.' } } }, res)
    assert.equal(res.body.writerModel, id === 'sir-paul' ? 'gpt-6.3-astra' : 'gpt-6.1-sol')
    assert.equal(res.body.script, id === 'sir-paul' ? "Hello, you're on the air. For my mum. Cheers" : 'Hello For my mum. Cheers')
  }
})
