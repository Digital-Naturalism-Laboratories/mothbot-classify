import { clearNeedsAttention } from '~/features/tags/tags-store'
import { atom, computed } from 'nanostores'
import { leafGroupSummariesStore } from '~/stores/entities/night-summaries'
import type { TaxonRecord } from '~/models/taxonomy/types'
import { speciesListsStore } from '~/features/data-flow/2.identify/species-list.store'
import { photosStore, type PhotoEntity } from '~/stores/entities/photos'
import { parseBotDetectionJsonSafely, extractPatchFilename } from '~/features/data-flow/1.ingest/ingest-json'
import { projectSpeciesSelectionStore } from '~/stores/species/project-species-list'
import {
  acceptDetection,
  buildDetectionFromBotShape,
  updateDetectionWithTaxon,
  updateDetectionAsMorphospecies,
  updateDetectionAsError,
} from '~/models/detection-shapes'
import { scheduleSaveForLeafGroup } from '~/features/data-flow/3.persist/detection-persistence'
import { triggerClusterOverridesSave } from '~/features/data-flow/3.persist/cluster-overrides'
import { pushClusterUndo } from '~/stores/cluster-undo'
import { ensureDetectionsLoadedForNight } from '~/features/data-flow/1.ingest/night-detection-loader'
import { clearMorphoCover } from '~/features/data-flow/3.persist/covers'
import { setMorphoLink } from '~/features/data-flow/3.persist/links'
import { buildLeafGroupSummary } from './night-summaries'
import { hasTaxonFields } from '~/models/taxonomy/validate'
import { resolveDatasetIdForLeafGroup } from '~/features/mothbox-next/dataset-scope'
import { isMothboxNextPackageOpen, mothboxNextPackageStore } from '~/features/mothbox-next/active-package'
import { detectionFromClassification } from '~/features/mothbox-next/classification-to-detection'
import { currentHumanClassifierId } from '~/features/mothbox-next/human-classifier-id'
import { determineFromRows, type ClassificationRowWithSource } from '~/features/mothbox-next/resolve-classifications'
import {
  identificationIdOf,
  occurrenceIdByPatchFromRecords,
  occurrenceKeyOf,
} from '~/features/mothbox-next/identifications'
import type { ClassificationRecord } from '~/features/mothbox-next/records'
import { isNonTargetLabel } from '~/models/non-target'
import { leafGroupsStore } from './leaf-groups'
import { normalizeMorphoKey } from '~/models/taxonomy/morphospecies'
import { computeFinalLabel } from '~/models/taxonomy/label'

// Re-export DetectionEntity from its canonical location
export type { DetectionEntity } from '~/models/detection.types'
import type { DetectionEntity } from '~/models/detection.types'

export const detectionsStore = atom<Record<string, DetectionEntity>>({})

export function detectionStoreById(id: string) {
  return computed(detectionsStore, (all) => all?.[id])
}

/**
 * Selector: Get all detections for a specific leaf group.
 * Filters on demand — avoids maintaining a reactive secondary index over all detections.
 */
export function getDetectionsForLeafGroup(leafGroupId: string): DetectionEntity[] {
  const all = detectionsStore.get() || {}
  const result: DetectionEntity[] = []
  for (const d of Object.values(all)) {
    if (d.leafGroupId === leafGroupId) result.push(d)
  }
  return result
}

/**
 * Selector: Get user-identified detections for a specific leaf group.
 */
export function getIdentifiedDetectionsForLeafGroup(leafGroupId: string): DetectionEntity[] {
  return getDetectionsForLeafGroup(leafGroupId).filter((d) => d.detectedBy === 'user')
}

/**
 * Selector: Get auto-detected (not user-identified) detections for a specific leaf group.
 */
export function getAutoDetectionsForLeafGroup(leafGroupId: string): DetectionEntity[] {
  return getDetectionsForLeafGroup(leafGroupId).filter((d) => d.detectedBy !== 'user')
}

/** @deprecated Use getAutoDetectionsForLeafGroup */
export const getAutoDetectionsForNight = getAutoDetectionsForLeafGroup

/**
 * Checks if a detection was identified by a user.
 * Single source of truth for determining user-identified state.
 */
