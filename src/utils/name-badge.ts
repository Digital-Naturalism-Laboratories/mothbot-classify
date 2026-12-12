/**
 * What the person badge shows for a name: one or two letters, and a colour of its own.
 *
 * Letters: a name of one or two characters as it is ("AQ"); otherwise the first letter, plus
 * the first letter of the second word when there is one ("Andrew Quitmeyer" → "AQ",
 * "Matt" → "M"). Colour: picked from the name, so the same name always gets the same colour
 * and switching names shows at a glance. Names differing only in case are the same person
 * (they share an identification file), so they get the same badge.
 */
export function nameBadgeLetters(name: string | undefined | null): string {
  const clean = (name ?? '').trim().replace(/\s+/g, ' ')
  if (!clean) return '?'
  if ([...clean].length <= 2) return clean.toUpperCase()
  const words = clean.split(' ')
  const first = [...words[0]!][0] ?? ''
  const second = words.length > 1 ? ([...words[1]!][0] ?? '') : ''
  return (first + second).toUpperCase()
}

/**
 * A hue for a name: one of 12 hues 30° apart (FNV-1a of its lower-case form), so two names
 * either share a colour or look clearly different. Neighbouring hues on a full circle look alike.
 */
export function nameHue(name: string | undefined | null): number {
  const key = (name ?? '').trim().toLowerCase()
  let hash = 0x811c9dc5
  for (let i = 0; i < key.length; i++) {
    hash ^= key.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return ((hash >>> 0) % 12) * 30
}

/** Background and text colours for a name's badge; grey when there's no name. */
export function nameBadgeColors(name: string | undefined | null): { background: string; color: string } {
  if (!(name ?? '').trim()) return { background: 'hsl(0 0% 92%)', color: 'hsl(0 0% 35%)' }
  const hue = nameHue(name)
  return { background: `hsl(${hue} 70% 85%)`, color: `hsl(${hue} 60% 25%)` }
}
