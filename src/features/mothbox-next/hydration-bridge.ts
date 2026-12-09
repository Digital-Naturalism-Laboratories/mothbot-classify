import type { PatchEntity } from '~/stores/entities/5.patches'
import type { PhotoEntity } from '~/stores/entities/photos'
import type { ProjectEntity } from '~/stores/entities/1.projects'
import type { SiteEntity } from '~/stores/entities/2.sites'
import type { DeploymentEntity } from '~/stores/entities/3.deployments'
import type { LeafGroupEntity } from '~/stores/entities/leaf-groups'
import type { DetectionEntity } from '~/models/detection.types'
import type { IndexedFile } from '~/stores/entities/photos'
import type { CameraDayRecord, DeploymentRecord, PatchRecord, PatchSourceRecord } from './records'
import type { ClassificationRecord } from './records'
import type { PatchMeasurementRecord } from './patch-measurements'
import { detectionFromClassification } from './classification-to-detection'
import { occurrenceIdOfPatch } from './identifications'
import { parseLabelledBox } from '~/models/box-formats'
import {
  buildDeploymentAndCameraDayRecords,
  completeHierarchyRecordsFromPatches,
  enrichPatchesFromPatchSources,
  packageNeedsWrappedDeploymentHierarchyRepair,
  siteIdForDeployment,
} from './adapters/dinalab-mothbox-v1/derive-dinalab-hierarchy'
import { defaultLeafCameraDayId } from './hierarchy-manifest'
import { isPatchImagesOnlyPackage, FLAT_PATCH_IMAGES_LEAF_LABEL } from './normalize-flat-patch-images-records'
import {
  DEFAULT_SITE_SEGMENT,
  deploymentRecordDisplayName,
  isIsoDateOnly,
  siteDisplayNameForDeployment,
} from './hierarchy-display-labels'
import { resolveIndexedEntry } from './package-indexed-access'
import { resolveSourcePhotoAssetPathForPatchSource } from './migrate-package-source-to-archive'

export type HydratedPackageEntities = {
  projects: Record<string, ProjectEntity>
  sites: Record<string, SiteEntity>
  deployments: Record<string, DeploymentEntity>
  nights: Record<string, LeafGroupEntity>
  photos: Record<string, PhotoEntity>
  patches: Record<string, PatchEntity>
  detections: Record<string, DetectionEntity>
  /**
   * Set when the project's night records didn't cover every patch (set up by an older
   * build) and were completed from the patches' folders; the sessions list uses these.
   */
  completedHierarchyRecords?: {
    deployments: DeploymentRecord[]
    cameraDays: CameraDayRecord[]
    /** Each patch's deployment and night as shown. */
    patches: Array<Pick<PatchRecord, 'patch_id' | 'deployment_id' | 'camera_day_id'>>
  }
}

function syntheticPhotoId(params: { patch: PatchRecord; patchSourcesById: Record<string, PatchSourceRecord> }): string {
  const { patch, patchSourcesById } = params
  const sourcePhotoId = patchSourcesById[patch.patch_id]?.source_photo_id
  if (sourcePhotoId) return `${sourcePhotoId}.jpg`
  const base = patch.patch_id.replace(/\.(pt|jpg|jpeg|png)$/i, '')
  return `${base}.jpg`
}

