/**
 * Cluster changes: every time a person moves detections into another cluster (merge,
 * split, "remove from cluster", undo), one line per detection is appended to
 *
 *   02_records/cluster-changes.ndjson
 *     {"patchID":"…","clusterID":12,"changedAt":"2026-12-10T18:02:00.000Z","changedBy":"AQ"}
 *
 * A detection's cluster is Mothbot Process's (`patches.ndjson` `cluster_id`) until a line
 * names it; then it is the latest line's (by `changedAt`, then position in the file).
 * `clusterID` -1 means "in no cluster". Lines are only appended, so the history stays,
 * and two people's files merge by adding the lines one doesn't have (collaborator import).
 *
 * Before this file, Classify kept each session's clusters in `cluster_overrides.json`
 * beside its photos (a whole snapshot, no times). Those are read once and written here
 * as lines with no time (see data-flow/3.persist/cluster-changes.ts).
 */
export const PACKAGE_CLUSTER_CHANGES_RECORD = '02_records/cluster-changes.ndjson'

/** The cluster id that means "in no cluster" (noise). */
export const NO_CLUSTER = -1

export type ClusterChange = {
  patchID: string
  clusterID: number
  /** ISO time; absent on lines carried over from `cluster_overrides.json`. */
  changedAt?: string
  changedBy?: string
}

/** The lines of `cluster-changes.ndjson`, in file order; damaged lines are skipped. */
export function parseClusterChanges(text: string): ClusterChange[] {
  const out: ClusterChange[] = []
  for (const line of (text ?? '').split('\n')) {
    const trimmed = line.trim()
    if (!trimmed) continue
    let row: Record<string, unknown>
    try {
      row = JSON.parse(trimmed)
    } catch {
      continue
    }
    if (!row || typeof row !== 'object') continue
    const patchID = typeof row.patchID === 'string' ? row.patchID : typeof row.patch_id === 'string' ? row.patch_id : ''
    const raw = row.clusterID ?? row.cluster_id
    const clusterID = typeof raw === 'number' && Number.isFinite(raw) ? raw : null
    if (!patchID || clusterID === null) continue
    out.push({
      patchID,
      clusterID,
      ...(typeof row.changedAt === 'string' ? { changedAt: row.changedAt } : {}),
      ...(typeof row.changedBy === 'string' ? { changedBy: row.changedBy } : {}),
    })
  }
  return out
}

export function serializeClusterChanges(changes: readonly ClusterChange[]): string {
  return changes.map((change) => JSON.stringify(change)).join('\n') + (changes.length ? '\n' : '')
}

/**
 * Lines in the order they take effect: by `changedAt` (lines without one first, as they
 * are the oldest), then by position. ISO times from `toISOString` sort as text.
 */
export function inEffectOrder<T extends { changedAt?: string }>(lines: readonly T[]): T[] {
  return lines
    .map((line, index) => ({ line, index }))
    .sort((a, b) => {
      const ta = a.line.changedAt ?? ''
      const tb = b.line.changedAt ?? ''
      if (ta !== tb) return ta < tb ? -1 : 1
      return a.index - b.index
    })
    .map((entry) => entry.line)
}

/** Each named detection's current cluster. */
export function currentClusters(changes: readonly ClusterChange[]): Map<string, number> {
  const out = new Map<string, number>()
  for (const change of inEffectOrder(changes)) out.set(change.patchID, change.clusterID)
  return out
}

/** A key that is the same for the same line in two people's files. */
export function clusterChangeKey(change: ClusterChange): string {
  return `${change.patchID}\u0000${change.clusterID}\u0000${change.changedAt ?? ''}\u0000${change.changedBy ?? ''}`
}
