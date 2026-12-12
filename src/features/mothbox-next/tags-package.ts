/**
 * Tags on detections (ontology: Tag; Camtrap DP `observationTags`): labels such as
 * "Starred" or "Multiple creatures" that a person puts on a detection without changing
 * its identification. Two append-only files, field names camelCase:
 *
 *   02_records/tags.ndjson        the dataset's own tags, one per line:
 *     {"name":"Wing damage","addedAt":"2026-12-01T18:02:00.000Z","addedBy":"AQ"}
 *     (built-in tags are never stored, as with Non-Target categories)
 *
 *   02_records/patch-tags.ndjson  every time someone tags or untags a detection:
 *     {"patchID":"…","tag":"Starred","action":"add","changedAt":"…","changedBy":"AQ"}
 *     A detection's tags are those whose latest line (by `changedAt`, then position) says
 *     "add". Lines are only appended, so the history of who tagged what stays in the file.
 *
 * Tags match by name regardless of case and spacing ("needs  Attention" is "Needs attention").
 */
import { inEffectOrder } from './cluster-changes-package'

export const PACKAGE_TAGS_RECORD = '02_records/tags.ndjson'
export const PACKAGE_PATCH_TAGS_RECORD = '02_records/patch-tags.ndjson'

export type TagRecord = { name: string; addedAt?: string; addedBy?: string }

export type PatchTagChange = {
  patchID: string
  tag: string
  action: 'add' | 'remove'
  changedAt?: string
  changedBy?: string
}

/** A tag name as written: trimmed, inner spaces collapsed. */
export function cleanTagName(name: string): string {
  return (name ?? '').trim().replace(/\s+/g, ' ')
}

/** What two spellings of the same tag share. */
export function tagKey(name: string): string {
  return cleanTagName(name).toLowerCase()
}

function ndjsonObjects(text: string): Array<Record<string, unknown>> {
  const out: Array<Record<string, unknown>> = []
  for (const line of (text ?? '').split('\n')) {
    const trimmed = line.trim()
    if (!trimmed) continue
    try {
      const value = JSON.parse(trimmed)
      if (value && typeof value === 'object' && !Array.isArray(value)) out.push(value as Record<string, unknown>)
    } catch {
      // skip a damaged line rather than lose the rest
    }
  }
  return out
}

/** Tag names from `tags.ndjson`, first spelling kept, duplicates dropped. */
export function parseTagRecords(text: string): string[] {
  const names: string[] = []
  const seen = new Set<string>()
  for (const row of ndjsonObjects(text)) {
    const name = typeof row.name === 'string' ? cleanTagName(row.name) : ''
    if (!name || seen.has(tagKey(name))) continue
    seen.add(tagKey(name))
    names.push(name)
  }
  return names
}

/** The lines of `patch-tags.ndjson`, in file order; incomplete lines are skipped. */
export function parsePatchTagChanges(text: string): PatchTagChange[] {
  const changes: PatchTagChange[] = []
  for (const row of ndjsonObjects(text)) {
    const patchID = typeof row.patchID === 'string' ? row.patchID : typeof row.patch_id === 'string' ? row.patch_id : ''
    const tag = typeof row.tag === 'string' ? cleanTagName(row.tag) : ''
    const action = row.action === 'remove' ? 'remove' : row.action === 'add' ? 'add' : null
    if (!patchID || !tag || !action) continue
    changes.push({
      patchID,
      tag,
      action,
      ...(typeof row.changedAt === 'string' ? { changedAt: row.changedAt } : {}),
      ...(typeof row.changedBy === 'string' ? { changedBy: row.changedBy } : {}),
    })
  }
  return changes
}

/** Each detection's current tags, replaying the changes in order (the latest line wins). */
export function currentPatchTags(changes: Iterable<PatchTagChange>): Record<string, string[]> {
  const byPatch = new Map<string, Map<string, string>>()
  // The latest change wins: by time, then by position (a merged-in collaborator's older
  // lines sit after yours in the file).
  for (const change of inEffectOrder([...changes])) {
    let tags = byPatch.get(change.patchID)
    if (!tags) {
      tags = new Map()
      byPatch.set(change.patchID, tags)
    }
    const key = tagKey(change.tag)
    if (change.action === 'add') {
      if (!tags.has(key)) tags.set(key, change.tag)
    } else {
      tags.delete(key)
    }
  }
  const out: Record<string, string[]> = {}
  for (const [patchID, tags] of byPatch) if (tags.size) out[patchID] = [...tags.values()]
  return out
}

/** NDJSON lines ready to append (empty string for no records). */
export function serializeNdjsonLines(records: readonly object[]): string {
  return records.map((record) => JSON.stringify(record)).join('\n') + (records.length ? '\n' : '')
}
