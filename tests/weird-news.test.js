import { test } from 'node:test'
import assert from 'node:assert/strict'
import { findWeirdStory } from '../lib/weird-news.js'

const day = 86400000
const story = (title, summary, link, days = 0) =>
  '<item><title><![CDATA[' + title + ']]></title><description>' + summary +
  '</description><link>' + link + '</link><pubDate>' + new Date(Date.now() - days * day).toUTCString() +
  '</pubDate></item>'

test('weird news uses the public feeds only and never invents an item when recent stories run out', async t => {
  const bbc = 'https://www.bbc.co.uk/news/articles/one'
  const google = 'https://news.google.com/rss/articles/two'
  const requests = t.mock.method(globalThis, 'fetch', async url => {
    if (url.startsWith('https://www.theguardian.com/')) throw Error('feed unavailable')
    if (url.startsWith('https://feeds.bbci.co.uk/')) {
      return new Response([
        story('Penguin &amp; friends enter race', 'A &lt;b&gt;local&lt;/b&gt; race.', bbc),
        story('Giant cake wins world record', 'A chef claims victory.', bbc + '2', 8),
        story('Giant cube wins world record', '', bbc + '3', -1),
        story('Surprise in the village square', 'Police are investigating.', bbc + '4'),
        story('Surprise for local baker', 'Sponsored by our advertisers.', bbc + '5'),
        story('Ordinary council meeting underway', 'The agenda was published.', bbc + '6'),
        story('Giant carrot wins world record', '', 'https://www.bbc.co.uk.invalid/news/articles/bad'),
      ].join(''))
    }
    if (url.startsWith('https://news.google.com/rss/search?')) {
      const wire = story('Giant squash wins world record - upi', 'link', google)
        .replace('</item>', '<source url="https://www.upi.com">upi</source></item>')
      return new Response(wire + wire.replace('squash', 'marrow').replace('www.upi.com', 'example.org'))
    }
    throw Error('unexpected source')
  })
  const first = await findWeirdStory()
  const second = await findWeirdStory([first.id])
  assert.notEqual(first.id, second.id)
  assert.equal(await findWeirdStory([first.id, second.id]), null)
  assert.equal(requests.mock.callCount(), 3)
  const bySource = Object.fromEntries([first, second].map(result => [result.source, result]))
  assert.equal(bySource['BBC News'].title, 'Penguin & friends enter race')
  assert.equal(bySource['BBC News'].summary, 'A local race.')
  assert.equal(bySource['BBC News'].url, bbc)
  assert.equal(bySource.UPI.title, 'Giant squash wins world record')
  assert.equal(bySource.UPI.summary, '')
  assert.equal(bySource.UPI.url, google)
  assert.equal((await findWeirdStory([second.id])).id, first.id)
  assert.equal(new Date(first.publishedAt).toISOString(), first.publishedAt)
})
