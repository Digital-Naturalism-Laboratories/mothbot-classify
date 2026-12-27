/**
 * Merging a collaborator's copy of a project back into the project (plan-import-merge.md).
 * Pure: given both sides' record files as text, it returns the files to write and a
 * report of what would change. The import dialog shows the report, then writes.
 *
 * How each kind of edit merges:
 * - Identifications (`03_classifications/<person>.ndjson`, append-only): each incoming
 *   person row not already in the project (by `identification_id`, or by content for
 *   older rows) is appended to the same person's file. Machine rows are Process's and
 *   never taken. `current-classifications.ndjson` is rebuilt.
 * - Tags (`patch-tags.ndjson`), cluster changes (`cluster-changes.ndjson`): lines not
 *   already there are appended; the latest change (by time) wins. A cluster the
 *   collaborator made by splitting gets a new number if one of yours already has it.
 * - Project tags, Non-Target categories: joined by name.
 * - iNaturalist links, morphospecies covers, deployment details, device types, power
 *   setups (whole files, no times): what you don't have is added; where both differ,
 *   yours is kept unless that conflict is in `useTheirs`.
 * Records written by setup and Process (patches, sources, sessions, …) are never taken.
 * Rows about detections this project doesn't have are skipped and counted.
 */
import { normalizeMorphoKey } from '~/models/taxonomy/morphospecies'
import { normalizeNonTargetLabel } from '~/models/non-target'
import type { MothboxNextDatasetManifest } from './dataset-manifest'
import { fileKeyStyleForVersion, serializePackageRows, type FileKeyStyle } from './file-keys'
import { parseClassificationRecords, parseDeploymentRecords, parseMorphoCoverRecords } from './parse-package-records'
import type { ClassificationRecord, DeploymentRecord, PatchRecord } from './records'
import { buildCurrentClassificationsNdjson } from './persist/rebuild-current-classifications'
import { determineFromRows } from './resolve-classifications'
import { identificationIdOf, isWithdrawal, newIdentificationId, occurrenceIdByPatchFromRecords, occurrenceKeyOf } from './identifications'
import { classifierFileName } from './package-paths'
import {
  PACKAGE_PATCH_TAGS_RECORD,
  PACKAGE_TAGS_RECORD,
  currentPatchTags,
  parsePatchTagChanges,
  serializeNdjsonLines,
  tagKey,
  type PatchTagChange,
} from './tags-package'
import { PACKAGE_NON_TARGET_CATEGORIES_RECORD, parseNonTargetCategories } from './non-target-categories-package'
import {
  NO_CLUSTER,
  PACKAGE_CLUSTER_CHANGES_RECORD,
  clusterChangeKey,
  currentClusters,
  parseClusterChanges,
  serializeClusterChanges,
  type ClusterChange,
} from './cluster-changes-package'
import { PACKAGE_MORPHO_LINKS_RECORD, morphoLinksMapToRecords, parseMorphoLinksNdjson } from './morpho-links-package'
import { PACKAGE_MORPHO_COVERS_RECORD, morphoCoverRecordsToMap, morphoCoversToRecords } from './morpho-covers-package'
import { PACKAGE_DEVICE_TYPES_RECORD, parseDeviceTypes, serializeDeviceTypes } from './device-types-records'
import { PACKAGE_POWER_SOURCES_RECORD, parsePowerSources, serializePowerSources } from './power-sources-records'

/** Each project's import, one line per import (who, when, from what, how much). */
export const PACKAGE_IMPORTS_RECORD = '02_records/imports.ndjson'

/** The built-in tag put on detections where the collaborator's identification differs from yours. */
export const DISAGREEMENT_TAG = 'Needs attention'

/**
 * What to do where a collaborator's identification differs from the one already here. Every
 * incoming identification goes into the history either way; this decides which one shows:
 * - `tag`: the newer one (the usual rule), and the detection is tagged "Needs attention";
 * - `keep-mine`: the one already here (an Agree with it, by whoever imports, if theirs is newer);
 * - `take-theirs`: theirs (an Agree with it, by whoever imports, if the one here is newer).
 */
export type DisagreementChoice = 'tag' | 'keep-mine' | 'take-theirs'

/** Package-relative path → file text. A file that doesn't exist is absent. */
export type RecordTexts = Record<string, string>

/**
 * The `02_records/` files the merge reads, besides every identification file. The big
 * ones (patches, patch sources, measurements) aren't read: patches come from the loaded project.
 */
export function recordFilesTheMergeReads(manifest: Pick<MothboxNextDatasetManifest, 'records'>): string[] {
  return [
    PACKAGE_PATCH_TAGS_RECORD,
    PACKAGE_TAGS_RECORD,
    PACKAGE_NON_TARGET_CATEGORIES_RECORD,
    PACKAGE_CLUSTER_CHANGES_RECORD,
    PACKAGE_MORPHO_LINKS_RECORD,
    PACKAGE_MORPHO_COVERS_RECORD,
    PACKAGE_DEVICE_TYPES_RECORD,
    PACKAGE_POWER_SOURCES_RECORD,
    PACKAGE_IMPORTS_RECORD,
    manifest.records.deployments ?? '02_records/deployments.ndjson',
  ]
}

