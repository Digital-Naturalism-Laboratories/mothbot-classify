import { describe, expect, it } from 'vitest'
import { ANY_TAG, matchesTagFilter, toggleTag } from '../tag-filter'

describe('tag checkboxes', () => {
  it('shows detections with any ticked tag; nothing ticked shows all', () => {
    expect(matchesTagFilter(undefined, [])).toBe(true)
    expect(matchesTagFilter(['Starred'], ['Starred', 'Needs attention'])).toBe(true)
    expect(matchesTagFilter(['needs  attention'], ['Needs attention'])).toBe(true)
    expect(matchesTagFilter(['Multiple creatures'], ['Starred'])).toBe(false)
    expect(matchesTagFilter([], [ANY_TAG])).toBe(false)
    expect(matchesTagFilter(['Starred'], [ANY_TAG])).toBe(true)
  })

  it('ticking "Any tag" and specific tags replace each other; ticking again unticks', () => {
    expect(toggleTag([], 'Starred')).toEqual(['Starred'])
    expect(toggleTag(['Starred'], 'Needs attention')).toEqual(['Starred', 'Needs attention'])
    expect(toggleTag(['Starred', 'Needs attention'], 'Starred')).toEqual(['Needs attention'])
    expect(toggleTag(['Starred'], ANY_TAG)).toEqual([ANY_TAG])
    expect(toggleTag([ANY_TAG], 'Starred')).toEqual(['Starred'])
  })
})