export function isUserIdentified(detection: DetectionEntity | undefined): boolean {
  return detection?.detectedBy === 'user'
}

/**
 * Labels detections with a taxon or free-text label.
 * Uses centralized detection update functions from detection-shapes.ts.
 */
export function labelDetections(params: { detectionIds: string[]; label?: string; taxon?: TaxonRecord }) {
  const { detectionIds, taxon, label } = params
  const trimmed = (label ?? '').trim()

  if (!Array.isArray(detectionIds) || detectionIds.length === 0) return

  const hasTaxon = hasTaxonFields(taxon)
  // Non-Target: "NON_TARGET", a category like "NON_TARGET/Error/Blur", or a legacy "ERROR_Frass".
  const isError = !hasTaxon && isNonTargetLabel(trimmed)

  if (!hasTaxon && !trimmed && !isError) return

  const current = detectionsStore.get() || {}
  snapshotLabelForUndo(detectionIds, current)
  const updated: Record<string, DetectionEntity> = { ...current }
  const humanClassifierId = currentHumanClassifierId()

  for (const id of detectionIds) {
    const existing = current?.[id]
    if (!existing) continue

    const context = getSpeciesListContextForDetection({ detection: existing })

    if (isError) {
      updated[id] = withHumanClassifier({
        detection: updateDetectionAsError({ existing, label: trimmed, ...context }),
        humanClassifierId,
      })
      continue
    }

    if (hasTaxon && taxon && isMorphospeciesLabelWithTaxon({ label: trimmed, taxon })) {
      const morphoResult = updateDetectionAsMorphospecies({ existing, morphospecies: trimmed, taxon, ...context })
      if (morphoResult) {
        updated[id] = withHumanClassifier({ detection: morphoResult, humanClassifierId })
      }
      continue
    }

    if (hasTaxon && taxon) {
      updated[id] = withHumanClassifier({
        detection: updateDetectionWithTaxon({ existing, taxon, label: trimmed, ...context }),
        humanClassifierId,
      })
      continue
    }

    // Morphospecies case - free text without taxon
    const morphoResult = updateDetectionAsMorphospecies({ existing, morphospecies: trimmed, ...context })
    if (morphoResult) {
      updated[id] = withHumanClassifier({ detection: morphoResult, humanClassifierId })
    }
    // If morphoResult is null, the detection lacks required context - skip it
  }

  detectionsStore.set(updated)
  updateLeafGroupSummariesAndScheduleSave({ detectionIds, detections: updated })
  identifiedByAPerson(detectionIds.filter((id) => updated[id] !== current[id]))
}

/**
 * Agree (A) with what the selected detections show, without changing taxonomy: a machine
 * identification is accepted; another person's is agreed with (the same claim, recording
 * `agreedWith`); one that is already yours is left as it is.
 */
export function acceptDetections(params: { detectionIds: string[] }) {
  const { detectionIds } = params
  if (!Array.isArray(detectionIds) || detectionIds.length === 0) return

  const current = detectionsStore.get() || {}
  snapshotLabelForUndo(detectionIds, current)
  const updated: Record<string, DetectionEntity> = { ...current }
  const humanClassifierId = currentHumanClassifierId()

  const changed: string[] = []
  for (const id of detectionIds) {
    const existing = current?.[id]
    if (!existing) continue

    if (existing.detectedBy === 'user') {
      // Already yours (or from before ids were kept): nothing new to agree with.
      if (!existing.humanClassifierId || existing.humanClassifierId === humanClassifierId) continue
      // Another person's identification: agree with it, the same claim, as choosing it
      // from the detection's history does.
      updated[id] = {
        ...existing,
        agreedWith: existing.identificationId ?? existing.agreedWith,
        identificationId: undefined,
        identifiedAt: Date.now(),
        humanClassifierId,
      }
      changed.push(id)
      continue
    }

    const context = getSpeciesListContextForDetection({ detection: existing })
    updated[id] = withHumanClassifier({
      detection: acceptDetection({ existing, ...context }),
      humanClassifierId,
    })
    changed.push(id)
  }

  // Agreeing means they were checked, even where nothing new is recorded (your own ID).
  identifiedByAPerson(detectionIds.filter((id) => !!current[id]))
  if (!changed.length) return
  detectionsStore.set(updated)
  updateLeafGroupSummariesAndScheduleSave({ detectionIds: changed, detections: updated })
}

