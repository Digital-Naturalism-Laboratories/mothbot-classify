import type { CameraDayRecord, DeploymentRecord, PatchRecord, PatchSourceRecord } from '../../records'
import { DEFAULT_SITE_SEGMENT, isIsoDateOnly } from '../../hierarchy-display-labels'
import {
  normalizeIngestRelativePath,
  PACKAGE_ARCHIVE_DIR,
  stripPackageArchivePrefix,
} from '~/features/data-flow/1.ingest/reserved-paths'
import { patchIdFromImageFileName } from './adapter-patch-assets'

export type ParsedDinalabDeploymentFolder = {
  deploymentId: string
  datasetName?: string
  siteName?: string
  deviceId?: string
  deploymentDate?: string
}

/**
 * Joins the folders of a deployment that sits deeper in a project than one folder,
 * e.g. `DesertHouse/Cactus/<night>` → `DesertHouse~Cactus`. `/` is avoided because
 * slash-shaped ids mean `project/deployment/night` in older code; `~` is allowed in
 * file names everywhere and safe in URLs.
 */
export const DEPLOYMENT_PATH_SEPARATOR = '~'

export function parseDinalabDeploymentFolderName(folderName: string): ParsedDinalabDeploymentFolder {
  // A deployment deeper in the project (`DesertHouse~Cactus`): its own folder (the
  // last one) carries the site, device and date; the whole path is its id.
  if (folderName.includes(DEPLOYMENT_PATH_SEPARATOR)) {
    const last = folderName.split(DEPLOYMENT_PATH_SEPARATOR).filter(Boolean).pop() ?? folderName
    return { ...parseDinalabDeploymentFolderName(last), deploymentId: folderName.trim() }
  }
  const trimmed = folderName.trim()
  const dateMatch = trimmed.match(/_(\d{4}-\d{2}-\d{2})$/)
  if (!dateMatch) {
    if (isIsoDateOnly(trimmed)) {
      return { deploymentId: trimmed, deploymentDate: trimmed }
    }
    return { deploymentId: trimmed, siteName: trimmed }
  }

  const deploymentDate = dateMatch[1]
  const withoutDate = trimmed.slice(0, -dateMatch[0].length)
  const parts = withoutDate.split('_').filter(Boolean)
  if (parts.length < 2) {
    return { deploymentId: trimmed, deploymentDate }
  }

  const datasetName = parts[0]

  // Dataset_Site_YYYY-MM-DD (no device segment)
  if (parts.length === 2) {
    return {
      deploymentId: trimmed,
      datasetName,
      siteName: parts[1],
      deploymentDate,
    }
  }

  // Dataset_Site_…_Device_YYYY-MM-DD — last segment before the date is always the device
  const deviceId = parts[parts.length - 1]
  const siteName = parts.slice(1, -1).join('_')

  return {
    deploymentId: trimmed,
    datasetName,
    siteName,
    deviceId,
    deploymentDate,
  }
}

/**
 * True when `value` IS an ISO date (e.g. "2026-06-01") OR ends with one
 * (e.g. "cutTambor_2026-06-02"). Night folders sometimes carry a prefix —
 * a deployment/device label, a backup-source name, etc. — so a strict
 * `isIsoDateOnly` check incorrectly treats those folders as a brand new
 * deployment segment instead of recognizing them as the night folder.
 */
function looksLikeNightFolderSegment(value: string): boolean {
  const trimmed = (value ?? '').trim()
  if (!trimmed) return false
  if (isIsoDateOnly(trimmed)) return true
  return /(?:^|[_\-/])\d{4}-\d{2}-\d{2}$/.test(trimmed)
}

/** Extracts the trailing ISO date from a night-folder-like segment, e.g. "cutTambor_2026-06-02" -> "2026-06-02". */
function extractTrailingIsoDate(value: string): string | undefined {
  const trimmed = (value ?? '').trim()
  return trimmed.match(/(\d{4}-\d{2}-\d{2})$/)?.[1]
}

export function siteIdForDeployment(params: { datasetId: string; siteName: string }) {
  const { datasetId, siteName } = params
  return `${datasetId}/site/${siteName}`
}

