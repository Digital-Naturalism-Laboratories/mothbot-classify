import { describe, it, expect, beforeEach, vi } from 'vitest'

vi.mock('~/features/data-flow/3.persist/detection-persistence', () => ({ scheduleSaveForLeafGroup: vi.fn() }))
vi.mock('~/stores/entities/night-summaries', () => ({
  leafGroupSummariesStore: { get: vi.fn(() => ({})), set: vi.fn() },
  buildLeafGroupSummary: vi.fn(() => ({})),
}))
vi.mock('~/features/data-flow/2.identify/species-list.store', () => ({ speciesListsStore: { get: vi.fn(() => ({})) } }))
vi.mock('~/stores/species/project-species-list', () => ({ projectSpeciesSelectionStore: { get: vi.fn(() => ({})) } }))
// Tag changes are appended to the project; here they stay in memory.
vi.mock('~/utils/index-db', () => import('~/test/memory-index-db'))

import { acceptDetections, detectionsStore, labelDetections } from '../detections'
import type { DetectionEntity } from '../detections'
import { patchTagsStore, NEEDS_ATTENTION_TAG } from '~/features/tags/tags-store'
import { mothboxNextPackageStore } from '~/features/mothbox-next/active-package'
import { userSessionStore } from '~/stores/ui'

const detection = (id: string): DetectionEntity => ({
  id,
  patchId: id,
  photoId: `${id}-photo`,
  leafGroupId: 'night1',
  detectedBy: 'user',
  classificationType: 'taxon',
  label: 'Hemiptera',
  taxon: { scientificName: 'Hemiptera', order: 'Hemiptera', taxonRank: 'order' },
  humanClassifierId: 'hs',
  identificationId: `${id}-hs`,
})

const flushed = () => new Promise((r) => setTimeout(r, 0))

describe('a person identifying a detection checks it', () => {
  beforeEach(() => {
    userSessionStore.set({ initials: 'AQ' })
    mothboxNextPackageStore.set({ packageRoot: '', manifest: { dataset_id: 'd' } } as never)
    detectionsStore.set({ a: detection('a'), b: detection('b'), c: detection('c') })
    patchTagsStore.set({ a: [NEEDS_ATTENTION_TAG], b: [NEEDS_ATTENTION_TAG, 'Starred'], c: [NEEDS_ATTENTION_TAG] })
  })

  it('a new identification takes "Needs attention" off, and only from the ones identified', async () => {
    labelDetections({ detectionIds: ['a', 'b'], taxon: { scientificName: 'Coleoptera', order: 'Coleoptera', taxonRank: 'order' } })
    await flushed()
    expect(patchTagsStore.get()).toEqual({ b: ['Starred'], c: [NEEDS_ATTENTION_TAG] })
  })

  it('Non-Target does too', async () => {
    labelDetections({ detectionIds: ['c'], label: 'NON_TARGET/Error/Blur' })
    await flushed()
    expect(patchTagsStore.get().c).toBeUndefined()
  })

  it('Agree does, even on your own identification (nothing new recorded)', async () => {
    detectionsStore.set({ ...detectionsStore.get(), a: { ...detection('a'), humanClassifierId: 'aq' } })
    acceptDetections({ detectionIds: ['a'] })
    await flushed()
    expect(patchTagsStore.get().a).toBeUndefined()
  })
})
