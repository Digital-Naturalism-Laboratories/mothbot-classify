/**
 * Adds night folders found on disk into an existing package's records without
 * rebuilding the package.
 *
 * The dinalab adapter is a full rebuild: it overwrites
 * `02_records/current-classifications.ndjson` and the human classifier file,
 * which would wipe identification work. Here the adapter's record *builder* is
 * driven over a source view filtered to only the new night folders, and the
 * resulting rows are appended. Existing lines are never rewritten.
 */
import { PACKAGE_SESSIONS_RECORD, parseSessionRecords, serializeSessionRecords } from './sessions'
import { PACKAGE_DEVICE_TYPES_RECORD, parseDeviceTypes, serializeDeviceTypes } from './device-types-records'
import { PACKAGE_POWER_SOURCES_RECORD, newPowerSources, parsePowerSources, serializePowerSources } from './power-sources-records'
import { fileKeyStyleOfManifestText, type FileKeyStyle } from './file-keys'

import type { DinalabAdapterIO, DinalabAdapterSourceIO } from './adapters/dinalab-mothbox-v1/adapter-io'
import { buildDinalabMothboxV1Records } from './adapters/dinalab-mothbox-v1/build-dinalab-adapter-records'
import { keepDetectionsInSessionFolders, readSessionFolderMarks } from './session-folders'
import { PATCH_MEASUREMENTS_RECORD } from './patch-measurements'
import { readLegacyDetectionShapes } from './legacy-detection-file'
import type { PackageSourceLayout } from '~/features/data-flow/1.ingest/resolve-package-source-layout'
import {
  appendNdjsonRows,
  appendNdjsonRowsByKey,
  dirnameOf,
  findFoldersWithNewDetectorRuns,
  findUningestedNightFolders,
  groupPathsByFolder,
  isBotDetectionFileName,
  isPathInFolders,
  parseNdjson,
} from './incremental-nights'

const RECORDS = {
  patches: '02_records/patches.ndjson',
  patchSources: '02_records/patch-sources.ndjson',
  cameraDays: '02_records/camera-days.ndjson',
  deployments: '02_records/deployments.ndjson',
  currentClassifications: '02_records/current-classifications.ndjson',
  botClassifications: '03_classifications/_bot.ndjson',
} as const

export type NewNightsDetection = {
  /** Every folder the merge should process: new nights plus nights with a new run. */
  folders: string[]
  /** Each ingested night's current detector on disk (its `_botdetection.json`), by night id. */
  currentDetectorByNight?: Record<string, string>
  /** Night folders present on disk but absent from the records. */
  newNightFolders: string[]
  /**
   * Nights already in the records whose current detections on disk come from a
   * detector the records don't have — Process re-ran them with a new model.
   */
  newRunFolders: Array<{ folder: string; newDetectors: string[] }>
}

/**
 * How many current `_botdetection.json` files to read per ingested night to learn
 * its on-disk detector. A Process re-run rewrites every file in the folder with
 * the same `version`, so a small sample is enough and keeps the check cheap — it
 * runs on every dataset open, not just Refresh.
 */
const DETECTOR_SAMPLE_PER_FOLDER = 3

export type AddNewNightsResult = {
  folders: string[]
  patchesAdded: number
  cameraDaysAdded: number
  botRowsAdded: number
}

async function readTextSafe(io: DinalabAdapterIO, relativePath: string): Promise<string> {
  try {
    return await io.package.readText(relativePath)
  } catch {
    return ''
  }
}

/**
 * Finds night folders on disk that the package's records don't cover yet.
 * Read-only — makes no writes.
 */
