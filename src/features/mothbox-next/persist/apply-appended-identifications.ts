/**
 * Keeping the open project's loaded records up to date after an identification save,
 * without reading the project again.
 *
 * Saving used to re-read and re-parse every record file (hundreds of MB on a big project),
 * rewrite `current-classifications.ndjson` from all the identification files, and re-hash
 * everything for the session cache, on every save. On Tucson (118k patches) each save took
 * about 4 s and 700 MB of memory, and a few quick saves crashed the Chrome tab.
 *
 * Now a save appends to the person's file and updates the loaded records here: the new rows
 * go into their file's rows, and only the affected occurrences are re-determined. The two
 * derived files (`current-classifications.ndjson`, the session cache) are written later,
 * once saving pauses or the page is hidden (`derived-package-files.ts`).
 */
import type { LoadedMothboxNextPackage } from '../load-package-data'
import type { ClassificationRecord } from '../records'
import { occurrenceIdByPatchFromRecords, occurrenceKeyOf } from '../identifications'
import { resolveCurrentClassifications, type ClassificationRowWithSource } from '../resolve-classifications'

/** `rows` appended to the file at `path` (package-relative, e.g. `03_classifications/aq.ndjson`). */
export function withAppendedIdentifications(params: {
  loaded: LoadedMothboxNextPackage
  path: string
  rows: readonly ClassificationRecord[]
}): LoadedMothboxNextPackage {
  const { loaded, rows } = params
  if (!rows.length) return loaded
  const clean = (path: string) => path.replaceAll('\\', '/').replace(/\/{2,}/g, '/').replace(/^\.?\/+/, '')
  const rel = clean(params.path)
  const sameFile = (path: string) => {
    const other = clean(path)
    return other === rel || other.endsWith(`/${rel}`)
  }

  let found = false
  const classificationFiles = loaded.classificationFiles.map((file) => {
    if (found || !sameFile(file.path)) return file
    found = true
    const next = file.rows.slice()
    for (const row of rows) next.push(row)
    return { path: file.path, rows: next }
  })
  if (!found) {
    const root = loaded.packageRoot.replace(/^\/+|\/+$/g, '')
    classificationFiles.push({ path: root ? `${root}/${rel}` : rel, rows: rows.slice() })
  }

  // Re-determine only the occurrences the new rows are about.
  const occurrenceIdByPatch = occurrenceIdByPatchFromRecords(loaded.patches)
  const keys = new Set(rows.map((row) => occurrenceKeyOf(row, occurrenceIdByPatch)))
  const affected: ClassificationRowWithSource[] = []
  for (const file of classificationFiles) {
    for (const row of file.rows) {
      if (keys.has(occurrenceKeyOf(row, occurrenceIdByPatch))) affected.push({ ...row, sourceFile: file.path })
    }
  }
  const redetermined = resolveCurrentClassifications({ rows: affected, occurrenceIdByPatch })
  const resolvedClassifications = loaded.resolvedClassifications.filter(
    (row) => !keys.has(occurrenceKeyOf(row, occurrenceIdByPatch)),
  )
  for (const row of redetermined) resolvedClassifications.push(row)

  return { ...loaded, classificationFiles, resolvedClassifications }
}