export function buildCameraDayId(params: { deploymentId: string; nightDate: string }) {
  const { deploymentId, nightDate } = params
  return `${deploymentId}__${nightDate}`
}

export function inferNightDateFromPatchId(patchId: string): string | undefined {
  const match = patchId.match(/_(\d{4})_(\d{2})_(\d{2})__/)
  if (!match) return undefined
  return `${match[1]}-${match[2]}-${match[3]}`
}

function subtractOneDay(isoDate: string): string {
  const [year, month, day] = isoDate.split('-').map(Number)
  const d = new Date(Date.UTC(year, month - 1, day - 1))
  return d.toISOString().slice(0, 10)
}

export function inferNightDateFromBotJsonPath(botRelativePath: string): string | undefined {
  const segments = botRelativePath.replaceAll('\\', '/').split('/').filter(Boolean)
  const nightFolder = segments.length >= 2 ? segments[segments.length - 2] : undefined
  if (!nightFolder) return undefined

  const folderDate = nightFolder.match(/(\d{4}-\d{2}-\d{2})$/)?.[1]
  if (folderDate) return folderDate

  const fromFolder = inferNightDateFromPatchId(nightFolder)
  if (fromFolder) return fromFolder

  // No date in parent folder — extract date from the filename itself.
  // Handles layouts where images land directly in a location folder
  // (e.g. CIID_FenceYard/bowedBarbo_2026-07-06T22-03-07+02-00_botdetection.json).
  // Apply the noon boundary: hour < 12 means the image belongs to the previous
  // calendar night (recording sessions run noon-to-noon, not midnight-to-midnight).
  const fileName = segments[segments.length - 1] ?? ''
  const tsMatch = fileName.match(/(\d{4}-\d{2}-\d{2})T(\d{2})/i)
  if (tsMatch) {
    const [, date, hourStr] = tsMatch
    if (parseInt(hourStr, 10) < 12) return subtractOneDay(date)
    return date
  }
  // Filename has a date but no time — use calendar date as-is.
  return fileName.match(/(\d{4}-\d{2}-\d{2})/)?.[1]
}

export function resolveDeploymentContextFromPatchPath(params: {
  patchRelativePath: string
  datasetId: string
  legacySourceRootName?: string
}): {
  deploymentId: string
  siteId: string
  siteName: string
  nightDate: string
  cameraDayId: string
} {
  const { patchRelativePath, datasetId, legacySourceRootName } = params
  const normalized = patchRelativePath.replaceAll('\\', '/')
  const parts = normalized.split('/').filter(Boolean)
  const fileName = parts[parts.length - 1] ?? ''
  const dirParts = parts.slice(0, -1)

  const patchesIndex = dirParts.findIndex((segment) => segment.toLowerCase() === 'patches')
  let pathSegmentsBeforeNight: string[]
  let nightSegment: string | undefined

  if (patchesIndex >= 0) {
    pathSegmentsBeforeNight = dirParts.slice(0, patchesIndex)
    if (patchesIndex > 0) nightSegment = dirParts[patchesIndex - 1]
  } else if (dirParts.length > 0 && looksLikeNightFolderSegment(dirParts[dirParts.length - 1])) {
    nightSegment = dirParts[dirParts.length - 1]
    pathSegmentsBeforeNight = dirParts.slice(0, -1)
  } else {
    pathSegmentsBeforeNight = dirParts
  }

  const deploymentFolder =
    pathSegmentsBeforeNight.length >= 2
      ? pathSegmentsBeforeNight.join(DEPLOYMENT_PATH_SEPARATOR) // deeper folders: everything above the night
      : resolveDeploymentFolderFromBotPath({
          botDirSegments: pathSegmentsBeforeNight,
          legacySourceRootName,
          datasetId,
        })
  const parsed = parseDinalabDeploymentFolderName(deploymentFolder)
  const deploymentId = parsed.deploymentId
  const siteName = parsed.siteName ?? (isIsoDateOnly(deploymentFolder) ? DEFAULT_SITE_SEGMENT : deploymentFolder)
  const siteId = siteIdForDeployment({ datasetId, siteName })

  const patchIdStem = patchIdFromImageFileName(fileName)
  const nightDate =
    (nightSegment ? (isIsoDateOnly(nightSegment) ? nightSegment : extractTrailingIsoDate(nightSegment)) : undefined) ??
    inferNightDateFromPatchId(patchIdStem) ??
    parsed.deploymentDate ??
    'unknown-night'

  const cameraDayId = buildCameraDayId({ deploymentId, nightDate })

  return { deploymentId, siteId, siteName, nightDate, cameraDayId }
}