export async function detectNewNightFolders(
  io: DinalabAdapterIO,
  options: { projectName?: string } = {},
): Promise<NewNightsDetection> {
  const empty: NewNightsDetection = { folders: [], newNightFolders: [], newRunFolders: [] }
  const foundPaths = await io.source.findFiles(isBotDetectionFileName)
  // Only session folders are offered (session-folders.ts): a reference folder inside a
  // session, or stray detections beside session folders, never become sessions.
  const botDetectionPaths = keepDetectionsInSessionFolders({
    paths: foundPaths,
    marks: await readSessionFolderMarks(io.source),
    projectName: options.projectName,
  }).kept
  if (!botDetectionPaths.length) return empty

  const patchesText = await readTextSafe(io, RECORDS.patches)
  const patchRows = parseNdjson<{ asset_path?: string; detector_id?: string; camera_day_id?: string }>(patchesText)
  const existingAssetPaths = patchRows
    .map((row) => row?.asset_path)
    .filter((path): path is string => typeof path === 'string' && !!path)

  // A night whose photos had no detections never gets a patch, so it would be offered
  // as new on every open and fail to add. Only folders with a detection count.
  const pathsByFolder = groupPathsByFolder(botDetectionPaths)
  const newNightFolders: string[] = []
  for (const folder of findUningestedNightFolders({ botDetectionPaths, existingAssetPaths })) {
    if (await folderHasDetections(io, pathsByFolder.get(folder) ?? [])) newNightFolders.push(folder)
  }

  // Which detectors the records already hold, per ingested night folder.
  const knownDetectorsByFolder = new Map<string, Set<string>>()
  const nightByFolder = new Map<string, string>()
  for (const row of patchRows) {
    const folder = typeof row?.asset_path === 'string' ? dirnameOf(row.asset_path) : ''
    if (!folder) continue
    if (typeof row.camera_day_id === 'string' && !nightByFolder.has(folder)) nightByFolder.set(folder, row.camera_day_id)
    let set = knownDetectorsByFolder.get(folder)
    if (!set) knownDetectorsByFolder.set(folder, (set = new Set()))
    if (typeof row.detector_id === 'string' && row.detector_id) set.add(row.detector_id)
  }

  // Sample the current detections of each ingested night to learn its detector.
  const onDiskDetectorsByFolder = new Map<string, Set<string>>()
  for (const [folder, paths] of pathsByFolder) {
    if (!knownDetectorsByFolder.has(folder)) continue // a brand-new night; handled above
    const detectors = new Set<string>()
    for (const path of paths.slice(0, DETECTOR_SAMPLE_PER_FOLDER)) {
      try {
        const parsed = JSON.parse(await io.source.readText(path)) as { version?: unknown }
        if (typeof parsed?.version === 'string' && parsed.version.trim()) detectors.add(parsed.version.trim())
      } catch {
        // unreadable/malformed file — skip; other samples still count
      }
    }
    if (detectors.size) onDiskDetectorsByFolder.set(folder, detectors)
  }

  const newRunFolders = findFoldersWithNewDetectorRuns({ onDiskDetectorsByFolder, knownDetectorsByFolder })

  const currentDetectorByNight: Record<string, string> = {}
  for (const [folder, detectors] of onDiskDetectorsByFolder) {
    const night = nightByFolder.get(folder)
    if (night && detectors.size === 1) currentDetectorByNight[night] = [...detectors][0]
  }

  const folders = [...new Set([...newNightFolders, ...newRunFolders.map((entry) => entry.folder)])].sort()
  return { folders, newNightFolders, newRunFolders, currentDetectorByNight }
}

/** Reads a folder's detection files a few at a time until one holds a detection. */
async function folderHasDetections(io: DinalabAdapterIO, paths: string[]): Promise<boolean> {
  const BATCH = 8
  for (let start = 0; start < paths.length; start += BATCH) {
    const counts = await Promise.all(
      paths.slice(start, start + BATCH).map(async (path) => {
        try {
          return readLegacyDetectionShapes(await io.source.readText(path)).length
        } catch {
          // Unreadable or malformed: let the merge report it rather than hide the night.
          return 1
        }
      }),
    )
    if (counts.some((count) => count > 0)) return true
  }
  return false
}

/** Wraps the source IO so `findFiles` only sees files inside `folders`. */
function createFolderScopedSourceIO(source: DinalabAdapterSourceIO, folders: Set<string>): DinalabAdapterSourceIO {
  return {
    exists: source.exists,
    readText: source.readText,
    readBinary: source.readBinary,
    findFiles: async (predicate) => {
      const all = await source.findFiles(predicate)
      return all.filter((path) => isPathInFolders(path, folders))
    },
  }
}

/**
 * Builds records for `folders` and appends them to the package.
 *
 * Writes only additive rows to patches / patch-sources / camera-days /
 * deployments / `_bot.ndjson`, plus bot rows for the new patches in
 * `current-classifications.ndjson`. The human classifier file is never touched.
 */