function buildHierarchyFromRecords(params: {
  datasetId: string
  deployments: DeploymentRecord[]
  cameraDays: CameraDayRecord[]
}) {
  const { datasetId, deployments, cameraDays } = params

  const projects: Record<string, ProjectEntity> = {
    [datasetId]: { id: datasetId, name: datasetId },
  }

  const sites: Record<string, SiteEntity> = {}
  const deps: Record<string, DeploymentEntity> = {}
  const nights: Record<string, LeafGroupEntity> = {}

  for (const d of deployments) {
    const siteId = resolveDeploymentSiteId({ datasetId, deployment: d })
    const siteLabel = siteDisplayNameForDeployment({ siteId, deployment: d }) || datasetId
    sites[siteId] = sites[siteId] ?? { id: siteId, name: siteLabel, projectId: datasetId }
    deps[d.deployment_id] = {
      id: d.deployment_id,
      name: deploymentRecordDisplayName(d),
      projectId: datasetId,
      siteId,
    }
  }

  for (const cd of cameraDays) {
    const deploymentId = cd.deployment_id ?? `${datasetId}/deployment`
    const siteId = deps[deploymentId]?.siteId ?? `${datasetId}/site`
    if (!deps[deploymentId]) {
      const fallbackDeployment: DeploymentRecord = { deployment_id: deploymentId, site_id: siteId }
      const siteLabel = siteDisplayNameForDeployment({ siteId, deployment: fallbackDeployment }) || datasetId
      sites[siteId] = sites[siteId] ?? { id: siteId, name: siteLabel, projectId: datasetId }
      deps[deploymentId] = {
        id: deploymentId,
        name: deploymentRecordDisplayName(fallbackDeployment),
        projectId: datasetId,
        siteId,
      }
    }
    nights[cd.camera_day_id] = {
      id: cd.camera_day_id,
      name: cd.night_date ?? cd.camera_day_id,
      datasetId,
      siteId,
      deploymentId,
    }
  }

  const firstNightId = Object.keys(nights)[0]
  const defaultNightId = firstNightId ?? `${datasetId}/night/default`
  const defaultDeploymentId =
    (firstNightId ? nights[firstNightId]?.deploymentId : undefined) ??
    deps[Object.keys(deps)[0] ?? '']?.id ??
    `${datasetId}/deployment/default`
  const defaultSiteId =
    deps[defaultDeploymentId]?.siteId ?? sites[Object.keys(sites)[0] ?? '']?.id ?? `${datasetId}/site/default`

  if (!firstNightId) {
    sites[defaultSiteId] = sites[defaultSiteId] ?? { id: defaultSiteId, name: defaultSiteId, projectId: datasetId }
    deps[defaultDeploymentId] = deps[defaultDeploymentId] ?? {
      id: defaultDeploymentId,
      name: defaultDeploymentId,
      projectId: datasetId,
      siteId: defaultSiteId,
    }
    nights[defaultNightId] = {
      id: defaultNightId,
      name: defaultNightId,
      datasetId,
      siteId: defaultSiteId,
      deploymentId: defaultDeploymentId,
    }
  }

  return { projects, sites, deployments: deps, nights, defaultNightId, defaultDeploymentId, defaultSiteId }
}

function shouldRebuildHierarchyRecordsFromPatches(params: {
  patches: PatchRecord[]
  deployments: DeploymentRecord[]
}) {
  const { patches, deployments } = params
  if (deployments.length === 0) return true
  if (packageNeedsWrappedDeploymentHierarchyRepair(patches)) return true
  if (deployments.every((deployment) => isIsoDateOnly(deployment.deployment_id))) return true
  return false
}

/** A deployment's site: from the field sheet (`site_name`), never from its folder's name. */
function resolveDeploymentSiteId(params: { datasetId: string; deployment: DeploymentRecord }) {
  const { datasetId, deployment } = params
  const siteName = deployment.site_name?.trim()
  return siteIdForDeployment({ datasetId, siteName: siteName || DEFAULT_SITE_SEGMENT })
}

function buildFlatLeafHierarchyFromRecords(params: { datasetId: string; cameraDays: CameraDayRecord[] }) {
  const { datasetId, cameraDays } = params
  const leaf = cameraDays[0]
  const leafId = leaf?.camera_day_id ?? defaultLeafCameraDayId(datasetId)
  const leafName = leaf?.night_date ?? FLAT_PATCH_IMAGES_LEAF_LABEL

  const projects: Record<string, ProjectEntity> = {
    [datasetId]: { id: datasetId, name: datasetId },
  }

  const nights: Record<string, LeafGroupEntity> = {
    [leafId]: {
      id: leafId,
      name: leafName,
      datasetId,
      siteId: `${datasetId}/site/default`,
      deploymentId: `${datasetId}/deployment/default`,
    },
  }

  return {
    projects,
    sites: {},
    deployments: {},
    nights,
    defaultNightId: leafId,
    defaultDeploymentId: `${datasetId}/deployment/default`,
    defaultSiteId: `${datasetId}/site/default`,
  }
}

/**
 * The project's patches with the deployment and night their folders give them, as
 * opening the project shows them. Rewriting a project's night records uses the same
 * reading, so the files end up saying what Classify shows.
 */