/**
 * Resets detections to their original bot-detected state.
 */
export async function resetDetections(params: { detectionIds: string[] }) {
  const { detectionIds } = params
  if (!Array.isArray(detectionIds) || detectionIds.length === 0) return

  const current = detectionsStore.get() || {}
  const photos = photosStore.get() || {}

  // Group by photo to avoid redundant JSON parsing
  const idsByPhoto: Record<string, string[]> = {}
  for (const id of detectionIds) {
    const existing = current?.[id]
    const photoId = (existing as any)?.photoId as string | undefined
    if (!existing || !photoId) continue
    if (!idsByPhoto[photoId]) idsByPhoto[photoId] = []
    idsByPhoto[photoId].push(id)
  }

  const updated: Record<string, DetectionEntity> = { ...current }
  const packageFallbacks = resolvePackageDeterminationsWithoutCurrentPerson({ detectionIds, current })

  for (const [photoId, ids] of Object.entries(idsByPhoto)) {
    const photo = photos?.[photoId] as PhotoEntity | undefined
    const jsonFile = (photo as any)?.botDetectionFile
    let shapes: Array<any> = []
    if (jsonFile && ids.some((id) => !packageFallbacks[id])) {
      try {
        const parsed = await parseBotDetectionJsonSafely({ file: jsonFile as any })
        shapes = Array.isArray(parsed?.shapes) ? parsed!.shapes : []
      } catch {
        shapes = []
      }
    }

    for (const id of ids) {
      const existing = current?.[id]
      if (!existing) continue

      const packageFallback = packageFallbacks[id]
      if (packageFallback) {
        updated[id] = packageFallback
        continue
      }

      const match = shapes.find((s: any) => extractPatchFilename({ patchPath: (s as any)?.patch_path ?? '' }) === id)

      if (match) {
        updated[id] = buildDetectionFromBotShape({ shape: match, existingDetection: existing })
      } else {
        updated[id] = clearHumanIdentificationFlags({ existing })
      }
    }
  }

  detectionsStore.set(updated)
  updateLeafGroupSummariesAndScheduleSave({ detectionIds, detections: updated })
}

// ============================================================================
// HELPER FUNCTIONS
// ============================================================================

/**
 * What each detection shows once the current person's identifications are taken back:
 * the package's determination without their rows — another person's identification, or
 * the machine's. Saving then records a withdrawal (see persist-human-classifications).
 * Detections with nothing left to show are left out.
 */
function resolvePackageDeterminationsWithoutCurrentPerson(params: {
  detectionIds: string[]
  current: Record<string, DetectionEntity>
}): Record<string, DetectionEntity> {
  const { detectionIds, current } = params
  if (!isMothboxNextPackageOpen()) return {}

  const loaded = mothboxNextPackageStore.get()?.loaded
  const occurrenceIdByPatch = occurrenceIdByPatchFromRecords(loaded?.patches)
  const occurrenceKeyByDetection = new Map<string, string>()
  for (const id of detectionIds) {
    const existing = current[id]
    if (existing) occurrenceKeyByDetection.set(id, existing.occurrenceId || occurrenceIdByPatch.get(id) || id)
  }

  // One pass over every identification, keeping only the occurrences being reset.
  const wanted = new Set(occurrenceKeyByDetection.values())
  const me = currentHumanClassifierId()
  const rowsByOccurrence = new Map<string, ClassificationRowWithSource[]>()
  for (const file of loaded?.classificationFiles ?? []) {
    for (const row of file.rows) {
      if (row.classifier_type !== 'bot' && row.classifier_id === me) continue
      const key = occurrenceKeyOf(row, occurrenceIdByPatch)
      if (!wanted.has(key)) continue
      const bucket = rowsByOccurrence.get(key)
      const withSource = { ...row, sourceFile: file.path }
      if (bucket) bucket.push(withSource)
      else rowsByOccurrence.set(key, [withSource])
    }
  }

  const out: Record<string, DetectionEntity> = {}
  for (const [id, key] of occurrenceKeyByDetection) {
    const existing = current[id]
    const winner = determineFromRows(rowsByOccurrence.get(key) ?? [])
    if (!existing || !winner || !existing.photoId || !existing.leafGroupId) continue
    out[id] = detectionShowingIdentification({ existing, row: winner })
  }
  return out
}