export type MergeConflict = {
  /** Stable id, e.g. `morpho-link:geometridae sp. a`; pass it in `useTheirs` to take theirs. */
  id: string
  kind: 'morpho-link' | 'morpho-cover' | 'deployment' | 'device-type' | 'power-source'
  label: string
  mine: string
  theirs: string
}

export type MergeReport = {
  datasetIdMatches: boolean
  theirDatasetId: string
  people: Array<{ classifierId: string; name?: string; identifications: number; detections: number; sessions: number }>
  newIdentifications: number
  /** Detections where a person's new identification differs from someone else's latest one here. */
  disagreements: Array<{ patchIds: string[]; sessionId?: string; mine: string; mineBy?: string; theirs: string; theirsBy?: string }>
  /** Incoming rows and lines about detections this project doesn't have (skipped). */
  unknownDetections: number
  /** Incoming person rows dated more than a day after now (a wrong clock makes them "latest"). */
  futureDated: number
  /** Incoming rows filed under `user` with no name (whoever made them never typed one). */
  unnamed: number
  tagChanges: number
  newTags: string[]
  disagreementTagsAdded: number
  /** How the disagreements were settled, and how many needed an Agree to show the chosen one. */
  disagreementChoice: DisagreementChoice
  disagreementsSettledByAgree: number
  newNonTargetCategories: string[]
  clusterChanges: number
  renumberedClusters: Array<{ sessionId: string; from: number; to: number; by?: string }>
  /** `deploymentDetails`: deployments that got details from theirs (a device name, a field you hadn't set). */
  added: { morphoLinks: number; morphoCovers: number; deviceTypes: number; powerSources: number; deploymentDetails: number }
  conflicts: MergeConflict[]
  morphospecies: { new: string[]; clashes: Array<{ name: string; mine: string; theirs: string }> }
}

/**
 * One file to write, whole. `append`: the old text (`text.slice(0, keptLength)`) plus new
 * lines; `replace`: a whole-file record rewritten; `derived`: rebuilt from other files
 * (`current-classifications.ndjson`). Undo uses the kind to take the import back out.
 */
export type MergeWrite = {
  path: string
  text: string
  kind: 'append' | 'replace' | 'derived'
  keptLength?: number
}

export type MergePlan = {
  writes: MergeWrite[]
  report: MergeReport
}

export type MergeSide = {
  manifest: Pick<MothboxNextDatasetManifest, 'dataset_id' | 'version' | 'folders' | 'records'>
  texts: RecordTexts
}

