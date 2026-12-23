// One independently checkable answer per question. Only the question should
// go to the opening link. Keep the answer and the aside for the call back.
export const paulTrivia = [
  {
    id: 'floyd',
    question: 'What sort of animal floated above Battersea Power Station on the cover of Pink Floyd’s Animals?',
    answer: 'A pig', aliases: ['pig', 'the pig', 'an inflatable pig', 'inflatable pig', 'a flying pig', 'flying pig', 'Algie', 'Algie the pig'],
    detail: 'They called him Algie. He got loose at the photo shoot and made a bid for Heathrow.',
    source: 'https://www.pinkfloyd.com/celebrating-50-years-since-pink-floyd-pig-algie-flew-over-battersea-power-station/',
  },
  {
    id: 'beach',
    question: 'Which Beach Boys album opens with Wouldn’t It Be Nice on side one and God Only Knows on side two?',
    answer: 'Pet Sounds', aliases: ['Pet Sounds by the Beach Boys', 'the Beach Boys Pet Sounds'],
    detail: 'Imagine getting both on one little single. God Only Knows was on the flip.',
    source: 'https://thebeachboys.com/blogs/news/spotlight-wouldn-t-it-be-nice',
  },
  {
    id: 'joni',
    question: 'Joni Mitchell put California, River and A Case of You on one album. What colour gives it its name?',
    answer: 'Blue', aliases: ['the colour blue', 'the color blue', 'Blue by Joni Mitchell'],
    detail: 'River runs straight into A Case of You. Give yourself time for both.',
    source: 'https://store.jonimitchell.com/products/blue-atmos-blu-ray',
  },
  {
    id: 'rigby',
    question: 'How many string players did George Martin arrange for on our original recording of Eleanor Rigby?',
    answer: 'Eight', aliases: ['8', 'eight players', '8 players', 'eight string players', '8 string players', 'a double string quartet', 'two string quartets'],
    detail: 'A double string quartet. Quite a crowd to get such a lonely sound.',
    source: 'https://www.thebeatles.com/eleanor-rigby',
  },
  {
    id: 'motown',
    question: 'Down in Motown’s Studio A, what was the collective name for the musicians backing all those singers?',
    answer: 'The Funk Brothers', aliases: ['Funk Brothers', 'the Funk Bros', 'Funk Bros'],
    detail: 'Their bit of Studio A had a nickname of its own. The Snake Pit.',
    source: 'https://www.motownmuseum.org/legacy/',
  },
  {
    id: 'aretha',
    question: 'Who put out the original version of Respect two years before Aretha Franklin recorded hers?',
    answer: 'Otis Redding', aliases: ['Otis', 'Redding', 'Otis Reading'],
    detail: 'Otis wrote it too. His came out on Stax in sixty-five.',
    source: 'https://blogs.loc.gov/loc/2018/08/aretha-franklin-and-respect/',
  },
  {
    id: 'who',
    question: 'The Who gave us Pinball Wizard as a little taste of which rock opera?',
    answer: 'Tommy', aliases: ['Tommy by the Who', 'the Who’s Tommy'],
    detail: 'They gave the game away on the American picture sleeve. The title was right there.',
    source: 'https://www.thewho.com/music/pinball-wizard/',
  },
  {
    id: 'dylan',
    question: 'Bob Dylan called his album Highway something Revisited. Which number fills the gap?',
    answer: 'Sixty-one', aliases: ['61', 'Highway 61', 'Highway sixty-one', 'Highway 61 Revisited', 'Highway sixty-one Revisited'],
    detail: 'That road starts with Like a Rolling Stone and ends on Desolation Row.',
    source: 'https://www.bobdylan.com/albums/highway-61-revisited/',
  },
  {
    id: 'queen',
    question: 'Which Queen studio album put Bohemian Rhapsody immediately before God Save the Queen?',
    answer: 'A Night at the Opera', aliases: ['Night at the Opera', 'Queen’s A Night at the Opera'],
    detail: 'Their fourth studio album. How do you follow Bohemian Rhapsody? With the national anthem, apparently.',
    source: 'https://store-au.queenonline.com/collections/a-night-at-the-opera',
  },
  {
    id: 'carole',
    question: 'Carole King shares the cover of Tapestry with a pet called Telemachus. What kind of animal was he?',
    answer: 'A cat', aliases: ['cat', 'the cat', 'her cat', 'a kitty', 'a pussycat'],
    detail: 'Carole stitched that tapestry herself. I’d have had a job keeping the cat off the wool.',
    source: 'https://www.caroleking.com/news/45th-anniversary-tapestry-release',
  },
  {
    id: 'hendrix',
    question: 'Which guitarist famously set a Fender Stratocaster alight at Monterey Pop in nineteen sixty-seven?',
    answer: 'Jimi Hendrix', aliases: ['Hendrix', 'Jimmy Hendrix', 'Jimi Hendricks', 'Jimmy Hendricks'],
    detail: 'There’s Jimi on his knees beside it. I’d have been looking for a bucket.',
    source: 'https://www.jimihendrix.com/hu/editorial/american-landing-the-jimi-hendrix-experience-live-at-monterey-international-pop-festival/',
  },
  {
    id: 'bowie',
    question: 'In the full title of David Bowie’s Ziggy Stardust album, which planet do the Spiders come from?',
    answer: 'Mars', aliases: ['the planet Mars', 'planet Mars', 'from Mars', 'the Spiders from Mars'],
    detail: 'Five Years is the first track. You have to wait till track nine for Ziggy Stardust itself.',
    source: 'https://www.davidbowie.com/the-rise-and-fall-of-ziggy-stardust-and-the-spiders-from-mars',
  },
  {
    id: 'dolly',
    question: 'Which Dolly Parton song took inspiration from a red-haired bank teller who took a shine to Dolly’s husband?',
    answer: 'Jolene', aliases: ['Jolene by Dolly Parton', 'Dolly Parton’s Jolene'],
    detail: 'The chap in the middle of all that was Carl Dean, Dolly’s husband.',
    source: 'https://www.dollyparton.com/news/remembering-carl-dean-dolly-partons-beloved-husband',
  },
  {
    id: 'fleetwood',
    question: 'Which Fleetwood Mac studio album gave us Dreams and Go Your Own Way in nineteen seventy-seven?',
    answer: 'Rumours', aliases: ['Rumors', 'Rumours by Fleetwood Mac', 'Rumors by Fleetwood Mac'],
    detail: 'Gold Dust Woman’s on there as well. They weren’t exactly short of tunes.',
    source: 'https://media.rhino.com/press-release/fleetwood-mac-1975-1987',
  },
  {
    id: 'miles',
    question: 'Two words, and they sound a bit cheeky. What’s the opening track on Kind of Blue by Miles Davis?',
    answer: 'So What', aliases: ['So What by Miles Davis'],
    detail: 'And Freddie Freeloader comes next. I’d have gone for that one on cheek alone.',
    source: 'https://milesdavis.com/albums/kind-of-blue/',
  },
  {
    id: 'satellite',
    question: 'Which Beatles single did we first perform on the worldwide television programme Our World in June sixty-seven?',
    answer: 'All You Need Is Love', aliases: ['All You Need Is Love by the Beatles', 'the Beatles All You Need Is Love'],
    detail: 'We did it by satellite in June. The single was in the shops in July.',
    source: 'https://www.thebeatles.com/all-you-need-love-0',
  },
]