/** `existing` with its identification replaced by `row`'s; geometry and patch metadata are kept. */
function detectionShowingIdentification(params: { existing: DetectionEntity; row: ClassificationRecord }): DetectionEntity {
  const { existing, row } = params
  const fromRow = detectionFromClassification({
    // Keep the row's own id even when it was made from another detection of the occurrence.
    row: { ...row, patch_id: existing.patchId, determined_from: identificationIdOf(row) },
    leafGroupId: existing.leafGroupId,
    photoId: existing.photoId,
  })
  const isMachine = row.classifier_type === 'bot'

  return {
    ...existing,
    label: undefined,
    taxon: undefined,
    morphospecies: undefined,
    isError: undefined,
    classificationType: undefined,
    humanClassifierId: undefined,
    agreedWith: undefined,
    speciesListId: undefined,
    speciesListDOI: undefined,
    speciesListExclusions: undefined,
    identifiedAt: undefined,
    ...fromRow,
    // A person's row carries no machine details; keep the patch's own.
    ...(isMachine ? {} : { botClassifierId: existing.botClassifierId, score: existing.score }),
    ...(existing.occurrenceId ? { occurrenceId: existing.occurrenceId } : {}),
  }
}

/**
 * Makes an identification from a detection's history its current answer: the current
 * person records their own identification agreeing with it (ontology: Agree), so the
 * history shows who chose it.
 */
export function agreeWithIdentification(params: { detectionId: string; identification: ClassificationRecord }) {
  const { detectionId, identification } = params
  if (identification.classification_type === 'withdrawn') return

  const current = detectionsStore.get() || {}
  const existing = current[detectionId]
  if (!existing) return
  snapshotLabelForUndo([detectionId], current)

  const shown = detectionShowingIdentification({ existing, row: identification })
  const isMachine = identification.classifier_type === 'bot'
  const next: DetectionEntity = {
    ...shown,
    // Agreeing with a machine identification is the Agree action; otherwise the
    // person's identification makes the same kind of claim as the one chosen.
    classificationType: isMachine ? 'accept' : shown.classificationType,
    speciesListExclusions: isMachine ? shown.speciesListExclusions : undefined,
    botClassifierId: existing.botClassifierId,
    score: existing.score,
    detectedBy: 'user',
    identifiedAt: Date.now(),
    humanClassifierId: currentHumanClassifierId(),
    agreedWith: identificationIdOf(identification),
    identificationId: undefined,
  }

  const updated = { ...current, [detectionId]: next }
  detectionsStore.set(updated)
  updateLeafGroupSummariesAndScheduleSave({ detectionIds: [detectionId], detections: updated })
  identifiedByAPerson([detectionId])
}

function clearHumanIdentificationFlags(params: { existing: DetectionEntity }): DetectionEntity {
  const { existing } = params

  return {
    ...existing,
    label: undefined,
    taxon: undefined,
    score: undefined,
    detectedBy: 'auto',
    identifiedAt: undefined,
    isError: undefined,
    morphospecies: undefined,
    speciesListId: undefined,
    speciesListDOI: undefined,
    speciesListExclusions: undefined,
    originalMothboxLabel: undefined,
    originalMothboxSpeciesList: undefined,
    originalMothboxSpeciesListExclusions: undefined,
    classificationType: undefined,
    botClassifierId: undefined,
    humanClassifierId: undefined,
  }
}

function withHumanClassifier(params: { detection: DetectionEntity; humanClassifierId: string }): DetectionEntity {
  const { detection, humanClassifierId } = params

  return {
    ...detection,
    humanClassifierId,
  }
}