export function resolveDeploymentContext(params: {
  botRelativePath: string
  datasetId: string
  /** Folder name when the user picked a single deployment directory (bot JSON at its root). */
  legacySourceRootName?: string
}): {
  deploymentId: string
  siteId: string
  siteName: string
  nightDate: string
  cameraDayId: string
} {
  const { botRelativePath, datasetId, legacySourceRootName } = params
  const botDir = dirnameRelative(botRelativePath)
  const segments = botDir.replaceAll('\\', '/').split('/').filter(Boolean)
  const legacyRoot = legacySourceRootName?.trim()

  // Folders above the night folder name the deployment. One folder (the usual
  // <deployment>/<night>) keeps the older rule; deeper ones join with `~`.
  const deploymentFolder =
    segments.length >= 3
      ? segments.slice(0, -1).join(DEPLOYMENT_PATH_SEPARATOR)
      : resolveDeploymentFolderFromBotPath({
          botDirSegments: segments,
          legacySourceRootName: legacyRoot,
          datasetId,
        })
  const parsed = parseDinalabDeploymentFolderName(deploymentFolder)
  const deploymentId = parsed.deploymentId
  const siteName = parsed.siteName ?? (isIsoDateOnly(deploymentFolder) ? DEFAULT_SITE_SEGMENT : deploymentFolder)
  const siteId = siteIdForDeployment({ datasetId, siteName })

  const nightDate = resolveNightDateFromBotPath({
    botRelativePath,
    botDirSegments: segments,
    legacySourceRootName: legacyRoot,
    parsedDeploymentDate: parsed.deploymentDate,
  })

  const cameraDayId = buildCameraDayId({ deploymentId, nightDate })

  return { deploymentId, siteId, siteName, nightDate, cameraDayId }
}

export function resolveLegacySourceRootForPackage(params: {
  explicitLegacySourceRootName?: string
  patchSources?: Array<{ original_bot_detection_path?: string }>
  indexedPaths?: string[]
}): string | undefined {
  const explicit = params.explicitLegacySourceRootName?.trim()
  if (explicit) return explicit

  const fromPatchSources = inferLegacySourceRootNameFromPatchSources(params.patchSources ?? [])
  if (fromPatchSources) return fromPatchSources

  return inferLegacySourceRootFromIndexedPaths(params.indexedPaths ?? [])
}

export function enrichPatchesFromPatchSources(params: {
  patches: PatchRecord[]
  patchSources: PatchSourceRecord[]
  datasetId: string
  legacySourceRootName?: string
  indexedPaths?: string[]
  /** The project names deployments by their folders (dataset.json `deploymentNaming: path`). */
  namedByPath?: boolean
}): PatchRecord[] {
  const { patches, patchSources, datasetId } = params
  // A project whose deployments are named by their folders (`DesertHouse~Cactus`) is
  // never an older wrapped layout, even when every path starts with the same folder
  // (a project with one folder at its top): keep that folder in the paths.
  const pathNamed = params.namedByPath || patches.some((patch) => patch.deployment_id?.includes(DEPLOYMENT_PATH_SEPARATOR))
  const legacySourceRootName = pathNamed
    ? undefined
    : resolveLegacySourceRootForPackage({
        explicitLegacySourceRootName: params.legacySourceRootName,
        patchSources,
        indexedPaths: params.indexedPaths,
      })

  if (!patchSources.length) return patches
  if (packageNeedsWrappedDeploymentHierarchyRepair(patches) && !legacySourceRootName) {
    console.warn('🚨 enrichPatches: wrapped deployment layout detected but legacy source root is unknown', {
      deploymentIds: [...new Set(patches.map((patch) => patch.deployment_id))],
    })
    return patches
  }

  const sourceByPatchId = new Map(patchSources.filter((row) => row.patch_id).map((row) => [row.patch_id, row]))

  return patches.map((patch) => {
    const source = sourceByPatchId.get(patch.patch_id)
    const botPath = source?.original_bot_detection_path?.trim()
    if (!botPath) return patch

    const hierarchy = resolveDeploymentContext({
      botRelativePath: botPathRelativeToLegacyRoot({ botPath, legacySourceRootName }),
      datasetId,
      legacySourceRootName,
    })

    return {
      ...patch,
      deployment_id: hierarchy.deploymentId,
      camera_day_id: hierarchy.cameraDayId,
    }
  })
}