export function mergeCollaboratorRecords(params: {
  mine: MergeSide & {
    patches: readonly PatchRecord[]
    /**
     * The project's identification files already parsed (the open project's), by
     * package-relative path. A file also given in `texts` is read from its text instead
     * (fresh from disk: the import appends to it). Saves parsing big files twice.
     */
    classificationFiles?: ReadonlyArray<{ path: string; rows: ClassificationRecord[] }>
  }
  theirs: MergeSide
  /** Whoever is importing (tags and Agrees added for disagreements carry their name). */
  importerName?: string
  /** Their classifier id (names their identification file); `user` when they have no name. */
  importerClassifierId?: string
  /** What was picked, for the import log. */
  sourceLabel?: string
  /** `exportedAt` from the copy's export-report.json, for the import log. */
  theirExportedAt?: string
  now?: Date
  useTheirs?: ReadonlySet<string>
  /** Where identifications disagree: tag them (default), keep the one here, or take theirs. */
  disagreements?: DisagreementChoice
}): MergePlan {
  const { mine, theirs } = params
  const now = params.now ?? new Date()
  const nowIso = now.toISOString()
  const useTheirs = params.useTheirs ?? new Set<string>()
  const style = fileKeyStyleForVersion(mine.manifest.version)
  const writes = new Map<string, MergeWrite>()
  const append = (path: string, lines: string) => {
    if (!lines) return
    const existing = mine.texts[path] ?? ''
    const kept = existing && !existing.endsWith('\n') ? `${existing}\n` : existing
    writes.set(path, { path, text: kept + lines, kind: 'append', keptLength: kept.length })
  }
  const replace = (path: string, text: string) => writes.set(path, { path, text, kind: 'replace' })

  const patchById = new Map(mine.patches.map((patch) => [patch.patch_id, patch]))
  const known = (patchId: string | undefined) => !!patchId && patchById.has(patchId)
  const sessionOf = (patchId: string) => patchById.get(patchId)?.camera_day_id
  const occurrenceIdByPatch = occurrenceIdByPatchFromRecords(mine.patches as PatchRecord[])
  const unknownDetections = new Set<string>()

  const report: MergeReport = {
    datasetIdMatches: mine.manifest.dataset_id === theirs.manifest.dataset_id,
    theirDatasetId: theirs.manifest.dataset_id,
    people: [],
    newIdentifications: 0,
    disagreements: [],
    unknownDetections: 0,
    futureDated: 0,
    unnamed: 0,
    tagChanges: 0,
    newTags: [],
    disagreementTagsAdded: 0,
    disagreementChoice: params.disagreements ?? 'tag',
    disagreementsSettledByAgree: 0,
    newNonTargetCategories: [],
    clusterChanges: 0,
    renumberedClusters: [],
    added: { morphoLinks: 0, morphoCovers: 0, deviceTypes: 0, powerSources: 0, deploymentDetails: 0 },
    conflicts: [],
    morphospecies: { new: [], clashes: [] },
  }

  // ── Identifications ──────────────────────────────────────────────────────
  const myFolder = trimSlashes(mine.manifest.folders.classifications || '03_classifications')
  const theirFolder = trimSlashes(theirs.manifest.folders.classifications || '03_classifications')
  const myFiles = filesIn(mine.texts, myFolder).map((path) => ({ path, rows: parseClassificationRecords(mine.texts[path] ?? '') }))
  for (const file of mine.classificationFiles ?? []) {
    if (!myFiles.some((f) => f.path === file.path)) myFiles.push({ path: file.path, rows: file.rows })
  }
  myFiles.sort((a, b) => a.path.localeCompare(b.path))
  const seenIds = new Set<string>()
  const seenContent = new Set<string>()
  // Machine rows are never taken, so only people's rows need remembering.
  for (const file of myFiles) for (const row of file.rows) if (row.classifier_type !== 'bot') rememberRow(row, seenIds, seenContent)

  const appendedByPath = new Map<string, ClassificationRecord[]>()
  for (const path of filesIn(theirs.texts, theirFolder)) {
    const name = path.slice(theirFolder.length + 1)
    if (name === '_bot.ndjson') continue
    const target = `${myFolder}/${name}`
    for (const row of parseClassificationRecords(theirs.texts[path] ?? '')) {
      if (row.classifier_type === 'bot') continue
      if (!known(row.patch_id)) {
        if (row.patch_id) unknownDetections.add(row.patch_id)
        continue
      }
      if (hasRow(row, seenIds, seenContent)) continue
      rememberRow(row, seenIds, seenContent)
      const list = appendedByPath.get(target) ?? []
      list.push(row)
      appendedByPath.set(target, list)
    }
  }

  const appended = [...appendedByPath.values()].flat()
  report.newIdentifications = appended.length

  // Who, and how much.
  const byPerson = new Map<string, ClassificationRecord[]>()
  for (const row of appended) {
    const list = byPerson.get(row.classifier_id) ?? []
    list.push(row)
    byPerson.set(row.classifier_id, list)
  }
  for (const [classifierId, rows] of byPerson) {
    const name = [...rows].reverse().find((row) => row.identifier_name)?.identifier_name ?? undefined
    report.people.push({
      classifierId,
      ...(name ? { name } : {}),
      identifications: rows.length,
      detections: new Set(rows.map((row) => row.patch_id)).size,
      sessions: new Set(rows.map((row) => sessionOf(row.patch_id)).filter(Boolean)).size,
    })
  }
  report.people.sort((a, b) => b.identifications - a.identifications)
  const dayLater = now.getTime() + 24 * 3600 * 1000
  report.futureDated = appended.filter((row) => typeof row.classified_at === 'number' && row.classified_at > dayLater).length
  report.unnamed = appended.filter((row) => row.classifier_id === 'user' && !row.identifier_name).length

  // Disagreements: per occurrence, a person's latest new identification vs the latest
  // one here by anyone else.
  const myRowsByOccurrence = new Map<string, ClassificationRecord[]>()
  for (const file of myFiles) {
    for (const row of file.rows) {
      if (row.classifier_type === 'bot') continue
      const key = occurrenceKeyOf(row, occurrenceIdByPatch)
      const list = myRowsByOccurrence.get(key) ?? []
      list.push(row)
      myRowsByOccurrence.set(key, list)
    }
  }
  const appendedByOccurrence = new Map<string, ClassificationRecord[]>()
  for (const row of appended) {
    const key = occurrenceKeyOf(row, occurrenceIdByPatch)
    const list = appendedByOccurrence.get(key) ?? []
    list.push(row)
    appendedByOccurrence.set(key, list)
  }
  let patchesByOccurrence: Map<string, string[]> | null = null
  const patchesOfOccurrence = (key: string) => {
    if (!patchesByOccurrence) {
      patchesByOccurrence = new Map()
      for (const patch of mine.patches) {
        const occurrence = occurrenceIdByPatch.get(patch.patch_id) ?? patch.patch_id
        const list = patchesByOccurrence.get(occurrence)
        if (list) list.push(patch.patch_id)
        else patchesByOccurrence.set(occurrence, [patch.patch_id])
      }
    }
    return patchesByOccurrence.get(key) ?? []
  }
  const choice = params.disagreements ?? 'tag'
  const agrees: ClassificationRecord[] = []
  for (const [key, rows] of appendedByOccurrence) {
    const theirLatest = determineFromRows(rows.map((row) => ({ ...row, sourceFile: '' })))
    if (!theirLatest || isWithdrawal(theirLatest)) continue
    const others = (myRowsByOccurrence.get(key) ?? []).filter((row) => row.classifier_id !== theirLatest.classifier_id)
    const myLatest = others.length ? determineFromRows(others.map((row) => ({ ...row, sourceFile: '' }))) : null
    if (!myLatest || myLatest.classifier_type === 'bot') continue
    if (theirLatest.agreed_with && theirLatest.agreed_with === identificationIdOf(myLatest)) continue
    if (sameWhat(theirLatest, myLatest)) continue
    if (choice !== 'tag') {
      // Which would show by the usual rule (the latest person's), with both sides' rows.
      const all = [...(myRowsByOccurrence.get(key) ?? []), ...rows]
      const shown = determineFromRows(all.map((row) => ({ ...row, sourceFile: '' })))
      const wanted = choice === 'keep-mine' ? myLatest : theirLatest
      if (!shown || identificationIdOf(shown) !== identificationIdOf(wanted)) {
        let latest = now.getTime()
        for (const row of all) if (typeof row.classified_at === 'number' && row.classified_at >= latest) latest = row.classified_at + 1
        agrees.push(
          agreeRow({
            with: wanted,
            occurrenceKey: key,
            classifierId: params.importerClassifierId || 'user',
            identifierName: params.importerName,
            at: latest,
          }),
        )
        report.disagreementsSettledByAgree += 1
      }
    }
    const patchIds = patchesOfOccurrence(key)
    report.disagreements.push({
      patchIds: patchIds.length ? patchIds : [theirLatest.patch_id],
      sessionId: sessionOf(theirLatest.patch_id),
      mine: describeIdentification(myLatest),
      ...(myLatest.identifier_name || myLatest.classifier_id ? { mineBy: myLatest.identifier_name || myLatest.classifier_id } : {}),
      theirs: describeIdentification(theirLatest),
      ...(theirLatest.identifier_name || theirLatest.classifier_id
        ? { theirsBy: theirLatest.identifier_name || theirLatest.classifier_id }
        : {}),
    })
  }

  // Write the identification files: their rows, then any Agrees settling disagreements
  // (in the importer's own file), and the determinations rebuilt from all of it.
  if (agrees.length) {
    const path = `${myFolder}/${classifierFileName(params.importerClassifierId || 'user')}`
    const list = appendedByPath.get(path) ?? []
    for (const row of agrees) list.push(row)
    appendedByPath.set(path, list)
  }
  if (appended.length || agrees.length) {
    const mergedFiles = myFiles.map((file) => ({ path: file.path, rows: [...file.rows] }))
    for (const [path, rows] of appendedByPath) {
      append(path, serializePackageRows(rows, style))
      const file = mergedFiles.find((f) => f.path === path)
      if (file) for (const row of rows) file.rows.push(row)
      else mergedFiles.push({ path, rows: [...rows] })
    }
    const currentPath = mine.manifest.records.current_classifications
    if (currentPath) {
      writes.set(currentPath, {
        path: currentPath,
        text: buildCurrentClassificationsNdjson({ classificationFiles: mergedFiles, occurrenceIdByPatch, style }),
        kind: 'derived',
      })
    }
  }

  // Morphospecies names: new ones, and names both use for different higher taxa.
  const myMorpho = latestMorphoRows(myFiles.flatMap((file) => file.rows))
  const theirMorpho = latestMorphoRows(appended)
  for (const [key, row] of theirMorpho) {
    const name = (row.morphospecies ?? '').trim()
    const existing = myMorpho.get(key)
    if (!existing) {
      report.morphospecies.new.push(name)
      continue
    }
    const a = higherTaxa(existing)
    const b = higherTaxa(row)
    if (a && b && a !== b) report.morphospecies.clashes.push({ name, mine: a, theirs: b })
  }
  report.morphospecies.new.sort((a, b) => a.localeCompare(b))

  // ── Tags ──────────────────────────────────────────────────────────────────
  const myTagChanges = parsePatchTagChanges(mine.texts[PACKAGE_PATCH_TAGS_RECORD] ?? '')
  const tagKeys = new Set(myTagChanges.map(tagChangeKey))
  const newTagChanges: PatchTagChange[] = []
  for (const change of parsePatchTagChanges(theirs.texts[PACKAGE_PATCH_TAGS_RECORD] ?? '')) {
    if (!known(change.patchID)) {
      unknownDetections.add(change.patchID)
      continue
    }
    const key = tagChangeKey(change)
    if (tagKeys.has(key)) continue
    tagKeys.add(key)
    newTagChanges.push(change)
  }
  report.tagChanges = newTagChanges.length
  if (choice === 'tag' && report.disagreements.length) {
    const tagsNow = currentPatchTags([...myTagChanges, ...newTagChanges])
    for (const disagreement of report.disagreements) {
      for (const patchID of disagreement.patchIds) {
        if ((tagsNow[patchID] ?? []).some((tag) => tagKey(tag) === tagKey(DISAGREEMENT_TAG))) continue
        newTagChanges.push({
          patchID,
          tag: DISAGREEMENT_TAG,
          action: 'add',
          changedAt: nowIso,
          ...(params.importerName ? { changedBy: params.importerName } : {}),
        })
        report.disagreementTagsAdded += 1
      }
    }
  }
  if (newTagChanges.length) {
    append(PACKAGE_PATCH_TAGS_RECORD, serializeNdjsonLines(newTagChanges))
  }

  const myTagNames = new Set(ndjsonObjects(mine.texts[PACKAGE_TAGS_RECORD] ?? '').map((row) => tagKey(String(row.name ?? ''))))
  const newTagLines: Array<Record<string, unknown>> = []
  for (const row of ndjsonObjects(theirs.texts[PACKAGE_TAGS_RECORD] ?? '')) {
    const key = tagKey(String(row.name ?? ''))
    if (!key || myTagNames.has(key)) continue
    myTagNames.add(key)
    newTagLines.push(row)
    report.newTags.push(String(row.name).trim())
  }
  if (newTagLines.length) append(PACKAGE_TAGS_RECORD, serializeNdjsonLines(newTagLines))

  // ── Non-Target categories ────────────────────────────────────────────────
  const myCategories = new Set(parseNonTargetCategories(mine.texts[PACKAGE_NON_TARGET_CATEGORIES_RECORD] ?? ''))
  const newCategoryLines: string[] = []
  for (const line of (theirs.texts[PACKAGE_NON_TARGET_CATEGORIES_RECORD] ?? '').split('\n')) {
    const [key] = parseNonTargetCategories(line)
    if (!key || myCategories.has(key)) continue
    myCategories.add(key)
    newCategoryLines.push(line.trim())
    report.newNonTargetCategories.push(key)
  }
  if (newCategoryLines.length) {
    append(PACKAGE_NON_TARGET_CATEGORIES_RECORD, newCategoryLines.join('\n') + '\n')
  }

  // ── Cluster changes ──────────────────────────────────────────────────────
  // A line is the same change when the same person moved the same detection at the same
  // moment, even if its number was changed by an earlier import (see renumbering below).
  const myClusterChanges = parseClusterChanges(mine.texts[PACKAGE_CLUSTER_CHANGES_RECORD] ?? '')
  const mineByIdentity = new Map(myClusterChanges.map((change) => [clusterChangeIdentity(change), change]))
  const earlierRenumbering = new Map<string, number>()
  const incomingClusters: ClusterChange[] = []
  for (const change of parseClusterChanges(theirs.texts[PACKAGE_CLUSTER_CHANGES_RECORD] ?? '')) {
    if (!known(change.patchID)) {
      unknownDetections.add(change.patchID)
      continue
    }
    const identity = clusterChangeIdentity(change)
    const had = mineByIdentity.get(identity)
    if (had) {
      if (had.clusterID !== change.clusterID) {
        earlierRenumbering.set(renumberKey(sessionOf(change.patchID) ?? '', change.changedBy, change.clusterID), had.clusterID)
      }
      continue
    }
    mineByIdentity.set(identity, change)
    incomingClusters.push(change)
  }
  if (incomingClusters.length) {
    const renumbered = renumberClashingClusters({
      incoming: incomingClusters,
      mine: myClusterChanges,
      patches: mine.patches,
      earlier: earlierRenumbering,
    })
    report.renumberedClusters = renumbered.renumbered
    report.clusterChanges = renumbered.changes.length
    append(PACKAGE_CLUSTER_CHANGES_RECORD, serializeClusterChanges(renumbered.changes))
  }

  // ── Whole-file records: add what's missing; conflicts keep yours unless chosen ──
  const conflict = (c: MergeConflict) => {
    report.conflicts.push(c)
    return useTheirs.has(c.id)
  }

  // iNaturalist links
  const myLinks = parseMorphoLinksNdjson(mine.texts[PACKAGE_MORPHO_LINKS_RECORD] ?? '') ?? {}
  const theirLinks = parseMorphoLinksNdjson(theirs.texts[PACKAGE_MORPHO_LINKS_RECORD] ?? '') ?? {}
  let linksChanged = false
  for (const [key, url] of Object.entries(theirLinks)) {
    const current = myLinks[key]
    if (current === url) continue
    if (current === undefined) {
      myLinks[key] = url
      report.added.morphoLinks += 1
      linksChanged = true
    } else if (conflict({ id: `morpho-link:${key}`, kind: 'morpho-link', label: key, mine: current, theirs: url })) {
      myLinks[key] = url
      linksChanged = true
    }
  }
  if (linksChanged) replace(PACKAGE_MORPHO_LINKS_RECORD, serializePackageRows(morphoLinksMapToRecords(myLinks), style))

  // Morphospecies covers (only to a detection this project has)
  const myCovers = morphoCoverRecordsToMap(parseRows(parseMorphoCoverRecords, mine.texts[PACKAGE_MORPHO_COVERS_RECORD]))
  const theirCovers = morphoCoverRecordsToMap(parseRows(parseMorphoCoverRecords, theirs.texts[PACKAGE_MORPHO_COVERS_RECORD]))
  let coversChanged = false
  for (const [key, cover] of Object.entries(theirCovers)) {
    if (!known(cover.patchId)) continue
    const current = myCovers[key]
    if (current?.patchId === cover.patchId) continue
    if (!current) {
      myCovers[key] = cover
      report.added.morphoCovers += 1
      coversChanged = true
    } else if (conflict({ id: `morpho-cover:${key}`, kind: 'morpho-cover', label: key, mine: current.patchId, theirs: cover.patchId })) {
      myCovers[key] = cover
      coversChanged = true
    }
  }
  if (coversChanged) replace(PACKAGE_MORPHO_COVERS_RECORD, serializePackageRows(morphoCoversToRecords(myCovers), style))

  // Deployment details (only deployments this project has)
  const deploymentsPath = mine.manifest.records.deployments ?? '02_records/deployments.ndjson'
  const theirDeploymentsPath = theirs.manifest.records.deployments ?? '02_records/deployments.ndjson'
  const myDeployments = parseRows(parseDeploymentRecords, mine.texts[deploymentsPath])
  const theirDeployments = new Map(
    parseRows(parseDeploymentRecords, theirs.texts[theirDeploymentsPath]).map((row) => [row.deployment_id, row]),
  )
  let deploymentsChanged = false
  const mergedDeployments = myDeployments.map((row): DeploymentRecord => {
    const other = theirDeployments.get(row.deployment_id)
    if (!other || stableJson(other) === stableJson(row)) return row
    const merged = mergeDeploymentRecord(row, other)
    let result = merged.record
    if (merged.conflicting.length) {
      const pick = (r: DeploymentRecord) => Object.fromEntries(merged.conflicting.map((k) => [k, (r as Record<string, unknown>)[k]]))
      const diff = summarizeDifference(pick(row), pick(other))
      const id = `deployment:${row.deployment_id}`
      if (conflict({ id, kind: 'deployment', label: row.deployment_id, mine: diff.mine, theirs: diff.theirs })) {
        result = { ...result, ...pick(other) } as DeploymentRecord
      }
    }
    if (stableJson(result) === stableJson(row)) return row
    deploymentsChanged = true
    report.added.deploymentDetails += 1
    return result
  })
  if (deploymentsChanged) replace(deploymentsPath, serializePackageRows(mergedDeployments, style))

  // Device types and power setups (by id)
  const mergeById = <T extends object>(
    path: string,
    parse: (text: string) => T[],
    serialize: (rows: readonly T[]) => string,
    idOf: (row: T) => string | null | undefined,
    kind: 'device-type' | 'power-source',
    labelOf: (row: T) => string,
  ): number => {
    const mineRows = parse(mine.texts[path] ?? '')
    const index = new Map(mineRows.map((row, i) => [idOf(row) ?? '', i]))
    let added = 0
    let changed = false
    for (const row of parse(theirs.texts[path] ?? '')) {
      const id = idOf(row)
      if (!id) continue
      const at = index.get(id)
      if (at === undefined) {
        index.set(id, mineRows.length)
        mineRows.push(row)
        added += 1
        changed = true
      } else if (stableJson(mineRows[at]) !== stableJson(row)) {
        const diff = summarizeDifference(mineRows[at] as object, row)
        if (conflict({ id: `${kind}:${id}`, kind, label: labelOf(row), mine: diff.mine, theirs: diff.theirs })) {
          mineRows[at] = row
          changed = true
        }
      }
    }
    if (changed) replace(path, serialize(mineRows))
    return added
  }
  report.added.deviceTypes = mergeById(
    PACKAGE_DEVICE_TYPES_RECORD,
    parseDeviceTypes,
    serializeDeviceTypes,
    (row) => row.deviceTypeID,
    'device-type',
    (row) => row.deviceType || row.deviceTypeID,
  )
  report.added.powerSources = mergeById(
    PACKAGE_POWER_SOURCES_RECORD,
    parsePowerSources,
    serializePowerSources,
    (row) => row.powerSourceID,
    'power-source',
    (row) => row.name || row.powerSourceID || row.powerSourceType,
  )

  report.unknownDetections = unknownDetections.size

  // ── The import log ───────────────────────────────────────────────────────
  if (writes.size) {
    const line = {
      importedAt: nowIso,
      ...(params.importerName ? { importedBy: params.importerName } : {}),
      ...(params.sourceLabel ? { from: params.sourceLabel } : {}),
      ...(params.theirExportedAt ? { exportedAt: params.theirExportedAt } : {}),
      people: report.people.map((p) => p.name || p.classifierId),
      newIdentifications: report.newIdentifications,
      disagreements: report.disagreements.length,
      disagreementChoice: choice,
      disagreementsSettledByAgree: report.disagreementsSettledByAgree,
      tagChanges: report.tagChanges,
      clusterChanges: report.clusterChanges,
      conflictsTakenFromThem: report.conflicts.filter((c) => useTheirs.has(c.id)).length,
    }
    append(PACKAGE_IMPORTS_RECORD, JSON.stringify(line) + '\n')
  }

  return { writes: [...writes.values()], report }
}

