import { afterEach, describe, expect, it } from 'vitest'
import { computeDisplayIds } from '../grid-utils'
import { orderPatchIds } from '../patch-grid'
import { detectionsStore, splitDetectionsToNewCluster } from '~/stores/entities/detections'
import { pickRepresentatives } from '~/features/data-flow/4.export/visualization/viz-data'

const det = (id: string, clusterId: number, leafGroupId = 'n1', detectorId = 'new.pt') => ({
  id, patchId: id, photoId: `${id}.jpg`, leafGroupId, detectorId, clusterId,
  points: [[0, 0], [10, 0], [10, 10], [0, 10]],
})
const record = (list: ReturnType<typeof det>[]) => Object.fromEntries(list.map((d) => [d.id, d])) as never

afterEach(() => detectionsStore.set({}))

describe('clusters with the same number in other runs and nights', () => {
  it('counts only the shown run in a collapsed cluster', () => {
    const detections = record([det('a', 3.1), det('b', 3.2), det('old1', 3, 'n1', 'old.pt'), det('old2', 3, 'n1', 'old.pt')])
    const { displayIds, patchClusterMeta } = computeDisplayIds({ orderedIds: ['a', 'b'], detections, collapsedClusterSet: new Set([3]) })
    expect(displayIds).toEqual(['a'])
    expect(patchClusterMeta?.get('a')).toEqual({ size: 2, isCollapsed: true })
  })

  it("keeps each night's cluster when several nights are collapsed", () => {
    const detections = record([det('a', 3), det('b', 3), det('c', 3, 'n2')])
    const { displayIds, patchClusterMeta } = computeDisplayIds({ orderedIds: ['a', 'b', 'c'], detections, collapsedClusterSet: new Set([3]) })
    expect(displayIds).toEqual(['a', 'c'])
    expect(patchClusterMeta?.get('c')?.size).toBe(1)
  })

  it("does not mix two nights' clusters when ordering", () => {
    const list = [det('a', 3.1), det('x', 3.1, 'n2'), det('b', 3.2), det('y', 3.2, 'n2')]
    const patches = list.map((d) => ({ id: d.id, name: d.id, leafGroupId: d.leafGroupId, photoId: d.photoId })) as never
    expect(orderPatchIds({ patches, detections: record(list) })).toEqual(['a', 'b', 'x', 'y'])
  })

  it('draws one insect for each cluster of each night', () => {
    const list = [det('a', 3), det('b', 3), det('c', 3, 'n2'), det('noise', -1)] as never[]
    expect(pickRepresentatives(list).map((d) => d.id)).toEqual(['a', 'c', 'noise'])
  })

  it("splits into a number that is new in the detections' own night", () => {
    detectionsStore.set(record([det('a', 3), det('b', 3), det('big', 90, 'n2')]))
    splitDetectionsToNewCluster({ detectionIds: ['a'] })
    expect(detectionsStore.get().a?.clusterId).toBe(4)
    expect(detectionsStore.get().b?.clusterId).toBe(3)
  })
})
