import { describe, expect, it } from 'vitest'
import type { DetectionEntity } from '../detection.types'
import { clusterKeyOf, clusterMemberIds } from '../cluster-membership'

const det = (id: string, clusterId: number | undefined, detectorId = 'new.pt', leafGroupId = 'night-1') =>
  ({ id, patchId: id, photoId: `${id}.jpg`, leafGroupId, detectorId, clusterId }) as unknown as DetectionEntity

const detections = Object.fromEntries(
  [
    det('a', 41.1),
    det('b', 41.1),
    det('c', 41.2),
    det('other-cluster', 4),
    det('unclustered', -1),
    det('never-clustered', undefined),
    det('old-run-1', 41.1, 'old.pt'),
    det('old-run-2', 41.2, 'old.pt'),
    det('other-night', 41.1, 'new.pt', 'night-2'),
  ].map((d) => [d.id, d]),
)

describe('clusterMemberIds', () => {
  it('takes only the same detection run and night, although others reuse the number', () => {
    expect(clusterMemberIds({ detection: detections.a, detections })).toEqual(['a', 'b', 'c'])
    expect(clusterMemberIds({ detection: detections['old-run-1'], detections })).toEqual(['old-run-1', 'old-run-2'])
    expect(clusterMemberIds({ detection: detections['other-night'], detections })).toEqual(['other-night'])
  })

  it('narrows to the sub-cluster', () => {
    expect(clusterMemberIds({ detection: detections.a, detections, subCluster: true })).toEqual(['a', 'b'])
  })

  it('is empty for an unclustered detection', () => {
    expect(clusterMemberIds({ detection: detections.unclustered, detections })).toEqual([])
    expect(clusterMemberIds({ detection: detections['never-clustered'], detections })).toEqual([])
    expect(clusterMemberIds({ detection: undefined, detections })).toEqual([])
  })

  it('still works for detections without a known run', () => {
    const legacy = Object.fromEntries(['x', 'y'].map((id) => [id, { ...det(id, 3), detectorId: undefined } as DetectionEntity]))
    expect(clusterMemberIds({ detection: legacy.x, detections: legacy })).toEqual(['x', 'y'])
  })
})

describe('clusterKeyOf', () => {
  it('is shared by sub-clusters, and differs between runs and nights', () => {
    expect(clusterKeyOf(detections.a)).toBe(clusterKeyOf(detections.c))
    expect(new Set([detections.a, detections['old-run-1'], detections['other-night']].map(clusterKeyOf)).size).toBe(3)
  })
})