/**
 * A cluster number the collaborator made (by splitting: not one of Process's in that
 * session) that one of your own changes also uses, by someone else, gets the next free
 * number in the session. Their other lines with that number move with it.
 */
export function renumberClashingClusters(params: {
  incoming: readonly ClusterChange[]
  mine: readonly ClusterChange[]
  patches: readonly Pick<PatchRecord, 'patch_id' | 'camera_day_id' | 'cluster_id'>[]
  /** Numbers an earlier import of the same person's clusters already changed (`renumberKey` → number). */
  earlier?: ReadonlyMap<string, number>
}): { changes: ClusterChange[]; renumbered: Array<{ sessionId: string; from: number; to: number; by?: string }> } {
  const sessionOf = new Map(params.patches.map((p) => [p.patch_id, p.camera_day_id ?? '']))
  const processIds = new Map<string, Set<number>>()
  const used = new Map<string, Set<number>>()
  const note = (map: Map<string, Set<number>>, session: string, id: number) => {
    const set = map.get(session) ?? new Set<number>()
    set.add(id)
    map.set(session, set)
  }
  for (const patch of params.patches) {
    if (typeof patch.cluster_id === 'number') {
      note(processIds, patch.camera_day_id ?? '', patch.cluster_id)
      note(used, patch.camera_day_id ?? '', patch.cluster_id)
    }
  }
  // Who already uses each made-up number here.
  const myMakers = new Map<string, Set<string>>()
  for (const change of params.mine) {
    const session = sessionOf.get(change.patchID) ?? ''
    note(used, session, change.clusterID)
    if (change.clusterID === NO_CLUSTER || processIds.get(session)?.has(change.clusterID)) continue
    const key = `${session}\u0000${change.clusterID}`
    const makers = myMakers.get(key) ?? new Set<string>()
    makers.add(change.changedBy ?? '')
    myMakers.set(key, makers)
  }
  for (const change of params.incoming) note(used, sessionOf.get(change.patchID) ?? '', change.clusterID)

  const mapping = new Map<string, number>(params.earlier ?? [])
  const renumbered: Array<{ sessionId: string; from: number; to: number; by?: string }> = []
  const changes = params.incoming.map((change) => {
    const session = sessionOf.get(change.patchID) ?? ''
    if (change.clusterID === NO_CLUSTER || processIds.get(session)?.has(change.clusterID)) return change
    const mapKey = renumberKey(session, change.changedBy, change.clusterID)
    const earlier = params.earlier?.get(mapKey)
    if (earlier !== undefined) return { ...change, clusterID: earlier }
    const makers = myMakers.get(`${session}\u0000${change.clusterID}`)
    if (!makers || (makers.size === 1 && makers.has(change.changedBy ?? ''))) return change
    let to = mapping.get(mapKey)
    if (to === undefined) {
      const taken = used.get(session) ?? new Set<number>()
      let highest = -1
      for (const id of taken) if (Math.trunc(id) > highest) highest = Math.trunc(id)
      to = highest + 1
      taken.add(to)
      used.set(session, taken)
      mapping.set(mapKey, to)
      renumbered.push({ sessionId: session, from: change.clusterID, to, ...(change.changedBy ? { by: change.changedBy } : {}) })
    }
    return { ...change, clusterID: to }
  })
  return { changes, renumbered }
}

