import Papa from 'papaparse'
import { isInSpeciesNamedFolder } from './species-indexed-paths'

/** Enough for any header row; the files themselves can be hundreds of MB. */
const HEADER_BYTES = 64 * 1024

/**
 * Columns that only a table of observations or detections has (one row per insect or
 * photo), by where the export comes from. All columns of a group must be there. Names
 * are lowercase without spaces, `_`, or `-`. No GBIF download is left out: people get their
 * lists there, and its occurrence downloads work as one too (repeated taxa are combined).
 */
const EXPORT_SIGNATURES: string[][] = [
  // Mothbot Classify's Darwin Core CSV, now and before the columns were renamed
  ['filepath', 'identifiedby', 'detectedby'],
  ['filepath', 'identifiedby', 'detectionby'],
  // Antenna / AMI
  ['detectionid', 'sourceimageid'],
  // Camtrap DP observations.csv
  ['observationid', 'deploymentid', 'observationtype'],
  // iNaturalist
  ['observedon', 'qualitygrade'],
]

/** True when a CSV's columns are those of a well-known export of observations, not a taxa list. */
export function isExportedObservationsHeader(headers: string[]): boolean {
  const names = new Set(headers.map((header) => header.replace(/^\uFEFF/, '').toLowerCase().replace(/[\s_-]/g, '')))
  return EXPORT_SIGNATURES.some((columns) => columns.every((column) => names.has(column)))
}

/**
 * Leaves out exported observations (Classify's own Darwin Core CSVs and the like), which
 * have taxonomy columns and so would otherwise be offered as taxa lists. Only each file's
 * first line is read. Files the user put in a species folder are always kept.
 */
export async function leaveOutExportedCsvs<T extends { path: string; file?: File; handle?: unknown }>(files: T[]): Promise<T[]> {
  const kept = await Promise.all(
    files.map(async (entry) => {
      if (isInSpeciesNamedFolder(entry.path)) return true
      try {
        const file = entry.file ?? (await (entry.handle as { getFile?: () => Promise<File> } | undefined)?.getFile?.())
        if (!file) return true
        const text = await file.slice(0, HEADER_BYTES).text()
        const headers = (Papa.parse<string[]>(text, { preview: 1 }).data[0] ?? []).map(String)
        return !isExportedObservationsHeader(headers)
      } catch {
        return true // unreadable: the parser reports it
      }
    }),
  )
  return files.filter((_, i) => kept[i])
}
