import { patchHasTag } from '~/features/tags/tags-store'

/** The filter value for "any tag at all". */
export const ANY_TAG = '__any__'

/**
 * Whether a detection's tags pass the ticked tags: nothing ticked passes everything; "Any
 * tag" passes anything tagged; otherwise a detection passes with any one of the ticked tags.
 */
export function matchesTagFilter(tags: readonly string[] | undefined, ticked: readonly string[]): boolean {
  if (!ticked.length) return true
  if (ticked.includes(ANY_TAG)) return (tags?.length ?? 0) > 0
  return ticked.some((tag) => patchHasTag(tags, tag))
}

/** Ticking or unticking one row. "Any tag" and specific tags don't mix: ticking one clears the other. */
export function toggleTag(ticked: readonly string[], tag: string): string[] {
  if (ticked.includes(tag)) return ticked.filter((t) => t !== tag)
  if (tag === ANY_TAG) return [ANY_TAG]
  return [...ticked.filter((t) => t !== ANY_TAG), tag]
}