function words(text) {
  return text.normalize('NFKD').toLowerCase().replace(/\p{M}|['’]/gu, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
}

// Match one complete guess. Strip conversational framing, never search for
// a word anywhere in a transcript ("not Blue" and "Blue or Red" both lose).
const opener = /^(?:(?:hello|hi|hey|hiya|morning|well|erm|um|uh|right|yes|yeah|sir paul|paul) )+/
const intro = /^(?:im|this is|its) [a-z]+(?: (?:from|in) [a-z]+(?: [a-z]+)?)? (?:and )?(?=(?:i think|my answer|my guess|the answer|is it|its|it is) )/
const guess = /^(?:(?:i think|i reckon|i believe|ill say|ill go with|im going with|must be|it must be|its|it is|is it|was it|thats|that was|could it be|that would be|my guess is|my answer is|the answer is|the answers) )+/
const close = /(?: (?:paul|sir paul|i think|i reckon|please|thanks|thank you|cheers|isnt it|right))+$/

export function answersTrivia(item, text) {
  if (!item?.answer || typeof text !== 'string' || text.length > 500) return false
  const answer = words(text).replace(opener, '').replace(intro, '').replace(guess, '').replace(close, '')
  return [item.answer, ...item.aliases].some(alias => words(alias) === answer)
}
