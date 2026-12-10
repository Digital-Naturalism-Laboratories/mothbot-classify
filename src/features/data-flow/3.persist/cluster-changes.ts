import type { DetectionEntity } from '~/models/detection.types'
import type { PhotoEntity } from '~/stores/entities/photos'
import { detectionsStore } from '~/stores/entities/detections'
import { idbGet } from '~/utils/index-db'
import { fileExistsAt, readTextFile, writeTextFile, type FileSystemDirectoryHandleLike } from '~/utils/fs-directory-handle'
import { mothboxNextPackageStore } from '~/features/mothbox-next/active-package'
import { joinPackagePath } from '~/features/mothbox-next/package-paths'
import { currentHumanIdentifierName } from '~/features/mothbox-next/human-classifier-id'
import { activeDatasetFolderNameStore } from '~/stores/datasets-registry'
import {
  PACKAGE_CLUSTER_CHANGES_RECORD,
  currentClusters,
  parseClusterChanges,
  serializeClusterChanges,
  type ClusterChange,
} from '~/features/mothbox-next/cluster-changes-package'
import { applyClusterOverridesForLeafGroup } from './cluster-overrides'
import { ensureReadWritePermission, persistenceConstants } from './files.persistence'

/**
 * Cluster changes in the open project (file format: mothbox-next/cluster-changes-package.ts).
 *
 * On load, each detection starts in Mothbot Process's cluster and the recorded changes
 * are applied. On save, a line is appended for each detection whose cluster differs from
 * what the files say — so merges, splits, removals and undo all save the same way.
 */

/** Process's cluster for each detection (from `patches.ndjson`), as loaded. */
let processClusters = new Map<string, number>()
/** Each detection's cluster as the project's files have it (Process's, then the changes). */
let recordedClusters = new Map<string, number>()
/** Lines from `cluster_overrides.json` not yet written to the record (no write access at load). */
let pendingCarriedOver: ClusterChange[] = []

async function projectRoot(): Promise<FileSystemDirectoryHandleLike | null> {
  const root = (await idbGet(persistenceConstants.IDB_NAME, persistenceConstants.IDB_STORE, 'projectsRoot')) as
    | FileSystemDirectoryHandleLike
    | null
  if (!root) return null
  return (await ensureReadWritePermission(root)) ? root : null
}

function recordPath(): string {
  return joinPackagePath(mothboxNextPackageStore.get()?.packageRoot ?? '', PACKAGE_CLUSTER_CHANGES_RECORD)
}

/**
 * Puts each detection in its recorded cluster, in place (`detections` is the freshly
 * hydrated map, before it goes into the store). A project without the record yet has its
 * old per-session `cluster_overrides.json` read instead, and those are written into the
 * record as lines with no time.
 */
export async function applyProjectClusterChanges(params: {
  detections: Record<string, DetectionEntity>
  photos: Record<string, PhotoEntity>
  leafGroupIds: string[]
}): Promise<void> {
  const { detections, photos, leafGroupIds } = params
  processClusters = new Map()
  for (const [id, detection] of Object.entries(detections)) {
    if (typeof detection.clusterId === 'number') processClusters.set(id, detection.clusterId)
  }
  recordedClusters = new Map(processClusters)
  pendingCarriedOver = []

  const root = await projectRoot()
  if (!root) return
  const path = recordPath()

  let recordText: string | null = null
  try {
    if (await fileExistsAt(root, path)) recordText = await readTextFile(root, path)
  } catch (err) {
    console.warn('🚨 clusterChanges: could not read the record', err)
  }

  if (recordText !== null) {
    for (const [patchID, clusterID] of currentClusters(parseClusterChanges(recordText))) {
      recordedClusters.set(patchID, clusterID)
      const detection = detections[patchID]
      if (detection && detection.clusterId !== clusterID) detections[patchID] = { ...detection, clusterId: clusterID }
    }
    return
  }

  // Older projects: each session's `cluster_overrides.json`, carried into the record once.
  for (const leafGroupId of leafGroupIds) {
    await applyClusterOverridesForLeafGroup({ leafGroupId, detections, photos })
  }
  const carried: ClusterChange[] = []
  for (const [patchID, detection] of Object.entries(detections)) {
    if (typeof detection.clusterId !== 'number') continue
    if (processClusters.get(patchID) === detection.clusterId) continue
    carried.push({ patchID, clusterID: detection.clusterId })
    recordedClusters.set(patchID, detection.clusterId)
  }
  if (!carried.length) return
  try {
    await writeTextFile(root, path, serializeClusterChanges(carried))
    console.log('✅ clusterChanges: carried cluster_overrides.json into the record', { lines: carried.length })
  } catch (err) {
    pendingCarriedOver = carried
    console.warn('🚨 clusterChanges: could not write the record yet; will with the next change', err)
  }
}

/** The lines to append so the files match the detections' clusters (pure; for tests). */
export function clusterChangesToAppend(params: {
  detections: Iterable<DetectionEntity>
  recorded: ReadonlyMap<string, number>
  changedAt: string
  changedBy?: string
}): ClusterChange[] {
  const out: ClusterChange[] = []
  for (const detection of params.detections) {
    if (!detection?.id || typeof detection.clusterId !== 'number') continue
    const recorded = params.recorded.get(detection.id)
    if (recorded === detection.clusterId) continue
    // A detection Process never clustered that is still "in no cluster" hasn't changed.
    if (recorded === undefined && detection.clusterId < 0) continue
    out.push({
      patchID: detection.id,
      clusterID: detection.clusterId,
      changedAt: params.changedAt,
      ...(params.changedBy ? { changedBy: params.changedBy } : {}),
    })
  }
  return out
}

// One write at a time: each append reads the file, so two at once would lose one.
let writeQueue: Promise<void> = Promise.resolve()

/** Appends the cluster changes of one session (the detections' clusters vs the files). */
export function saveClusterChangesForLeafGroup(leafGroupId: string): Promise<void> {
  writeQueue = writeQueue.then(() => saveNow(leafGroupId)).catch((err) => {
    console.warn('🚨 clusterChanges: could not save', err)
  })
  return writeQueue
}

async function saveNow(leafGroupId: string) {
  const all = detectionsStore.get() || {}
  const inSession = Object.values(all).filter((detection) => detection?.leafGroupId === leafGroupId)
  const changedBy = currentHumanIdentifierName()
  const lines = clusterChangesToAppend({
    detections: inSession,
    recorded: recordedClusters,
    changedAt: new Date().toISOString(),
    changedBy,
  })
  const toWrite = [...pendingCarriedOver, ...lines]
  if (!toWrite.length) return

  const root = await projectRoot()
  if (!root) throw new Error('No write access to the project folder.')
  const path = recordPath()
  const existing = (await fileExistsAt(root, path)) ? await readTextFile(root, path) : ''
  const prefix = existing && !existing.endsWith('\n') ? `${existing}\n` : existing
  await writeTextFile(root, path, prefix + serializeClusterChanges(toWrite))
  pendingCarriedOver = []
  for (const line of lines) recordedClusters.set(line.patchID, line.clusterID)

  // The session cache's fingerprint covers 02_records/, so refresh it, as identifications do.
  const folderName = activeDatasetFolderNameStore.get()
  if (folderName) {
    const { savePackageSessionCacheFromStores } = await import('./save-package-session-cache')
    await savePackageSessionCacheFromStores({ folderName }).catch(() => undefined)
  }
}