/** How much a device name's source counts: a person's choice over the photos' metadata over the folders' names. */
const DEVICE_NAME_SOURCE_RANK: Record<string, number> = { 'session-folder': 1, 'photo-metadata': 2, person: 3 }

const isBlank = (value: unknown) => value === undefined || value === null || value === ''

/**
 * One deployment's details from both sides, field by field: a field only one side has is
 * taken; the device name goes to the better source (`device_name_from`: a person over the
 * photos' metadata over the session folders' names; records without it count as metadata);
 * fields both set differently are listed in `conflicting` (yours kept).
 */
export function mergeDeploymentRecord(
  mine: DeploymentRecord,
  theirs: DeploymentRecord,
): { record: DeploymentRecord; conflicting: string[] } {
  const record: Record<string, unknown> = { ...mine }
  const conflicting: string[] = []
  const a = mine as Record<string, unknown>
  const b = theirs as Record<string, unknown>

  const rank = (r: DeploymentRecord) =>
    isBlank(r.device_name) && r.device_name_from !== 'person' ? 0 : (DEVICE_NAME_SOURCE_RANK[r.device_name_from ?? 'photo-metadata'] ?? 2)
  if ((mine.device_name ?? '') !== (theirs.device_name ?? '') || mine.device_name_from !== theirs.device_name_from) {
    const ra = rank(mine)
    const rb = rank(theirs)
    if (rb > ra) {
      delete record.device_name
      delete record.device_name_from
      if (!isBlank(theirs.device_name)) record.device_name = theirs.device_name
      if (theirs.device_name_from) record.device_name_from = theirs.device_name_from
    } else if (rb === ra && (mine.device_name ?? '') !== (theirs.device_name ?? '')) {
      conflicting.push('device_name')
    }
  }

  for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
    if (key === 'device_name' || key === 'device_name_from' || key === 'deployment_id') continue
    if (stableJson(a[key]) === stableJson(b[key])) continue
    if (isBlank(a[key])) record[key] = b[key]
    else if (!isBlank(b[key])) conflicting.push(key)
  }
  return { record: record as DeploymentRecord, conflicting }
}

