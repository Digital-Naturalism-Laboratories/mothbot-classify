import { describe, it, expect, beforeEach, vi } from 'vitest'

vi.mock('~/features/data-flow/3.persist/detection-persistence', () => ({
  scheduleSaveForLeafGroup: vi.fn(),
}))

vi.mock('~/stores/entities/night-summaries', () => ({
  leafGroupSummariesStore: {
    get: vi.fn(() => ({})),
    set: vi.fn(),
  },
  buildLeafGroupSummary: vi.fn(() => ({})),
}))

vi.mock('~/features/data-flow/2.identify/species-list.store', () => ({
  speciesListsStore: {
    get: vi.fn(() => ({})),
  },
}))

vi.mock('~/stores/species/project-species-list', () => ({
  projectSpeciesSelectionStore: {
    get: vi.fn(() => ({})),
  },
}))

import { detectionsStore, acceptDetections } from '../detections'
import { userSessionStore } from '~/stores/ui'
import type { DetectionEntity } from '../detections'

describe('acceptDetections', () => {
  beforeEach(() => {
    detectionsStore.set({})
  })

  it('marks detections as user without changing taxonomy', () => {
    const initial: DetectionEntity = {
      id: 'patch1.jpg',
      patchId: 'patch1.jpg',
      photoId: 'photo1.jpg',
      leafGroupId: 'project/site/deployment/night1',
      detectedBy: 'auto',
      label: 'Lepidoptera',
      taxon: {
        kingdom: 'Animalia',
        phylum: 'Arthropoda',
        class: 'Insecta',
        order: 'Lepidoptera',
        family: 'Noctuidae',
        genus: 'Agrotis',
        scientificName: 'Agrotis ipsilon',
        taxonRank: 'species',
      },
    }

    detectionsStore.set({ [initial.id]: initial })

    acceptDetections({ detectionIds: [initial.id] })

    const result = detectionsStore.get()[initial.id]
    expect(result.detectedBy).toBe('user')
    expect(result.classificationType).toBe('accept')
    expect(result.identifiedAt).toBeDefined()
    expect(result.label).toBe('Lepidoptera')
    expect(result.taxon).toMatchObject({
      order: 'Lepidoptera',
      family: 'Noctuidae',
      genus: 'Agrotis',
    })
  })

  it('accepts detections without order or species list', () => {
    const initial: DetectionEntity = {
      id: 'patch2.jpg',
      patchId: 'patch2.jpg',
      photoId: 'photo2.jpg',
      leafGroupId: 'project/site/deployment/night1',
      detectedBy: 'auto',
      label: 'Unknown',
    }

    detectionsStore.set({ [initial.id]: initial })

    acceptDetections({ detectionIds: [initial.id] })

    const result = detectionsStore.get()[initial.id]
    expect(result.detectedBy).toBe('user')
    expect(result.classificationType).toBe('accept')
    expect(result.label).toBe('Unknown')
  })

  describe('on identifications people made', () => {
    const personIdentified = (humanClassifierId?: string): DetectionEntity => ({
      id: 'patch3.jpg',
      patchId: 'patch3.jpg',
      photoId: 'photo3.jpg',
      leafGroupId: 'project/site/deployment/night1',
      detectedBy: 'user',
      classificationType: 'taxon',
      label: 'Hemiptera',
      taxon: { scientificName: 'Hemiptera', order: 'Hemiptera', taxonRank: 'order' },
      identifiedAt: 1000,
      humanClassifierId,
      identificationId: 'hs-row-1',
    })

    beforeEach(() => userSessionStore.set({ initials: 'AQ' }))

    it('agrees with another person’s identification: same claim, recorded as yours', () => {
      detectionsStore.set({ 'patch3.jpg': personIdentified('hs') })
      acceptDetections({ detectionIds: ['patch3.jpg'] })
      const result = detectionsStore.get()['patch3.jpg']!
      expect(result).toMatchObject({
        detectedBy: 'user',
        classificationType: 'taxon',
        label: 'Hemiptera',
        humanClassifierId: 'aq',
        agreedWith: 'hs-row-1',
      })
      expect(result.identificationId).toBeUndefined()
      expect(result.identifiedAt).toBeGreaterThan(1000)
    })

    it('leaves your own identification as it is', () => {
      const own = personIdentified('aq')
      detectionsStore.set({ 'patch3.jpg': own })
      acceptDetections({ detectionIds: ['patch3.jpg'] })
      expect(detectionsStore.get()['patch3.jpg']).toBe(own)
    })
  })
})
