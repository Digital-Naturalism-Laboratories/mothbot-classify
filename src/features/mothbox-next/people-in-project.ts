import type { ClassificationRecord } from './records'

/**
 * The people who identified in a project, by the name they typed (`identifier_name`), or
 * for older rows without one, the name their file is under (`classifier_id`). Most recent
 * first, one entry per person (names differing only in case are the same person, as their
 * files are). Offered when choosing your name, so you can carry on as yourself.
 */
export function peopleInProject(
  files: ReadonlyArray<{ rows: ReadonlyArray<Pick<ClassificationRecord, 'classifier_type' | 'classifier_id' | 'identifier_name' | 'classified_at'>> }> | undefined,
): string[] {
  const latest = new Map<string, { name: string; at: number }>()
  for (const file of files ?? []) {
    for (const row of file.rows) {
      if (row.classifier_type !== 'human') continue
      const name = (row.identifier_name || row.classifier_id || '').trim()
      const key = (row.classifier_id || name).trim().toLowerCase()
      if (!name || !key || key === 'user') continue
      const at = typeof row.classified_at === 'number' ? row.classified_at : 0
      const seen = latest.get(key)
      // The latest spelling stands; a typed name beats the bare file name.
      if (!seen || at >= seen.at || (row.identifier_name && seen.name === key)) {
        latest.set(key, { name: row.identifier_name?.trim() || seen?.name || name, at: Math.max(at, seen?.at ?? 0) })
      }
    }
  }
  return [...latest.values()].sort((a, b) => b.at - a.at || a.name.localeCompare(b.name)).map((p) => p.name)
}