function collectTouchedLeafGroupIds(params: { detectionIds: string[]; detections: Record<string, DetectionEntity> }): Set<string> {
  const { detectionIds, detections } = params
  const touchedLeafGroupIds = new Set<string>()
  for (const id of detectionIds) {
    const detection = detections?.[id]
    if (detection?.leafGroupId) touchedLeafGroupIds.add(detection.leafGroupId)
  }
  return touchedLeafGroupIds
}

/**
 * A person identified these detections (a new ID, Non-Target, an Agree, a choice from the
 * history): they've been checked, so "Needs attention" comes off (decided 2026-12-18). Reset
 * isn't identifying, so it leaves the tag.
 */
function identifiedByAPerson(detectionIds: string[]) {
  if (detectionIds.length) void clearNeedsAttention(detectionIds)
}

function updateLeafGroupSummariesAndScheduleSave(params: { detectionIds: string[]; detections: Record<string, DetectionEntity> }) {
  const { detectionIds, detections } = params
  const touchedLeafGroupIds = collectTouchedLeafGroupIds({ detectionIds, detections })
  updateLeafGroupSummariesInMemory({ leafGroupIds: touchedLeafGroupIds, detections })

  for (const leafGroupId of touchedLeafGroupIds) {
    scheduleSaveForLeafGroup(leafGroupId)
  }
}

function updateLeafGroupSummariesInMemory(params: { leafGroupIds: Set<string>; detections: Record<string, DetectionEntity> }) {
  const { leafGroupIds, detections } = params

  if (!leafGroupIds || leafGroupIds.size === 0) return
  const detectionsByLeafGroup = groupDetectionsByLeafGroup({ detections })

  for (const leafGroupId of leafGroupIds) {
    if (!leafGroupId) continue
    const summary = buildLeafGroupSummary({ leafGroupId, detections: detectionsByLeafGroup[leafGroupId] || [] })

    const currentSummaries = leafGroupSummariesStore.get() || {}
    leafGroupSummariesStore.set({ ...currentSummaries, [leafGroupId]: summary })
  }
}

export function findDetectionsByMorphoKey(params: { morphoKey: string }) {
  const { morphoKey } = params
  const allDetections = detectionsStore.get() || {}
  const detectionIds: string[] = []
  const leafGroupIds = new Set<string>()

  const normalizedKey = normalizeMorphoKey(morphoKey)

  for (const [id, detection] of Object.entries(allDetections)) {
    const morpho = typeof detection?.morphospecies === 'string' ? detection.morphospecies : ''
    const normalizedMorpho = normalizeMorphoKey(morpho)
    if (normalizedMorpho === normalizedKey && detection?.detectedBy === 'user') {
      detectionIds.push(id)
      if (detection?.leafGroupId) leafGroupIds.add(detection.leafGroupId)
    }
  }

  return { detectionIds, leafGroupIds }
}

export function findMorphoUsageByKey(params: { morphoKey: string }) {
  const { morphoKey } = params
  const normalizedKey = normalizeMorphoKey(morphoKey)
  const summaries = leafGroupSummariesStore.get() || {}
  const detections = detectionsStore.get() || {}
  const leafGroupIds = new Set<string>()
  const projectIds = new Set<string>()
  const countedLeafGroupIds = new Set<string>()
  const leafGroups = leafGroupsStore.get() || {}
  let instanceCount = 0

  for (const [leafGroupId, summary] of Object.entries(summaries)) {
    const count = summary?.morphoCounts?.[normalizedKey]
    if (!count) continue
    leafGroupIds.add(leafGroupId)
    countedLeafGroupIds.add(leafGroupId)
    instanceCount += count

    const datasetId = resolveDatasetIdForLeafGroup({ leafGroupId, leafGroups })
    if (datasetId) projectIds.add(datasetId)
  }

  for (const detection of Object.values(detections)) {
    if (detection?.detectedBy !== 'user') continue
    if (normalizeMorphoKey(detection?.morphospecies ?? '') !== normalizedKey) continue

    const leafGroupId = detection?.leafGroupId
    if (!leafGroupId) continue

    leafGroupIds.add(leafGroupId)

    const datasetId = resolveDatasetIdForLeafGroup({ leafGroupId, leafGroups })
    if (datasetId) projectIds.add(datasetId)

    if (countedLeafGroupIds.has(leafGroupId)) continue
    instanceCount += 1
  }

  return {
    morphoKey: normalizedKey,
    instanceCount,
    leafGroupIds,
    projectIds,
  }
}