export function patchesNamedByFolders(params: {
  datasetId: string
  manifest: import('./dataset-manifest').MothboxNextDatasetManifest
  patches: PatchRecord[]
  patchSources: PatchSourceRecord[]
  cameraDays: CameraDayRecord[]
  legacySourceRootName?: string
  indexedPaths?: string[]
}): PatchRecord[] {
  const { datasetId, manifest, patchSources, cameraDays, legacySourceRootName, indexedPaths } = params
  const recordPatches = params.patches
  let patches = patchSources.length
    ? enrichPatchesFromPatchSources({
        patches: recordPatches,
        patchSources,
        datasetId,
        legacySourceRootName,
        indexedPaths,
        namedByPath: manifest.deployment_naming === 'path',
      })
    : recordPatches

  // Check the naming against the project's own night records: when reading the paths
  // as an older wrapped layout files patches under nights the records don't have, and
  // naming them by their folders does match (a project combined before dataset.json
  // said so), use the folder names.
  // (Not for older packages whose night records are known to be wrong and are rebuilt
  // from the paths on purpose.)
  if (
    patchSources.length &&
    manifest.deployment_naming !== 'path' &&
    cameraDays.length &&
    !packageNeedsWrappedDeploymentHierarchyRepair(recordPatches)
  ) {
    const known = new Set(cameraDays.map((cameraDay) => cameraDay.camera_day_id))
    const matching = (list: PatchRecord[]) => {
      let n = 0
      for (const patch of list) if (patch.camera_day_id && known.has(patch.camera_day_id)) n++
      return n
    }
    const matched = matching(patches)
    if (matched < patches.length) {
      const byFolders = enrichPatchesFromPatchSources({ patches: recordPatches, patchSources, datasetId, indexedPaths, namedByPath: true })
      if (matching(byFolders) === byFolders.length) patches = byFolders
    }
  }
  return patches
}