// ── helpers ────────────────────────────────────────────────────────────────

/** Who moved which detection when; lines carried over without a time are compared whole. */
function clusterChangeIdentity(change: ClusterChange): string {
  return change.changedAt ? `${change.patchID}\u0000${change.changedAt}\u0000${change.changedBy ?? ''}` : clusterChangeKey(change)
}

export function renumberKey(sessionId: string, changedBy: string | undefined, clusterId: number): string {
  return `${sessionId}\u0000${changedBy ?? ''}\u0000${clusterId}`
}

function trimSlashes(path: string) {
  return path.replaceAll('\\', '/').replace(/^\.?\/+|\/+$/g, '')
}

/** The `.ndjson` files directly in `folder`. */
function filesIn(texts: RecordTexts, folder: string): string[] {
  return Object.keys(texts)
    .filter((path) => path.startsWith(`${folder}/`) && path.endsWith('.ndjson') && !path.slice(folder.length + 1).includes('/'))
    .sort()
}

function stableJson(value: unknown): string {
  return JSON.stringify(value, (_key, v) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(Object.keys(v as object).sort().map((k) => [k, (v as Record<string, unknown>)[k]]))
      : v,
  )
}

function rememberRow(row: ClassificationRecord, ids: Set<string>, content: Set<string>) {
  if (row.identification_id) ids.add(row.identification_id)
  else content.add(stableJson(row))
}

