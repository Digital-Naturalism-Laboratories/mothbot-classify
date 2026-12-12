import { NON_TARGET_DISPLAY, nonTargetPathKey, nonTargetPathOf } from '~/models/non-target'

/**
 * The Non-Target categories people identified detections as (Non-Target › Error › Blur,
 * Non-Target › Abiotic, …), as a tree under the "Non-Target" row of the Human reviewed
 * panel, the way taxa are. Each node counts its own detections and those below it.
 *
 * A selection is kept as the name `ERROR` (all Non-Target, as before) or `ERROR/<path>`
 * (one category and everything under it), at rank `species`, so it fits the panel's and
 * the URL's taxon selection.
 */

export type NonTargetNode = { name: string; path: string[]; count: number; children: NonTargetNode[] }

export const NON_TARGET_SELECTION = 'ERROR'

export function nonTargetSelectionName(path: readonly string[]): string {
  return path.length ? `${NON_TARGET_SELECTION}/${nonTargetPathKey(path)}` : NON_TARGET_SELECTION
}

/** The category path a selection names ([] for all Non-Target), or undefined if it isn't a Non-Target one. */
export function nonTargetSelectionPath(selection?: { rank?: string; name?: string }): string[] | undefined {
  if (!selection || selection.rank !== 'species' || !selection.name) return undefined
  if (selection.name === NON_TARGET_SELECTION) return []
  if (!selection.name.startsWith(`${NON_TARGET_SELECTION}/`)) return undefined
  return selection.name.slice(NON_TARGET_SELECTION.length + 1).split('/').filter(Boolean)
}

/** True when a Non-Target label is the category `path` or below it (case-insensitive, as categories match). */
export function isInNonTargetCategory(label: string | undefined | null, path: readonly string[]): boolean {
  const own = nonTargetPathOf(label)
  if (own.length < path.length) return false
  return path.every((segment, i) => own[i]!.toLowerCase() === segment.toLowerCase())
}

export function buildNonTargetTree(labels: Iterable<string | undefined | null>): NonTargetNode[] {
  const roots: NonTargetNode[] = []
  for (const label of labels) {
    let level = roots
    const path: string[] = []
    for (const segment of nonTargetPathOf(label)) {
      path.push(segment)
      let node = level.find((n) => n.name.toLowerCase() === segment.toLowerCase())
      if (!node) {
        node = { name: segment, path: [...path], count: 0, children: [] }
        level.push(node)
      }
      node.count++
      level = node.children
    }
  }
  const sort = (nodes: NonTargetNode[]) => {
    nodes.sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
    for (const n of nodes) sort(n.children)
  }
  sort(roots)
  return roots
}

/** "Non-Target › Error › Blur" for a category path, "Non-Target" for []. */
export function nonTargetTitle(path: readonly string[]): string {
  return [NON_TARGET_DISPLAY, ...path].join(' › ')
}