export async function bulkIdentifyMorphospecies(params: { morphoKey: string; taxon: TaxonRecord }) {
  const { morphoKey, taxon } = params
  const usage = findMorphoUsageByKey({ morphoKey })
  const leafGroupIds = Array.from(usage.leafGroupIds)

  if (leafGroupIds.length === 0) {
    return { updatedCount: 0, leafGroupCount: 0, projectCount: 0 }
  }

  let updatedCount = 0

  for (const leafGroupId of leafGroupIds) {
    await ensureDetectionsLoadedForNight({ leafGroupId })

    const detectionIds = findDetectionIdsByMorphoKeyInLeafGroup({ morphoKey, leafGroupId })
    if (!detectionIds.length) continue

    const result = applyTaxonToDetectionIds({ detectionIds, taxon })
    updatedCount += result.updatedCount
  }

  const remainingUsage = findMorphoUsageByKey({ morphoKey })
  if (remainingUsage.instanceCount === 0) {
    await setMorphoLink({ morphoKey, url: '' })
    await clearMorphoCover({ morphoKey })
  }

  return {
    updatedCount,
    leafGroupCount: usage.leafGroupIds.size,
    projectCount: usage.projectIds.size,
  }
}

function isMorphospeciesLabelWithTaxon(params: { label: string; taxon: TaxonRecord }) {
  const { label, taxon } = params

  if (!label) return false

  const normalizedLabel = label.trim().toLowerCase()
  const normalizedTaxonLabel = computeFinalLabel({ taxon }).trim().toLowerCase()

  if (!normalizedTaxonLabel) return false

  return normalizedLabel !== normalizedTaxonLabel
}

function findDetectionIdsByMorphoKeyInLeafGroup(params: { morphoKey: string; leafGroupId: string }) {
  const { morphoKey, leafGroupId } = params
  const normalizedKey = normalizeMorphoKey(morphoKey)
  const detections = detectionsStore.get() || {}
  const detectionIds: string[] = []

  for (const [id, detection] of Object.entries(detections)) {
    if (detection?.leafGroupId !== leafGroupId) continue
    if (detection?.detectedBy !== 'user') continue
    if (normalizeMorphoKey(detection?.morphospecies ?? '') !== normalizedKey) continue
    detectionIds.push(id)
  }

  return detectionIds
}

function applyTaxonToDetectionIds(params: { detectionIds: string[]; taxon: TaxonRecord }) {
  const { detectionIds, taxon } = params
  const current = detectionsStore.get() || {}
  const updated: Record<string, DetectionEntity> = { ...current }
  let updatedCount = 0

  for (const id of detectionIds) {
    const existing = current?.[id]
    if (!existing) continue
    const context = getSpeciesListContextForDetection({ detection: existing })
    updated[id] = updateDetectionWithTaxon({ existing, taxon, ...context })
    updatedCount += 1
  }

  detectionsStore.set(updated)
  updateLeafGroupSummariesAndScheduleSave({ detectionIds, detections: updated })
  identifiedByAPerson(detectionIds.filter((id) => !!current[id]))

  return { updatedCount }
}

function groupDetectionsByLeafGroup(params: { detections: Record<string, DetectionEntity> }) {
  const { detections } = params
  const grouped: Record<string, DetectionEntity[]> = {}

  for (const detection of Object.values(detections || {})) {
    const leafGroupId = detection?.leafGroupId
    if (!leafGroupId) continue
    if (!grouped[leafGroupId]) grouped[leafGroupId] = []
    grouped[leafGroupId].push(detection)
  }

  return grouped
}

function getSpeciesListContextForDetection(params: { detection: DetectionEntity }) {
  const { detection } = params
  const selectionByProject = projectSpeciesSelectionStore.get() || {}
  const speciesLists = speciesListsStore.get() || {}
  const leafGroups = leafGroupsStore.get() || {}
  const datasetId = detection?.leafGroupId
    ? resolveDatasetIdForLeafGroup({ leafGroupId: detection.leafGroupId, leafGroups })
    : undefined
  const speciesListId = datasetId ? selectionByProject?.[datasetId] : undefined
  const speciesListDOI = speciesListId ? (speciesLists?.[speciesListId]?.doi as string | undefined) : undefined

  return { speciesListId, speciesListDOI }
}