export function inferLegacySourceRootFromIndexedPaths(paths: string[]): string | undefined {
  const normalized = paths.map((path) => normalizeIngestRelativePath(path)).filter(Boolean)
  const topLevelDirs = new Set<string>()

  for (const path of normalized) {
    const parts = path.split('/').filter(Boolean)
    const firstSegment = parts[0]
    if (!firstSegment) continue

    const rootCandidate =
      firstSegment.toLowerCase() === PACKAGE_ARCHIVE_DIR.toLowerCase() ? parts[1] : firstSegment
    if (rootCandidate && !isIsoDateOnly(rootCandidate)) topLevelDirs.add(rootCandidate)
  }

  const candidates = [...topLevelDirs].filter((segment) => !isIsoDateOnly(segment))
  const withDateNightFolders = candidates.filter((root) =>
    normalized.some((path) => {
      const parts = path.split('/').filter(Boolean)
      const deployIndex =
        parts[0]?.toLowerCase() === PACKAGE_ARCHIVE_DIR.toLowerCase() ? 1 : 0
      const nightIndex = deployIndex + 1
      return (
        parts[deployIndex] === root &&
        parts.length > nightIndex &&
        isIsoDateOnly(parts[nightIndex] ?? '')
      )
    }),
  )

  if (withDateNightFolders.length !== 1) return undefined
  return withDateNightFolders[0]
}

export function packageNeedsWrappedDeploymentHierarchyRepair(patches: PatchRecord[]): boolean {
  const deploymentIds = [...new Set(patches.map((patch) => patch.deployment_id).filter(Boolean))]
  if (deploymentIds.length < 2) return false
  return deploymentIds.every((deploymentId) => isIsoDateOnly(deploymentId ?? ''))
}

export function inferLegacySourceRootNameFromPatchSources(
  patchSources: Array<{ original_bot_detection_path?: string }>,
): string | undefined {
  const deploymentRoots = new Set<string>()

  for (const source of patchSources) {
    const path = source.original_bot_detection_path?.replaceAll('\\', '/').replace(/^\/+/, '')
    if (!path) continue

    const segments = path.split('/').filter(Boolean)
    const firstSegment = segments[0]
    if (!firstSegment || isIsoDateOnly(firstSegment)) continue

    const deploymentSegment =
      firstSegment.toLowerCase() === PACKAGE_ARCHIVE_DIR.toLowerCase() ? segments[1] : firstSegment
    if (!deploymentSegment || isIsoDateOnly(deploymentSegment)) continue
    deploymentRoots.add(deploymentSegment)
  }

  if (deploymentRoots.size !== 1) return undefined
  return [...deploymentRoots][0]
}

function resolveDeploymentFolderFromBotPath(params: {
  botDirSegments: string[]
  legacySourceRootName?: string
  datasetId: string
}): string {
  const { botDirSegments, legacySourceRootName, datasetId } = params

  if (botDirSegments.length === 0) {
    return legacySourceRootName || datasetId
  }

  const firstSegment = botDirSegments[0]
  if (legacySourceRootName && looksLikeNightFolderSegment(firstSegment)) {
    return legacySourceRootName
  }

  return firstSegment || legacySourceRootName || datasetId
}