function hasRow(row: ClassificationRecord, ids: Set<string>, content: Set<string>) {
  return row.identification_id ? ids.has(row.identification_id) : content.has(stableJson(row))
}

function tagChangeKey(change: PatchTagChange) {
  return [change.patchID, tagKey(change.tag), change.action, change.changedAt ?? '', change.changedBy ?? ''].join('\u0000')
}

/**
 * An Agree with `with`, by whoever imports, dated `at`: the same claim (as choosing it from a
 * detection's history makes), so it is the one shown. Never changes anyone's own rows.
 */
function agreeRow(params: {
  with: ClassificationRecord
  occurrenceKey: string
  classifierId: string
  identifierName?: string
  at: number
}): ClassificationRecord {
  const chosen = params.with
  return {
    patch_id: chosen.patch_id,
    occurrence_id: params.occurrenceKey,
    classifier_id: params.classifierId,
    classifier_type: 'human',
    classification_type: chosen.classification_type,
    ...(chosen.label !== undefined ? { label: chosen.label } : {}),
    ...(chosen.taxon !== undefined ? { taxon: chosen.taxon } : {}),
    ...(chosen.morphospecies !== undefined ? { morphospecies: chosen.morphospecies } : {}),
    ...(chosen.is_error !== undefined ? { is_error: chosen.is_error } : {}),
    ...(chosen.species_list ? { species_list: chosen.species_list } : {}),
    classified_at: params.at,
    identification_id: newIdentificationId(),
    ...(params.identifierName ? { identifier_name: params.identifierName } : {}),
    agreed_with: identificationIdOf(chosen),
  }
}

