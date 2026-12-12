import { describe, expect, it } from 'vitest'
import { buildNonTargetTree, isInNonTargetCategory, nonTargetSelectionName, nonTargetSelectionPath, nonTargetTitle } from '../non-target-tree'

describe('Non-Target categories in the panel', () => {
  const labels = ['NON_TARGET/Error/Blur', 'NON_TARGET/Error/Blur', 'NON_TARGET/Error/Blur', 'NON_TARGET/Abiotic', 'NON_TARGET/abiotic', 'NON_TARGET', 'ERROR_Blur']

  it('builds a tree of categories with counts, plain Non-Target only counting at the top', () => {
    expect(buildNonTargetTree(labels)).toEqual([
      { name: 'Error', path: ['Error'], count: 4, children: [{ name: 'Blur', path: ['Error', 'Blur'], count: 4, children: [] }] },
      { name: 'Abiotic', path: ['Abiotic'], count: 2, children: [] },
    ])
  })

  it('selects all Non-Target or one category and what is under it', () => {
    expect(nonTargetSelectionName([])).toBe('ERROR')
    expect(nonTargetSelectionPath({ rank: 'species', name: nonTargetSelectionName(['Error', 'Blur']) })).toEqual(['Error', 'Blur'])
    expect(nonTargetSelectionPath({ rank: 'species', name: 'ERROR' })).toEqual([])
    expect(nonTargetSelectionPath({ rank: 'species', name: 'folium' })).toBeUndefined()
    expect(nonTargetSelectionPath({ rank: 'order', name: 'ERROR' })).toBeUndefined()
    expect(isInNonTargetCategory('NON_TARGET/Error/Blur', ['Error'])).toBe(true)
    expect(isInNonTargetCategory('ERROR_Blur', ['error', 'blur'])).toBe(true)
    expect(isInNonTargetCategory('NON_TARGET/Abiotic', ['Error'])).toBe(false)
    expect(isInNonTargetCategory('NON_TARGET', [])).toBe(true)
    expect(nonTargetTitle(['Error', 'Blur'])).toBe('Non-Target › Error › Blur')
  })
})
