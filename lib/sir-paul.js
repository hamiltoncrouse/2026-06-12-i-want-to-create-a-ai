// Preserve the live DJ's voice and music choices. The other parts come from
// the Liverpool audition cast. A returning character keeps the same voice.
export const paulCast = {
  caller: 'pFZP5JQG7iQjIQuC4Bku', // Lily
  reporter: 'Xb7hH8MSUJpSbSDYk0k2', // Alice
  imaging: 'onwK4e9ZLuTAKqWW03F9', // Daniel, also the spot announcer
}

export const paulWriter = 'gpt-6.3-astra'

const pickups = [
  "Hello, Paul here. Who's calling?",
  "Hello, who's on the line?",
  "You're on the air. Hello there.",
  "Hello, it's Paul. What've you got for us?",
]

export function paulPickup(recentScripts, recorded) {
  // A real recording might not include the caller's name.
  if (recorded) return "Hello, you're on the air."
  for (const script of recentScripts.slice().reverse()) {
    const previous = pickups.findIndex(line => script.startsWith(line))
    if (previous >= 0) return pickups[(previous + 1) % pickups.length]
  }
  return pickups[0]
}

export function validPaulCall(segments, recorded) {
  const roles = recorded ? ['dj', 'caller', 'dj'] : ['dj', 'caller', 'dj', 'caller', 'dj']
  return segments.length === roles.length && segments.every(({ speaker, text }, i) =>
    speaker === roles[i] && (text.trim() || (recorded && speaker === 'caller')))
}

const direction = {
  intro: 'One dj turn, 20–40 words. Give the station ID and your name. Start in the middle of a tiny present-day predicament above the Mersey. Make it personal. Get to the first record.',
  commercial: 'Three turns: imaging, dj, imaging. The announcer sells a delightfully specific service from an invented Liverpool shop. Paul interrupts as a sheepish customer. The same announcer gets the last laugh at his expense. 22–34 words total. Make it a little commercial with an audible shop name, no real endorsements or contact info. Vary the trade and premise. Do not resolve the phone story here.',
  newsWeather: 'Three turns: dj, reporter, dj. Paul introduces Jean Taylor. Jean can gently undercut his introduction. Only follow up a fictional call if the caller explicitly asked for help on thisShow and still needs it. Leave finished jokes alone. Keep fiction separate from actual news. Otherwise file a short factual local weather or news update from context, or a studio exchange if context is empty. No invented public events or conditions. Paul reacts to what Jean actually said. 32–55 words. Record any resolution in showNote.',
  songTalk: 'One dj turn, 15–38 words. Identify nextTrack. Let the record answer a human question, point out a musical detail someone can actually listen for, or share a quick observation about life in Liverpool. Alternate. If a story just ended, a single affectionate callback is enough. Sometimes get out of the way in one line.',
  bumper: 'One imaging turn, 8–14 words. A sly station ID with the station call letters and a fresh local detail. No new plot.',
}

const liveRead = 'A live sponsor read in exactly one dj turn, 25–40 words. Paul is alone at the mic, chatting to one listener. Name an invented Liverpool shop and make its service clear. Slip in a small personal aside that gives the game away about Paul, perhaps a confession or a fond detail. Vary the business and the way in. No announcer, dialogue, fake quotes, slogans, contact details or real endorsements. Leave the caller story alone.'

// The second ad and every third one thereafter. Only aired spots advance
// the count, so retries and preloading cannot change the format mid-break.
export function paulLiveReadDue(count) {
  return Number.isSafeInteger(count) && count >= 0 && count % 3 === 1
}

// Ignore library placeholders. Keep the rest of the metadata for the writer,
// including which version aired, even if only one part of the ID is known.
export function paulPreviousTrack(track) {
  if (!track) return null
  const title = /^(unknown|untitled) (track|song|title)$/i.test(track.title.trim()) ? '' : track.title.trim()
  const artist = /^unknown( artist)?$/i.test(track.artist.trim()) ? '' : track.artist.trim()
  return title || artist ? { ...track, title, artist } : null
}

