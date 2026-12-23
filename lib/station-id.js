const spelledWord = /\bw[\s.,‐‑–—-]+o[\s.,‐‑–—-]+r[\s.,‐‑–—-]+d\b/gi

// Only the speech copy changes. Preserve ordinary uses of "word", including
// the song title "The Word", and leave every other station's branding alone.
export function spokenStationId(text, djId) {
  if (djId !== 'sir-paul') return text
  return text.replace(spelledWord, 'WORD').replace(/\bWORD\b/g, 'Double you, oh, ar, dee')
}