export function hydratePackageEntities(params: {
  datasetId: string
  manifest: import('./dataset-manifest').MothboxNextDatasetManifest
  patches: PatchRecord[]
  patchSources?: PatchSourceRecord[]
  deployments: DeploymentRecord[]
  cameraDays: CameraDayRecord[]
  resolvedClassifications: ClassificationRecord[]
  classificationFiles?: Array<{ path: string; rows: ClassificationRecord[] }>
  measurements?: Record<string, PatchMeasurementRecord>
  indexedByAssetPath: Record<string, IndexedFile>
  sourceResolutionByPath?: Record<string, IndexedFile>
  packageRoot?: string
  legacySourceRootName?: string
  indexedPaths?: string[]
}): HydratedPackageEntities {
  const {
    datasetId,
    manifest,
    patchSources = [],
    resolvedClassifications,
    classificationFiles = [],
    measurements,
    indexedByAssetPath,
    sourceResolutionByPath = {},
    packageRoot = '',
    legacySourceRootName,
    indexedPaths,
  } = params

  let patches = patchesNamedByFolders({
    datasetId,
    manifest,
    patches: params.patches,
    patchSources,
    cameraDays: params.cameraDays,
    legacySourceRootName,
    indexedPaths,
  })

  const flatPatchImages = isPatchImagesOnlyPackage({
    manifest,
    patchSources,
    patches,
    deployments: params.deployments,
  })
  if (flatPatchImages) {
    const leafId = defaultLeafCameraDayId(datasetId)
    patches = patches.map((patch) => ({
      ...patch,
      camera_day_id: leafId,
      deployment_id: undefined,
    }))
  }

  const patchSourcesById: Record<string, PatchSourceRecord> = {}
  for (const source of patchSources) {
    if (source.patch_id) patchSourcesById[source.patch_id] = source
  }

  const recordHierarchy = flatPatchImages
    ? {
        deployments: [] as DeploymentRecord[],
        cameraDays: [{ camera_day_id: defaultLeafCameraDayId(datasetId), night_date: FLAT_PATCH_IMAGES_LEAF_LABEL }],
      }
    : shouldRebuildHierarchyRecordsFromPatches({
        patches,
        deployments: params.deployments,
      })
      ? buildDeploymentAndCameraDayRecords({ datasetId, patches })
      : { deployments: params.deployments, cameraDays: params.cameraDays }

  // Every patch is shown in its own night: records from an older build that name
  // nights differently are completed from the patches' folders.
  const completed = flatPatchImages
    ? undefined
    : completeHierarchyRecordsFromPatches({ datasetId, ...recordHierarchy, patches, recordPatches: params.patches })
  if (completed?.uncoveredPatches) {
    console.warn('🌀 hydratePackageEntities: night records completed from patch folders', {
      datasetId,
      uncoveredPatches: completed.uncoveredPatches,
      addedNights: completed.addedNights,
      nights: completed.cameraDays.length,
    })
  }
  const hierarchyRecords = completed ?? recordHierarchy

  const hierarchy = flatPatchImages
    ? buildFlatLeafHierarchyFromRecords({ datasetId, cameraDays: hierarchyRecords.cameraDays })
    : buildHierarchyFromRecords({
        datasetId,
        deployments: hierarchyRecords.deployments,
        cameraDays: hierarchyRecords.cameraDays,
      })
  const photos: Record<string, PhotoEntity> = {}
  const patchesOut: Record<string, PatchEntity> = {}
  const detections: Record<string, DetectionEntity> = {}

  const classificationByPatch = new Map(resolvedClassifications.map((r) => [r.patch_id, r]))
  const botMetadataByPatch = buildBotMetadataByPatch({ classificationFiles })
  // Collect all unique rootDir handles from sourceResolutionByPath. Source photos may live
  // in the package itself (rootDir=packageHandle) OR in a sibling source folder
  // (rootDir=originalSourceHandle). We pass all candidates so the virtual entry can try
  // each in turn until getDirectoryHandle succeeds.
  const sourceRootDirsSet = new Set<unknown>()
  for (const f of Object.values(sourceResolutionByPath)) {
    if (f.rootDir) sourceRootDirsSet.add(f.rootDir)
  }
  const sourceRootDirs = [...sourceRootDirsSet]

  for (const patch of patches) {
    const leafGroupId = patch.camera_day_id && hierarchy.nights[patch.camera_day_id]
      ? patch.camera_day_id
      : hierarchy.defaultNightId
    // The session folder a night's photos are in, as on disk (shown in the project tree).
    const night = hierarchy.nights[leafGroupId]
    if (night && night.folderName === undefined) {
      const botPath = patchSourcesById[patch.patch_id]?.original_bot_detection_path
      const folder = botPath ? botPath.replaceAll('\\', '/').split('/').filter(Boolean).slice(-2, -1)[0] : undefined
      if (folder && !flatPatchImages) night.folderName = folder
    }
    const photoId = syntheticPhotoId({ patch, patchSourcesById })
    const imageFile = indexedByAssetPath[patch.asset_path]

    if (!photos[photoId]) {
      const sourceRow = patchSourcesById[patch.patch_id]
      const photoAssetPath = sourceRow ? resolveSourcePhotoAssetPathForPatchSource(sourceRow) : undefined
      const photoImageFile = photoAssetPath
        ? resolveIndexedEntry({
            byPath: sourceResolutionByPath,
            packageRoot,
            filePath: photoAssetPath,
            archiveFallback: true,
            rootDirs: sourceRootDirs,
          })
        : undefined

      photos[photoId] = { id: photoId, name: photoId, leafGroupId, imageFile: photoImageFile }
    }

    const sourceMeta = patchSourcesById[patch.patch_id]?.source_metadata as Record<string, unknown> | undefined
    const latitude = typeof sourceMeta?.latitude === 'string' ? sourceMeta.latitude : null
    const longitude = typeof sourceMeta?.longitude === 'string' ? sourceMeta.longitude : null

    const patchSourceRecord = patchSourcesById[patch.patch_id]
    const botDetectionPath = patchSourceRecord?.original_bot_detection_path ?? patchSourceRecord?.metadata_path
    const botDetectionJsonName = botDetectionPath ? botDetectionPath.replace(/\\/g, '/').split('/').pop() : undefined

    patchesOut[patch.patch_id] = {
      id: patch.patch_id,
      name: patch.patch_id,
      leafGroupId,
      photoId,
      ...(patch.captured_at ? { capturedAt: patch.captured_at } : {}),
      imageFile,
      ...(latitude ? { latitude } : {}),
      ...(longitude ? { longitude } : {}),
      ...(botDetectionJsonName ? { botDetectionJsonName } : {}),
      ...(botDetectionPath ? { originalBotDetectionPath: botDetectionPath } : {}),
      ...(patch.detector_id ? { detectorId: patch.detector_id } : {}),
      ...(typeof measurements?.[patch.patch_id]?.blur_score === 'number'
        ? { blurScore: measurements[patch.patch_id].blur_score }
        : {}),
    }

    const patchDetectionMetadata = detectionMetadataFromPatch({
      patch,
      patchSource: patchSourcesById[patch.patch_id],
      botMetadata: botMetadataByPatch.get(patch.patch_id),
      measurement: measurements?.[patch.patch_id],
    })
    const classification = classificationByPatch.get(patch.patch_id)
    if (classification) {
      detections[patch.patch_id] = {
        ...detectionFromClassification({
          row: classification,
          leafGroupId,
          photoId,
        }),
        ...patchDetectionMetadata,
        ...(patch.detector_id ? { detectorId: patch.detector_id } : {}),
        ...(patch.clustered_at ? { clusteredAt: patch.clustered_at } : {}),
      }
    } else {
      detections[patch.patch_id] = {
        id: patch.patch_id,
        patchId: patch.patch_id,
        photoId,
        leafGroupId,
        detectedBy: 'auto',
        ...patchDetectionMetadata,
        ...(patch.detector_id ? { detectorId: patch.detector_id } : {}),
        ...(patch.clustered_at ? { clusteredAt: patch.clustered_at } : {}),
      }
    }
  }

  return {
    projects: hierarchy.projects,
    sites: hierarchy.sites,
    deployments: hierarchy.deployments,
    nights: hierarchy.nights,
    photos,
    patches: patchesOut,
    detections,
    ...(completed?.uncoveredPatches
      ? {
          completedHierarchyRecords: {
            deployments: completed.deployments,
            cameraDays: completed.cameraDays,
            patches: patches.map(({ patch_id, deployment_id, camera_day_id }) => ({ patch_id, deployment_id, camera_day_id })),
          },
        }
      : {}),
  }
}