function resolveNightDateFromBotPath(params: {
  botRelativePath: string
  botDirSegments: string[]
  legacySourceRootName?: string
  parsedDeploymentDate?: string
}): string {
  const { botRelativePath, botDirSegments, legacySourceRootName, parsedDeploymentDate } = params

  if (legacySourceRootName && botDirSegments.length >= 1 && looksLikeNightFolderSegment(botDirSegments[0])) {
    const exact = isIsoDateOnly(botDirSegments[0]) ? botDirSegments[0] : undefined
    return exact ?? extractTrailingIsoDate(botDirSegments[0]) ?? botDirSegments[0]
  }

  const fromPath = inferNightDateFromBotJsonPath(botRelativePath)
  if (fromPath) return fromPath

  return parsedDeploymentDate ?? 'unknown-night'
}

function botPathRelativeToLegacyRoot(params: { botPath: string; legacySourceRootName?: string }) {
  const { botPath, legacySourceRootName } = params
  const normalized = stripPackageArchivePrefix(botPath)

  const legacyRoot = legacySourceRootName?.trim()
  if (!legacyRoot) return normalized

  const prefix = `${legacyRoot}/`
  if (normalized.startsWith(prefix)) return normalized.slice(prefix.length)
  return normalized
}

export function buildDeploymentAndCameraDayRecords(params: {
  datasetId: string
  patches: PatchRecord[]
}): { deployments: DeploymentRecord[]; cameraDays: CameraDayRecord[] } {
  const { datasetId, patches } = params
  const deploymentsById = new Map<string, DeploymentRecord>()
  const cameraDaysById = new Map<string, CameraDayRecord>()

  for (const patch of patches) {
    const deploymentId = patch.deployment_id
    const cameraDayId = patch.camera_day_id
    if (!deploymentId || !cameraDayId) continue

    if (!deploymentsById.has(deploymentId)) {
      const parsed = parseDinalabDeploymentFolderName(deploymentId)
      const siteName = parsed.siteName ?? (isIsoDateOnly(deploymentId) ? DEFAULT_SITE_SEGMENT : deploymentId)
      deploymentsById.set(deploymentId, {
        deployment_id: deploymentId,
        site_id: siteIdForDeployment({ datasetId, siteName }),
        device_id: parsed.deviceId,
        site_name_from_folder: parsed.siteName,
        device_id_from_folder: parsed.deviceId,
        deployment_start_from_folder: parsed.deploymentDate,
        dataset_name_from_folder: parsed.datasetName,
      })
    }

    if (!cameraDaysById.has(cameraDayId)) {
      const nightDate = cameraDayId.split('__').pop() ?? undefined
      cameraDaysById.set(cameraDayId, {
        camera_day_id: cameraDayId,
        deployment_id: deploymentId,
        device_id: deploymentsById.get(deploymentId)?.device_id,
        night_date: nightDate,
      })
    }
  }

  return {
    deployments: [...deploymentsById.values()].sort((a, b) => a.deployment_id.localeCompare(b.deployment_id)),
    cameraDays: [...cameraDaysById.values()].sort((a, b) => a.camera_day_id.localeCompare(b.camera_day_id)),
  }
}

/** Deployment fields named from folders; every other field (field sheet, EXIF) can carry over. */
const FOLDER_DERIVED_DEPLOYMENT_FIELDS = new Set<keyof DeploymentRecord>([
  'deployment_id',
  'site_id',
  'device_id',
  'site_name_from_folder',
  'device_id_from_folder',
  'deployment_start_from_folder',
  'dataset_name_from_folder',
])

/**
 * Adds night and deployment records for patches the records don't cover.
 *
 * Patches take their deployment and night from their folders when a project opens.
 * A project set up by an older build can have records that name them differently:
 * before 2026-11-28, `frijoles_1/Aquabugs_AB25_prizeViper_2026-11-07/<night>` was
 * deployment `frijoles_1`, so the records held one deployment per top folder. Without
 * this, every patch whose night isn't in the records is shown in the first night.
 *
 * When records are completed, nights and deployments no patch is in any more are
 * dropped. An older deployment's field-sheet details carry over when it became exactly
 * one deployment, and that deployment came only from it.
 */
