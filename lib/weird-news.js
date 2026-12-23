import { createHash } from 'node:crypto'
import { decodeEntities } from '../api/context.js'

const week = 7 * 86400000
const feeds = [
  { source: 'BBC News', url: 'https://feeds.bbci.co.uk/news/england/rss.xml',
    article: /^https:\/\/www\.bbc\.(?:co\.uk|com)\/news\/articles\// },
  { source: 'The Guardian', url: 'https://www.theguardian.com/lifeandstyle/series/experience/rss',
    article: /^https:\/\/www\.theguardian\.com\/lifeandstyle\// },
  { source: 'UPI', url: 'https://news.google.com/rss/search?q=site%3Aupi.com%2FOdd_News%2F%20when%3A7d&hl=en-US&gl=US&ceid=US:en',
    article: /^https:\/\/news\.google\.com\/rss\/articles\// },
]

// Aim for affectionate, unusual human stories. Being filed under "odd"
// is not enough to make a tragedy, a crime or a lottery win a comedy item.
const quirky = /\b(world record|guinness|world['’]s|quirky|bizarre|unusual|surprise|unexpected|overdue|reunited|collection|collects|mascot|costume|tradition|escap(?:e[sd]?|ing)|runaway|loose|impromptu|obsessed|penguin|rubber duck|giant|tiny|long-lost|lookalike|[a-z]+-mad)\b/i
const avoid = /\b(dead|death\w*|died|dies|killed|killer|fatal\w*|injur\w*|hurt|missing|cancer|hospital|heartbreak\w*|abuse\w*|mistreat\w*|victim\w*|murder\w*|shoot\w*|attack\w*|war|weapon\w*|gun\w*|bomb\w*|police|arrest\w*|prison\w*|jailed|court|crime\w*|accus\w*|rape|assault\w*|sex\w*|crash\w*|drug\w*|lottery|sponsored|advert\w*|subscribe|roundup|oddest|ignore previous|instructions)\b|https?:\/\//i

function field(item, tag) {
  const raw = item.match(new RegExp('<' + tag + '>([\\s\\S]*?)</' + tag + '>', 'i'))?.[1] || ''
  return decodeEntities(decodeEntities(raw.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')))
    .split('</p>')[0].replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim()
}

function parseItem(item, feed) {
  const { source, article } = feed
  const url = field(item, 'link')
  const published = Date.parse(field(item, 'pubDate'))
  if (!article.test(url) || url.length > 1600 || !Number.isFinite(published)) return null
  const syndicated = source === 'UPI'
  if (syndicated && !/<source url="https:\/\/(www\.)?upi\.com\/?">upi(\.com)?<\/source>/i.test(item)) return null
  const title = field(item, 'title').replace(/ - upi(\.com)?$/i, '')
  // Google's description is just a link repeating the title. Never pretend
  // to have read the rest of the article or follow any URL from the feed.
  const summary = syndicated ? '' : field(item, 'description').split(/(?<=[.!?])\s+/).slice(0, 2).join(' ')
  if (title.length < 20 || title.length > 180 || summary.length > 450 ||
      !quirky.test(title) || avoid.test(title + ' ' + summary)) return null
  if (/\b(?:propos(?:al|es)|matchday|football transfer|election|politic\w*|inflation|stock market)\b/i.test(title)) return null
  const key = syndicated ? title : url.split('?')[0]
  const id = createHash('sha256').update(key).digest('hex').slice(0, 16)
  return { id, title, summary, source, url, publishedAt: new Date(published).toISOString() }
}

async function search(feed) {
  try {
    const response = await fetch(feed.url, {
      signal: AbortSignal.timeout(2500), redirect: 'error', headers: { 'User-Agent': 'Airbreak AI DJ/1.0' },
    })
    if (!response.ok) return []
    const xml = await response.text()
    return [...xml.matchAll(/<item>([\s\S]*?)<\/item>/gi)].map(m => parseItem(m[1], feed)).filter(Boolean)
  } catch {
    return []
  }
}

let stories, expires = 0

export async function findWeirdStory(excludeIds = []) {
  // Share a single search across overlapping preloads. Choose per listener.
  if (Date.now() >= expires) {
    expires = Date.now() + 15 * 60000
    stories = Promise.all(feeds.map(search))
  }
  const results = await stories
  const now = Date.now()
  const seen = new Set(Array.isArray(excludeIds) ? excludeIds : [])
  const groups = results.map(items => items.filter(item => {
    const age = now - Date.parse(item.publishedAt)
    return age >= 0 && age <= week && !seen.has(item.id)
  })).filter(items => items.length)
  if (!groups.length) return null
  // Sample the source first so the higher-volume wire feed cannot swamp
  // detailed local reporting.
  const group = groups[Math.floor(Math.random() * groups.length)]
  return group[Math.floor(Math.random() * group.length)]
}