function clusterIdFromPatchRecord(patch: PatchRecord) {
  const value = patch.cluster_id
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function detectionMetadataFromPatch(params: {
  patch: PatchRecord
  patchSource?: PatchSourceRecord
  botMetadata?: BotClassificationMetadata
  measurement?: PatchMeasurementRecord
}): Partial<DetectionEntity> {
  const clusterId = clusterIdFromPatchRecord(params.patch)
  const points = cropPointsFromPatchSource(params.patchSource)
  const direction = cropDirectionFromPatchSource(params.patchSource)
  const shapeType = cropShapeTypeFromPatchSource(params.patchSource)
  const box = parseLabelledBox(params.patchSource?.crop_box)
  const botClassifierId = params.botMetadata?.classifierId
  const botScore = params.botMetadata?.confidence
  const bot = params.botMetadata

  return {
    // One occurrence per detection unless the record says otherwise (ontology: Occurrence).
    occurrenceId: occurrenceIdOfPatch(params.patch),
    ...(params.patch.session_id ? { sessionId: params.patch.session_id } : {}),
    ...(params.patch.capture_window_id ? { captureWindowId: params.patch.capture_window_id } : {}),
    ...(clusterId !== undefined ? { clusterId } : {}),
    ...(points ? { points } : {}),
    ...(direction !== undefined ? { direction } : {}),
    ...(shapeType ? { shapeType } : {}),
    ...(box ? { box } : {}),
    ...(botClassifierId ? { botClassifierId } : {}),
    ...(botScore !== undefined ? { score: botScore } : {}),
    ...(bot?.label ? { originalMothboxLabel: bot.label } : {}),
    ...(bot?.speciesList ? { originalMothboxSpeciesList: bot.speciesList } : {}),
    ...(bot?.speciesListExclusions ? { originalMothboxSpeciesListExclusions: bot.speciesListExclusions } : {}),
    ...pixelMassForPatch(params.measurement, params.botMetadata),
    // Like pixel mass, a property of the patch: kept when a person identifies it later.
    ...(bot?.machineIdentifiedAt ? { machineIdentifiedAt: bot.machineIdentifiedAt } : {}),
  }
}

/**
 * Pixel mass is a property of the patch, not of whoever identified it: take it from
 * the measurements file (refreshed when Process re-measures), else from the bot's
 * row. A human identification row carries none, so without this a reviewed patch
 * lost its pixel mass when the dataset was reopened.
 */
function pixelMassForPatch(measurement?: PatchMeasurementRecord, bot?: BotClassificationMetadata): Partial<DetectionEntity> {
  if (typeof measurement?.pixel_mass_pixels === 'number') {
    return {
      pixelMassPixels: measurement.pixel_mass_pixels,
      pixelMassMm2: measurement.pixel_mass_mm2 ?? null,
      ...(measurement.pixel_mass_method ? { pixelMassMethod: measurement.pixel_mass_method } : {}),
    }
  }
  return bot?.pixelMass ?? {}
}

type BotClassificationMetadata = {
  classifierId?: string
  confidence?: number
  /** The bot's own ID — kept on the detection after a human re-identifies it. */
  label?: string
  speciesList?: string
  speciesListExclusions?: string
  pixelMass?: Pick<DetectionEntity, 'pixelMassPixels' | 'pixelMassMm2' | 'pixelMassMethod' | 'pixelMassTimestamp'>
  /** When Mothbot Process machine-identified it (raw `timestamp_ID_bot`). */
  machineIdentifiedAt?: string
}

function buildBotMetadataByPatch(params: {
  classificationFiles: Array<{ path: string; rows: ClassificationRecord[] }>
}) {
  const botRowByPatch = new Map<string, ClassificationRecord>()
  for (const file of params.classificationFiles) {
    for (const row of file.rows ?? []) {
      if (row?.classifier_type !== 'bot') continue
      if (!row.patch_id) continue

      const current = botRowByPatch.get(row.patch_id)
      if (isNewerBotMetadataRow({ candidate: row, current })) botRowByPatch.set(row.patch_id, row)
    }
  }

  const out = new Map<string, BotClassificationMetadata>()
  for (const [patchId, row] of botRowByPatch.entries()) {
    const classifierId = row.classifier_id?.trim() || undefined
    const confidence = typeof row.confidence === 'number' && Number.isFinite(row.confidence)
      ? row.confidence
      : undefined
    const pixelMass = typeof row.pixel_mass_pixels === 'number'
      ? {
          pixelMassPixels: row.pixel_mass_pixels,
          pixelMassMm2: row.pixel_mass_mm2 ?? null,
          ...(row.pixel_mass_method ? { pixelMassMethod: row.pixel_mass_method } : {}),
          ...(row.pixel_mass_timestamp ? { pixelMassTimestamp: row.pixel_mass_timestamp } : {}),
        }
      : undefined
    const label = row.label?.trim() || undefined
    const speciesList = row.species_list?.trim() || undefined
    const speciesListExclusions = row.species_list_exclusions?.trim() || undefined
    const machineIdentifiedAt = row.machine_identified_at?.trim() || undefined
    if (classifierId || confidence !== undefined || pixelMass || label || speciesList || machineIdentifiedAt) {
      out.set(patchId, { classifierId, confidence, pixelMass, label, speciesList, speciesListExclusions, machineIdentifiedAt })
    }
  }

  return out
}

function isNewerBotMetadataRow(params: {
  candidate: ClassificationRecord
  current?: ClassificationRecord
}) {
  const { candidate, current } = params
  if (!current) return true

  const candidateTs = classificationTimestamp(candidate)
  const currentTs = classificationTimestamp(current)

  if (candidateTs !== null && currentTs === null) return true
  if (candidateTs === null && currentTs !== null) return false
  if (candidateTs !== null && currentTs !== null) return candidateTs > currentTs

  return false
}

function classificationTimestamp(row: ClassificationRecord) {
  return typeof row.classified_at === 'number' && Number.isFinite(row.classified_at) ? row.classified_at : null
}

function cropPointsFromPatchSource(source?: PatchSourceRecord) {
  const points = source?.crop_points
  if (!Array.isArray(points) || points.length < 2) return undefined

  const parsed: number[][] = []
  for (const point of points) {
    if (!Array.isArray(point) || point.length < 2) return undefined
    const x = point[0]
    const y = point[1]
    if (typeof x !== 'number' || !Number.isFinite(x)) return undefined
    if (typeof y !== 'number' || !Number.isFinite(y)) return undefined
    parsed.push([x, y])
  }

  return parsed
}

function cropDirectionFromPatchSource(source?: PatchSourceRecord) {
  const value = source?.crop_direction
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function cropShapeTypeFromPatchSource(source?: PatchSourceRecord) {
  const value = source?.crop_shape_type
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}