function phoneCall(extended) {
  return [
    'One fresh phone call. Exactly dj, caller, dj, caller, dj. The ring plays automatically. Paul answers with pickup verbatim. A fictional local woman introduces herself by name and sets up why she rang.',
    extended
      ? 'Aim for 80–105 words total. Let her tell a small story with a detail Paul nearly misses. He picks up on it and asks a genuinely curious question. Give her room to surprise him with the answer. Paul can change his mind or admit something himself. A tender moment can stand on its own.'
      : '40–65 words. Give us the situation and who the people are before the punchline. Paul asks one natural question using only what she has just told him. She answers it and gets the best line.',
    'Paul reacts to her answer and dedicates nextTrack to her. End there. No Jean, third person on the line, cliffhanger or new question. The exchange must make sense on first hearing with no off-air conversation. In showNote only, remember a detail worth revisiting if something genuinely remains open.',
  ].join(' ')
}

const musicPace = {
  brief: 'Aim for 15–23 words. One telling observation is plenty. Let the titles take the space they need.',
  regular: 'Aim for 25–45 words. Spend most of the break on that record.',
  extended: 'Aim for 70–95 words. Follow something in the record that caught your ear into a small story. It might take you out into Liverpool today, spark a difference of opinion with yourself, or make you notice something you missed the first time. Linger on a concrete detail that changes how we hear it. Let the last thought land without explaining it. Avoid a forced joke, a list of facts or a recap. Keep any invented scene in the fictional present.',
}

const backAnnounce = [
  'One dj turn. Back-announce previousTrack by title and artist, using whichever names are supplied. Introduce nextTrack briefly at the end.',
  'Give the record that just finished one personal, specific reaction. Sometimes let the reaction come first. What did the singer do to a line? Which choice would you steal as a musician? What feeling did it leave in the room? Pick one. Vary the angle and opening. Skip stock praise.',
  'The song facts and listening cues in patter.material belong to previousTrack. Respect this version. If unsure of a performance detail, react to the song or its title in your own words. Never invent credits, studio memories or sounds on a particular take. Never quote lyrics.',
].join(' ')

// Allow natural speech ("Kinks" for "The Kinks") and omitted edition labels.
// A forward-only link gets another attempt from the backup writer.
function spokenWords(text) {
  return text.normalize('NFKD').toLowerCase().replace(/\p{M}|['’]/gu, '')
    .replace(/&/g, ' and ').replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
}

export function validPaulBackSell(plan, previous) {
  if (plan.kind !== 'songTalk' || plan.segments.length !== 1 || plan.segments[0].speaker !== 'dj') return false
  const spoken = ' ' + spokenWords(plan.script) + ' '
  const title = previous.title.replace(/\s+[-–—]\s+(?:mono|stereo|live|remaster|radio edit|single version).*$/i, '')
    .replace(/\s+[(\[].*$/, '')
  return [title, previous.artist].every(name => {
    const words = spokenWords(name).replace(/^the /, '')
    // Numbers are spoken in words. Still check the rest of "Summer of '69".
    return words.split(/\s*\S*\d\S*\s*/).every(part => !part || spoken.includes(' ' + part + ' '))
  })
}

export function paulDirection(kind, recentScripts, { solo, backSell, pace = 'regular' } = {}) {
  let format = direction[kind]
  if (solo) format = liveRead
  else if (kind === 'caller') format = phoneCall(pace === 'extended')
  else if (backSell) format = backAnnounce + ' ' + musicPace[pace]
  return [
    'You are Sir Paul on a fictional Liverpool radio show. You are at your best when someone else gets the laugh. Talk like a neighbour. Let a joke turn unexpectedly tender when someone needs you. Vary the people, streets, problems and stakes. Do not recycle a scene.',
    'Use thisShow only for active story threads, in chronological order. Older scripts and notes are for variety, never evidence that someone is waiting on the line. Never turn an actual listener or request into a fictional subplot. No invented quotes or personal encounters involving real musicians. Give a player credit only when sure.',
    recentScripts.slice(-3).some(s => /\bbass(?:ist|line|es)?\b/i.test(s))
      ? 'You just talked about bass. Leave it alone this break.'
      : 'Occasionally compare a player’s choices with your own bass playing. Give equal room to voices, drums, arrangements and ordinary life.',
    format,
  ].join(' ')
}