/**
 * Assigns detections to a cluster by top-level cluster ID.
 */
export function assignDetectionsToCluster(params: { detectionIds: string[]; clusterId: number }) {
  const { detectionIds, clusterId } = params
  if (!detectionIds.length) return
  const current = detectionsStore.get() || {}
  snapshotForUndo(detectionIds, current)
  const updated: Record<string, DetectionEntity> = { ...current }
  for (const id of detectionIds) {
    if (updated[id]) updated[id] = { ...updated[id], clusterId }
  }
  detectionsStore.set(updated)
  triggerClusterOverridesSaveForTouched(detectionIds, updated)
}

/**
 * Removes detections from their cluster by setting clusterId to -1 (unclustered/noise).
 */
export function removeDetectionsFromCluster(params: { detectionIds: string[] }) {
  const { detectionIds } = params
  if (!detectionIds.length) return
  const current = detectionsStore.get() || {}
  snapshotForUndo(detectionIds, current)
  const updated: Record<string, DetectionEntity> = { ...current }
  for (const id of detectionIds) {
    if (updated[id]) updated[id] = { ...updated[id], clusterId: -1 }
  }
  detectionsStore.set(updated)
  triggerClusterOverridesSaveForTouched(detectionIds, updated)
}

/**
 * Moves detections into a brand-new cluster (max existing top-level ID + 1 within their night,
 * which can be another one than the night in the address when several are shown).
 */
export function splitDetectionsToNewCluster(params: { detectionIds: string[] }) {
  const { detectionIds } = params
  if (!detectionIds.length) return
  const current = detectionsStore.get() || {}
  snapshotForUndo(detectionIds, current)
  const leafGroupIds = new Set(detectionIds.map((id) => current[id]?.leafGroupId))
  let maxTopId = -1
  for (const det of Object.values(current)) {
    if (leafGroupIds.has(det?.leafGroupId) && typeof det?.clusterId === 'number' && det.clusterId >= 0) {
      const topId = Math.trunc(det.clusterId)
      if (topId > maxTopId) maxTopId = topId
    }
  }
  const newClusterId = maxTopId + 1
  const updated: Record<string, DetectionEntity> = { ...current }
  for (const id of detectionIds) {
    if (updated[id]) updated[id] = { ...updated[id], clusterId: newClusterId }
  }
  detectionsStore.set(updated)
  triggerClusterOverridesSaveForTouched(detectionIds, updated)
}

function snapshotForUndo(detectionIds: string[], current: Record<string, DetectionEntity>) {
  const prev: Record<string, number | undefined> = {}
  const leafGroupIds = new Set<string>()
  for (const id of detectionIds) {
    if (current[id]) {
      prev[id] = current[id].clusterId
      if (current[id].leafGroupId) leafGroupIds.add(current[id].leafGroupId)
    }
  }
  pushClusterUndo({ kind: 'cluster-move', leafGroupIds: Array.from(leafGroupIds), prevClusterIds: prev })
}

function snapshotLabelForUndo(detectionIds: string[], current: Record<string, DetectionEntity>) {
  const prevDetections: Record<string, DetectionEntity> = {}
  const leafGroupIds = new Set<string>()
  for (const id of detectionIds) {
    if (current[id]) {
      prevDetections[id] = current[id]
      if (current[id].leafGroupId) leafGroupIds.add(current[id].leafGroupId)
    }
  }
  pushClusterUndo({ kind: 'identification', leafGroupIds: Array.from(leafGroupIds), prevDetections })
}

function triggerClusterOverridesSaveForTouched(detectionIds: string[], detections: Record<string, DetectionEntity>) {
  const leafGroupIds = new Set<string>()
  for (const id of detectionIds) {
    const lgId = detections[id]?.leafGroupId
    if (lgId) leafGroupIds.add(lgId)
  }
  for (const lgId of leafGroupIds) triggerClusterOverridesSave(lgId)
}
