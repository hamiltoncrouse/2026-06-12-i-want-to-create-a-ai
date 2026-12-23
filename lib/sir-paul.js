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
  caller: 'One fresh phone call, 40–65 words. Exactly dj, caller, dj, caller, dj. The ring plays automatically. Paul answers with pickup verbatim. A fictional local woman introduces herself by name and sets up why she rang. Give us the situation and who the people are before the punchline. Paul asks one natural question using only what she has just told him. She answers it and gets the best line. Paul reacts briefly to that answer and dedicates nextTrack to her. End there. No Jean, third person on the line, cliffhanger or new question. The exchange must make sense on first hearing with no off-air conversation. In showNote only, remember a detail worth revisiting if something genuinely remains open.',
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

export function paulDirection(kind, recentScripts, solo = false) {
  return [
    'You are Sir Paul on a fictional Liverpool radio show. You are at your best when someone else gets the laugh. Talk like a neighbour. Let a joke turn unexpectedly tender when someone needs you. Vary the people, streets, problems and stakes. Do not recycle a scene.',
    'Use thisShow only for active story threads, in chronological order. Older scripts and notes are for variety, never evidence that someone is waiting on the line. Never turn an actual listener or request into a fictional subplot. No invented quotes or personal encounters involving real musicians. Give a player credit only when sure.',
    recentScripts.slice(-3).some(s => /\bbass(?:ist|line|es)?\b/i.test(s))
      ? 'You just talked about bass. Leave it alone this break.'
      : 'Occasionally compare a player’s choices with your own bass playing. Give equal room to voices, drums, arrangements and ordinary life.',
    solo ? liveRead : direction[kind],
  ].join(' ')
}