export function completeHierarchyRecordsFromPatches(params: {
  datasetId: string
  deployments: DeploymentRecord[]
  cameraDays: CameraDayRecord[]
  /** Patches with the deployment and night they're shown under. */
  patches: PatchRecord[]
  /** The same patches, in the same order, as the records have them. */
  recordPatches?: PatchRecord[]
}): { deployments: DeploymentRecord[]; cameraDays: CameraDayRecord[]; addedNights: number; uncoveredPatches: number } {
  const { datasetId, deployments, cameraDays, patches } = params
  const knownNights = new Set(cameraDays.map((night) => night.camera_day_id))
  const uncoveredIndexes: number[] = []
  patches.forEach((patch, index) => {
    if (patch.camera_day_id && !knownNights.has(patch.camera_day_id)) uncoveredIndexes.push(index)
  })
  if (!uncoveredIndexes.length) return { deployments, cameraDays, addedNights: 0, uncoveredPatches: 0 }

  const built = buildDeploymentAndCameraDayRecords({
    datasetId,
    patches: uncoveredIndexes.map((index) => patches[index]),
  })

  const nightsWithPatches = new Set<string>()
  for (const patch of patches) if (patch.camera_day_id) nightsWithPatches.add(patch.camera_day_id)
  const nights = [...cameraDays.filter((night) => nightsWithPatches.has(night.camera_day_id)), ...built.cameraDays]
  const deploymentsInUse = new Set(nights.map((night) => night.deployment_id).filter(Boolean))

  // Which older deployment each new one came from, to carry its details over.
  const recordPatches = params.recordPatches?.length === patches.length ? params.recordPatches : undefined
  const olderByNew = new Map<string, Set<string>>()
  const newByOlder = new Map<string, Set<string>>()
  if (recordPatches) {
    for (const index of uncoveredIndexes) {
      const newer = patches[index].deployment_id
      const older = recordPatches[index].deployment_id
      if (!newer || !older || newer === older) continue
      olderByNew.set(newer, (olderByNew.get(newer) ?? new Set()).add(older))
      newByOlder.set(older, (newByOlder.get(older) ?? new Set()).add(newer))
    }
  }
  const recordById = new Map(deployments.map((deployment) => [deployment.deployment_id, deployment]))
  const carriedDetails = (deploymentId: string): Partial<DeploymentRecord> => {
    const olders = olderByNew.get(deploymentId)
    if (olders?.size !== 1) return {}
    const older = [...olders][0]
    if (newByOlder.get(older)?.size !== 1) return {}
    const record = recordById.get(older)
    if (!record) return {}
    const details: Partial<DeploymentRecord> = {}
    for (const [key, value] of Object.entries(record) as Array<[keyof DeploymentRecord, unknown]>) {
      if (!FOLDER_DERIVED_DEPLOYMENT_FIELDS.has(key) && value !== undefined) {
        ;(details as Record<string, unknown>)[key] = value
      }
    }
    return details
  }

  const added = built.deployments
    .filter((deployment) => !recordById.has(deployment.deployment_id))
    .map((deployment) => ({ ...carriedDetails(deployment.deployment_id), ...withoutUndefined(deployment) }))

  return {
    deployments: [...deployments.filter((deployment) => deploymentsInUse.has(deployment.deployment_id)), ...added].sort(
      (a, b) => a.deployment_id.localeCompare(b.deployment_id),
    ),
    cameraDays: nights.sort((a, b) => a.camera_day_id.localeCompare(b.camera_day_id)),
    addedNights: built.cameraDays.length,
    uncoveredPatches: uncoveredIndexes.length,
  }
}

function withoutUndefined<T extends object>(record: T): T {
  return Object.fromEntries(Object.entries(record).filter(([, value]) => value !== undefined)) as T
}

function dirnameRelative(filePath: string): string {
  const normalized = filePath.replaceAll('\\', '/')
  const parts = normalized.split('/').filter(Boolean)
  if (parts.length <= 1) return ''
  return parts.slice(0, -1).join('/')
}