export async function addNewNightsToPackage(params: {
  datasetId: string
  io: DinalabAdapterIO
  folders: string[]
  humanClassifierId?: string
  packageRelativeSourcePrefix: string
  packageSourceLayout: PackageSourceLayout
  legacySourceRootName?: string
  originalSourceExists?: (relativePath: string) => Promise<boolean>
}): Promise<AddNewNightsResult> {
  const { datasetId, io, folders, packageRelativeSourcePrefix, packageSourceLayout, legacySourceRootName } = params

  if (!folders.length) {
    return { folders: [], patchesAdded: 0, cameraDaysAdded: 0, botRowsAdded: 0 }
  }

  const folderSet = new Set(folders)
  const scopedIO: DinalabAdapterIO = {
    ...io,
    source: createFolderScopedSourceIO(io.source, folderSet),
  }

  const built = await buildDinalabMothboxV1Records({
    datasetId,
    io: scopedIO,
    humanClassifierId: params.humanClassifierId,
    retainPatchesInSource: true,
    packageRelativeSourcePrefix,
    packageSourceLayout,
    legacySourceRootName,
    originalSourceExists: params.originalSourceExists,
  })

  // New lines are written in the package's own style (camelCase from format 4).
  const style = fileKeyStyleOfManifestText(await readTextSafe(io, 'dataset.json'))
  const patches = await appendRecord({ io, style, path: RECORDS.patches, additions: built.patches, key: 'patch_id' })
  await appendRecord({ io, style, path: RECORDS.patchSources, additions: built.patchSources, key: 'patch_id' })
  await appendRecord({ io, style, path: PATCH_MEASUREMENTS_RECORD, additions: built.measurements, key: 'patch_id' })
  const cameraDays = await appendRecord({
    io,
    style,
    path: RECORDS.cameraDays,
    additions: built.cameraDays,
    key: 'camera_day_id',
  })
  await appendRecord({ io, style, path: RECORDS.deployments, additions: built.deployments, key: 'deployment_id' })
  // New nights' sessions only; existing (possibly edited) sessions are never touched.
  // The sessions file is always camelCase and has its own reader.
  const sessionsText = await readTextSafe(io, PACKAGE_SESSIONS_RECORD)
  const knownSessions = new Set(parseSessionRecords(sessionsText).map((s) => s.sessionID))
  const newSessions = built.sessions.filter((s) => !knownSessions.has(s.sessionID))
  if (newSessions.length) {
    const base = sessionsText && !sessionsText.endsWith('\n') ? `${sessionsText}\n` : sessionsText
    await io.package.writeText(PACKAGE_SESSIONS_RECORD, base + serializeSessionRecords(newSessions))
  }
  // Custom device types the new nights describe; the dataset's own (possibly edited) types win.
  const deviceTypesText = await readTextSafe(io, PACKAGE_DEVICE_TYPES_RECORD)
  const knownDeviceTypes = new Set(parseDeviceTypes(deviceTypesText).map((t) => t.deviceTypeID))
  const newDeviceTypes = (built.deviceTypes ?? []).filter((t) => !knownDeviceTypes.has(t.deviceTypeID))
  if (newDeviceTypes.length) {
    const base = deviceTypesText && !deviceTypesText.endsWith('\n') ? `${deviceTypesText}\n` : deviceTypesText
    await io.package.writeText(PACKAGE_DEVICE_TYPES_RECORD, base + serializeDeviceTypes(newDeviceTypes))
  }
  // Likewise power setups.
  const powerText = await readTextSafe(io, PACKAGE_POWER_SOURCES_RECORD)
  const addedPower = newPowerSources(parsePowerSources(powerText), built.powerSources ?? [])
  if (addedPower.length) {
    const base = powerText && !powerText.endsWith('\n') ? `${powerText}\n` : powerText
    await io.package.writeText(PACKAGE_POWER_SOURCES_RECORD, base + serializePowerSources(addedPower))
  }

  // Bot classifications are an append-only log; new rows can't collide with
  // existing ones because their patch ids are new.
  const botText = await readTextSafe(io, RECORDS.botClassifications)
  const botMerged = appendNdjsonRows({ existingText: botText, additions: built.botRows, style })
  if (botMerged.addedCount) await io.package.writeText(RECORDS.botClassifications, botMerged.text)

  // current-classifications is keyed by patch — appending only brand-new patch
  // ids leaves every existing identification line untouched.
  const currentText = await readTextSafe(io, RECORDS.currentClassifications)
  const currentMerged = appendNdjsonRowsByKey({
    existingText: currentText,
    additions: built.botRows as Array<Record<string, unknown>>,
    key: 'patch_id',
    style,
  })
  if (currentMerged.addedCount) await io.package.writeText(RECORDS.currentClassifications, currentMerged.text)

  return {
    folders,
    patchesAdded: patches,
    cameraDaysAdded: cameraDays,
    botRowsAdded: botMerged.addedCount,
  }
}

async function appendRecord<T extends Record<string, unknown>>(params: {
  io: DinalabAdapterIO
  style: FileKeyStyle
  path: string
  additions: T[]
  key: keyof T & string
}): Promise<number> {
  const { io, path, additions, key, style } = params
  const existingText = await readTextSafe(io, path)
  const merged = appendNdjsonRowsByKey({ existingText, additions, key, style })
  if (merged.addedCount) await io.package.writeText(path, merged.text)
  return merged.addedCount
}