/** What an identification says (not who, when, from which list, or what it agreed with). */
function sameWhat(a: ClassificationRecord, b: ClassificationRecord): boolean {
  const key = (row: ClassificationRecord) => {
    const nonTarget = row.classification_type === 'error' || row.is_error === true
    if (nonTarget) return JSON.stringify(['error', normalizeNonTargetLabel(row.label)])
    const t = row.taxon
    return JSON.stringify([
      t?.scientificName ?? row.label ?? null,
      t?.order ?? null,
      t?.family ?? null,
      t?.genus ?? null,
      t?.species ?? null,
      normalizeMorphoKey(row.morphospecies ?? '') || null,
    ])
  }
  return key(a) === key(b)
}

/** A short description of an identification for the preview. */
export function describeIdentification(row: ClassificationRecord): string {
  if (row.classification_type === 'error' || row.is_error) return row.label || 'Non-Target'
  const morpho = (row.morphospecies ?? '').trim()
  if (morpho) return morpho
  return row.taxon?.scientificName || row.label || row.classification_type || '?'
}

function latestMorphoRows(rows: readonly ClassificationRecord[]): Map<string, ClassificationRecord> {
  const out = new Map<string, ClassificationRecord>()
  for (const row of rows) {
    if (row.classifier_type === 'bot' || isWithdrawal(row)) continue
    const key = normalizeMorphoKey(row.morphospecies ?? '')
    if (!key) continue
    const current = out.get(key)
    if (!current || (row.classified_at ?? -Infinity) >= (current.classified_at ?? -Infinity)) out.set(key, row)
  }
  return out
}

function higherTaxa(row: ClassificationRecord): string {
  const t = row.taxon
  return [t?.order, t?.family, t?.genus].filter(Boolean).join(' › ')
}

function ndjsonObjects(text: string): Array<Record<string, unknown>> {
  const out: Array<Record<string, unknown>> = []
  for (const line of text.split('\n')) {
    const trimmed = line.trim()
    if (!trimmed) continue
    try {
      const value = JSON.parse(trimmed)
      if (value && typeof value === 'object' && !Array.isArray(value)) out.push(value)
    } catch {
      // skip a damaged line
    }
  }
  return out
}

function parseRows<T>(parse: (text: string) => T[], text: string | undefined): T[] {
  if (!text) return []
  try {
    return parse(text)
  } catch {
    return []
  }
}

/** The fields two versions of a record differ in, each side as `field: value; …`. */
function summarizeDifference(a: object, b: object): { mine: string; theirs: string } {
  const ra = a as Record<string, unknown>
  const rb = b as Record<string, unknown>
  const keys = [...new Set([...Object.keys(ra), ...Object.keys(rb)])].filter((k) => stableJson(ra[k]) !== stableJson(rb[k]))
  const show = (r: Record<string, unknown>) =>
    keys.map((k) => `${k}: ${r[k] === undefined ? '—' : typeof r[k] === 'object' ? stableJson(r[k]) : String(r[k])}`).join('; ')
  return { mine: show(ra), theirs: show(rb) }
}
