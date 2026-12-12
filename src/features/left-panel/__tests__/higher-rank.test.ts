import { describe, expect, it } from 'vitest'
import { identifiedAboveClass } from '../higher-rank'
import { getTaxonomyPrefix } from '../taxonomy-prefix'

describe('identifications above class', () => {
  it('finds the standard Animalia and Arthropoda choices', () => {
    expect(identifiedAboveClass({ taxon: { scientificName: 'Animalia', kingdom: 'Animalia', taxonRank: 'kingdom' } })).toEqual({ rank: 'kingdom', name: 'Animalia' })
    expect(identifiedAboveClass({ taxon: { scientificName: 'Arthropoda', kingdom: 'Animalia', phylum: 'Arthropoda', taxonRank: 'phylum' } })).toEqual({ rank: 'phylum', name: 'Arthropoda' })
    // Only the rank and name, as some lists write them.
    expect(identifiedAboveClass({ taxon: { scientificName: 'Mollusca', taxonRank: 'phylum' } })).toEqual({ rank: 'phylum', name: 'Mollusca' })
  })

  it('leaves anything with a class or lower to the usual tree', () => {
    expect(identifiedAboveClass({ taxon: { scientificName: 'Insecta', kingdom: 'Animalia', phylum: 'Arthropoda', class: 'Insecta' } })).toBeUndefined()
    expect(identifiedAboveClass({ taxon: { scientificName: 'Psocodea', phylum: 'Arthropoda', order: 'Psocodea' } })).toBeUndefined()
    expect(identifiedAboveClass({ taxon: { scientificName: 'Animalia', kingdom: 'Animalia' }, morphospecies: 'sp. A' })).toBeUndefined()
    expect(identifiedAboveClass({ taxon: null })).toBeUndefined()
  })

  it('shows K and P before the name', () => {
    expect(getTaxonomyPrefix({ rank: 'kingdom' })).toBe('K')
    expect(getTaxonomyPrefix({ rank: 'phylum' })).toBe('P')
  })
})
