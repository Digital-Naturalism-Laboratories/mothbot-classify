import type { DetectionEntity } from './detection.types'

type ClusteredDetection = Pick<DetectionEntity, 'leafGroupId' | 'detectorId' | 'clusterId'>

/** The top-level cluster number (3.1 and 3.2 are both in 3), or undefined when unclustered. */
export function topClusterIdOf(detection: Pick<DetectionEntity, 'clusterId'> | undefined): number | undefined {
  const clusterId = detection?.clusterId
  return typeof clusterId === 'number' && clusterId >= 0 ? Math.trunc(clusterId) : undefined
}

/**
 * Identifies a top-level cluster, or undefined when unclustered. Cluster numbers start
 * again from 0 in every night and every detection run, so the number alone isn't enough:
 * C41 of an older run is a different group of insects than C41 of the newest one.
 */
export function clusterKeyOf(detection: ClusteredDetection | undefined): string | undefined {
  const topId = topClusterIdOf(detection)
  if (!detection || topId === undefined) return undefined
  return `${detection.leafGroupId ?? ''}|${detection.detectorId ?? ''}|${topId}`
}

/**
 * Ids of every detection in the same cluster as `detection` — same night, same detection
 * run. `subCluster` keeps only its sub-cluster (3.1, not 3.2).
 */
export function clusterMemberIds(params: {
  detection: ClusteredDetection | undefined
  detections: Record<string, DetectionEntity>
  subCluster?: boolean
}): string[] {
  const { detection, detections, subCluster } = params
  const topId = topClusterIdOf(detection)
  if (!detection || topId === undefined) return []

  const ids: string[] = []
  for (const candidate of Object.values(detections)) {
    if (!candidate?.id || topClusterIdOf(candidate) !== topId) continue
    if (candidate.leafGroupId !== detection.leafGroupId || candidate.detectorId !== detection.detectorId) continue
    if (subCluster && candidate.clusterId !== detection.clusterId) continue
    ids.push(candidate.id)
  }
  return ids
}
