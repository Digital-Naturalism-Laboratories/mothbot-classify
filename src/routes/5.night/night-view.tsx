import type { TaxonRank } from '~/features/left-panel/taxonomy-prefix'
import { identifiedAboveClass } from '~/features/left-panel/higher-rank'
import { buildNonTargetTree, isInNonTargetCategory, nonTargetSelectionPath } from '~/features/left-panel/non-target-tree'
import { useStore } from '@nanostores/react'
import { useEffect, useMemo, useRef, useState, useCallback } from 'react'
import { useHotkey } from '~/utils/use-hotkey'
import { useRouter } from '@tanstack/react-router'
import { expandMany, makeKey } from '~/features/left-panel/collapse.store'
import { ensureSpeciesListSelection } from '~/features/data-flow/2.identify/species-picker.state'
import { buildLeafGroupLinkParams, isSingleLeafHierarchy } from '~/features/mothbox-next/hierarchy-routes'
import { activeHierarchyStore } from '~/features/mothbox-next/active-hierarchy'
import { isNoMachineIdClassifier } from '~/features/mothbox-next/bot-shape-to-classification'
import { activeDatasetFolderNameStore } from '~/stores/datasets-registry'
import { leafGroupsStore } from '~/stores/entities/leaf-groups'
import type { PatchEntity } from '~/stores/entities/5.patches'
import { patchesStore } from '~/stores/entities/5.patches'
import type { DetectionEntity } from '~/stores/entities/detections'
import { acceptDetections, detectionsStore, labelDetections, resetDetections, removeDetectionsFromCluster, splitDetectionsToNewCluster } from '~/stores/entities/detections'
import { popClusterUndo } from '~/stores/cluster-undo'
import { triggerClusterOverridesSave } from '~/features/data-flow/3.persist/cluster-overrides'
import { scheduleSaveForLeafGroup } from '~/features/data-flow/3.persist/detection-persistence'
import { photosStore } from '~/stores/entities/photos'
import { clearPatchSelection, selectedPatchIdsStore, setSelection, markLeafGroupAsActive, getActiveLeafGroupIds, activeNightIdsStore, setActiveNightIds } from '~/stores/ui'
import { clearFileObjectsForInactiveLeafGroups } from '~/stores/entities'
import { Row } from '~/styles'
import { IdentifyDialog } from '~/features/data-flow/2.identify/identify-dialog'
import { useConfirmDialog } from '~/components/dialogs/ConfirmDialog'
import { LeafGroupLeftPanel } from '@/features/left-panel/night-left-panel'
import { PatchDetailDialog } from './patch-detail-dialog'
import { PatchGrid } from '~/features/patch-grid/patch-grid'
import { SelectionBar } from './selection-bar'
import { normalizeMorphoKey } from '~/models/taxonomy/morphospecies'
import { computeDetectionLongestDimension } from '~/features/patch-grid/grid-utils'
import { countUnassignedDetectionsForNight, nightHasMachineIdentification } from '~/features/labeling/night-labeling-mode'
import { mothboxNextPackageStore } from '~/features/mothbox-next/active-package'
import { flattenClassificationFiles, resolveCurrentClassifications } from '~/features/mothbox-next/resolve-classifications'
import { NON_TARGET } from '~/models/non-target'
import { detectionFromClassification } from '~/features/mothbox-next/classification-to-detection'
import { rebuildLeafGroupSummariesFromDetections } from '~/features/mothbox-next/rebuild-night-summaries'
import {
  currentDetectorRunByNightStore,
  NEWEST_RUN_PER_NIGHT,
  runByNight,
  sortDetectorRunsNewestFirst,
} from '~/features/mothbox-next/detector-runs'
import { leafGroupSummariesStore } from '~/stores/entities/night-summaries'
import { buildNightParts, formatNightPartTimeRange } from '~/features/night-parts/night-parts'
import { toast } from 'sonner'
import { NEEDS_ATTENTION_TAG, clearNeedsAttention, patchHasTag, patchTagsStore } from '~/features/tags/tags-store'
import { TagDialog } from '~/features/tags/tag-dialog'
import { matchesTagFilter } from '~/features/left-panel/tag-filter'

type TaxonSelection = { rank: TaxonRank; name: string } | undefined

export function NightView(props: { leafGroupId: string }) {
  const { leafGroupId } = props

  const router = useRouter()
  const folderName = useStore(activeDatasetFolderNameStore)
  const resolvedHierarchy = useStore(activeHierarchyStore)
  const singleLeafDataset = isSingleLeafHierarchy(resolvedHierarchy)
  const nights = useStore(leafGroupsStore)
  const patches = useStore(patchesStore)
  const detections = useStore(detectionsStore)
  const photos = useStore(photosStore)
  const [selectedTaxon, setSelectedTaxon] = useState<TaxonSelection>(undefined)
  const [identifyOpen, setIdentifyOpen] = useState(false)
  const [tagDialogOpen, setTagDialogOpen] = useState(false)
  // Kept across sessions, so "Starred" can be followed from night to night.
  const [selectedTags, setSelectedTags] = useState<string[]>([])
  const patchTags = useStore(patchTagsStore)
  const [selectedBucket, setSelectedBucket] = useState<'auto' | 'user' | undefined>('auto')
  const [sizeThreshold, setSizeThreshold] = useState(0)
  // Defaults: organize by taxon, then cluster, then size of each cluster's
  // representative. Each level is independently toggleable below.
  const [groupByTaxon, setGroupByTaxon] = useState(true)
  const [clusteredFirst, setClusteredFirst] = useState(true)
  const [groupByClusters, setGroupByClusters] = useState(true)
  const [sortBySize, setSortBySize] = useState(true)
  // Blurriness from Mothbot Process: sort blurriest first (instead of by size),
  // and optionally hide patches blurrier than a limit (100 = show all).
  const [sortByBlur, setSortByBlur] = useState(false)
  const [blurLimit, setBlurLimit] = useState(100)
  const [reversed, setReversed] = useState(false)
  const [clustersCollapsed, setClustersCollapsed] = useState(false)
  const [clusterOverrides, setClusterOverrides] = useState<Set<number>>(new Set())
  const [selectedBotAlgorithm, setSelectedBotAlgorithm] = useState<string | undefined>(undefined)
  const [selectedDetectorId, setSelectedDetectorId] = useState<string | undefined>(undefined)
  // True once the person picks a run; until then the default follows the night's current run.
  const detectorChosenRef = useRef(false)
  const currentRunByNight = useStore(currentDetectorRunByNightStore)
  const [detailOpen, setDetailOpen] = useState(false)
  const [detailPatchId, setDetailPatchId] = useState<string | null>(null)
  const hasAppliedDefaultFallbackRef = useRef(false)
  const selected = useStore(selectedPatchIdsStore)
  const { setConfirmDialog } = useConfirmDialog()

  const activeNightIds = useStore(activeNightIdsStore)
  const activePackage = useStore(mothboxNextPackageStore)
  const leafGroupSummaries = useStore(leafGroupSummariesStore)
  const night = nights[leafGroupId]

  const availableBotAlgorithms = useMemo(() => {
    const files = activePackage?.loaded?.classificationFiles
    if (!files) return []
    const algSet = new Set<string>()
    for (const file of files) {
      for (const row of file.rows) {
        // Exclude detector model names (end in .pt) — they aren't species-ID algorithms
        if (row.classifier_type === 'bot' && row.classifier_id && !row.classifier_id.endsWith('.pt')) algSet.add(row.classifier_id)
      }
    }
    return [...algSet].sort()
  }, [activePackage])

  // When dataset changes, set default algorithm: prefer the row marked classified_at=1
  // (AMI convention), otherwise fall back to the first valid bot classifier found
  // (Mothbot data, which has only one algorithm and doesn't use the marker).
  useEffect(() => {
    const files = activePackage?.loaded?.classificationFiles
    if (!files) { setSelectedBotAlgorithm(undefined); return }
    let marked: string | undefined
    let realFallback: string | undefined
    let anyFallback: string | undefined
    for (const file of files) {
      for (const row of file.rows) {
        if (row.classifier_type === 'bot' && row.classifier_id && !row.classifier_id.endsWith('.pt')) {
          if (row.classified_at === 1) marked ??= row.classifier_id
          anyFallback ??= row.classifier_id
          // Prefer a real algorithm over the "No Machine ID" (un-identified) bucket.
          if (!isNoMachineIdClassifier(row.classifier_id)) realFallback ??= row.classifier_id
        }
      }
    }
    setSelectedBotAlgorithm(marked ?? realFallback ?? anyFallback)
  }, [activePackage])

  // Detector runs present in the loaded patches, newest model first (version-aware:
  // MBD-x-y ranks numerically and beats the legacy dated yolo model; see detector-runs.ts).
  const availableDetectorIds = useMemo(() => {
    const ids = new Set<string>()
    for (const patch of Object.values(patches)) {
      if (patch.detectorId) ids.add(patch.detectorId)
    }
    // The runs Mothbot Process last made for these nights come first.
    const current = new Set([...activeNightIds].map((id) => currentRunByNight[id]).filter(Boolean))
    const sorted = sortDetectorRunsNewestFirst([...ids])
    return [...sorted.filter((id) => current.has(id)), ...sorted.filter((id) => !current.has(id))]
  }, [patches, activeNightIds, currentRunByNight])

  // Default to the newest bot run when nothing is selected or the current
  // choice no longer exists. Never clobber a valid selection: saves refresh the
  // package object, and resetting here would snap the user back to a different
  // run every time they accepted a detection.
  // By default each night shows its own newest run (nights can have been detected
  // with different models); choosing a model in the menu shows only that one.
  useEffect(() => {
    setSelectedDetectorId((prev) => {
      if (prev && detectorChosenRef.current && (prev === NEWEST_RUN_PER_NIGHT || availableDetectorIds.includes(prev))) return prev
      return NEWEST_RUN_PER_NIGHT
    })
  }, [availableDetectorIds])

  // Each night's run when showing the newest of each (every night, for the session counts).
  const shownRunByNight = useMemo(() => runByNight(Object.values(patches), currentRunByNight), [patches, currentRunByNight])
  const isShownRun = useCallback(
    (patch: { leafGroupId: string; detectorId?: string }) =>
      selectedDetectorId === NEWEST_RUN_PER_NIGHT
        ? !shownRunByNight[patch.leafGroupId] || patch.detectorId === shownRunByNight[patch.leafGroupId]
        : patch.detectorId === selectedDetectorId,
    [selectedDetectorId, shownRunByNight],
  )
  // Patches each night shows with the current run choice, for the Sessions list.
  const shownCountByNight = useMemo(() => {
    const counts: Record<string, number> = {}
    for (const patch of Object.values(patches)) {
      if (!patch.leafGroupId) continue
      if (selectedDetectorId && !isShownRun(patch)) continue
      counts[patch.leafGroupId] = (counts[patch.leafGroupId] ?? 0) + 1
    }
    return counts
  }, [patches, selectedDetectorId, isShownRun])
  const routeContext = useMemo(
    () => ({
      folderName,
      projectId: night?.datasetId ?? '',
      deploymentId: night?.deploymentId ?? '',
      leafGroupId,
      nightName: night?.name ?? leafGroupId,
    }),
    [folderName, night?.datasetId, night?.deploymentId, night?.name, leafGroupId],
  )

  // Reset to single-night view when navigating to a new night
  useEffect(() => {
    setActiveNightIds([leafGroupId])
  }, [leafGroupId])

  useEffect(() => {
    markLeafGroupAsActive({ leafGroupId })
    const activeLeafGroupIds = getActiveLeafGroupIds()
    clearFileObjectsForInactiveLeafGroups({ activeLeafGroupIds })

    return () => {
      const activeLeafGroupIdsAfterUnmount = getActiveLeafGroupIds()
      clearFileObjectsForInactiveLeafGroups({ activeLeafGroupIds: activeLeafGroupIdsAfterUnmount })
    }
  }, [leafGroupId])

  // Sync selection with URL search params (bucket, rank, name)
  const search = router.state.location.search as unknown as {
    bucket?: 'auto' | 'user'
    rank?: TaxonRank
    name?: string
  }

  useEffect(() => {
    const nextBucket = parseBucketFromSearch({ search })
    if (nextBucket && nextBucket !== selectedBucket) setSelectedBucket(nextBucket)

    const { validRank, name } = parseTaxonFromSearch({ search })

    if (validRank && name) setSelectedTaxon({ rank: validRank, name })
    else setSelectedTaxon(undefined)

    if (nextBucket && validRank && name) {
      expandLeftPanelPathForSelection({
        selectedBucket: nextBucket,
        selectedTaxon: { rank: validRank, name },
        leafGroupIds: activeNightIdsStore.get(),
        detections,
      })
    }
  }, [search, leafGroupId, detections, selectedBucket])

  const fallbackSnapshot = useMemo(() => {
    return buildDefaultFallbackSnapshot({ detections, leafGroupId })
  }, [detections, leafGroupId])

  useEffect(() => {
    hasAppliedDefaultFallbackRef.current = false
  }, [leafGroupId])

  useEffect(() => {
    setSizeThreshold(0)
  }, [leafGroupId])

  useEffect(() => {
    if (hasAppliedDefaultFallbackRef.current) return

    const hasExplicitSearch = !!search?.bucket || !!search?.rank || !!search?.name
    if (hasExplicitSearch) return

    if (selectedBucket !== 'auto') return
    if (selectedTaxon) return
    if (fallbackSnapshot.hasAutoDetections) return
    if (!fallbackSnapshot.hasUserDetections) return

    hasAppliedDefaultFallbackRef.current = true

    const fallbackTaxon = fallbackSnapshot.hasUserInsecta ? ({ rank: 'class', name: 'Insecta' } as const) : undefined
    setSelectedBucket('user')
    setSelectedTaxon(fallbackTaxon)
    navigateToTaxonSelection({ router, routeContext, taxon: fallbackTaxon, bucket: 'user', singleLeafDataset })
  }, [fallbackSnapshot, search, selectedBucket, selectedTaxon, router, routeContext, singleLeafDataset])

  const onClusterCollapseToggle = useCallback((topClusterId: number) => {
    setClusterOverrides((prev) => {
      const next = new Set(prev)
      if (next.has(topClusterId)) next.delete(topClusterId)
      else next.add(topClusterId)
      return next
    })
  }, [])

  const multiDetector = availableDetectorIds.length > 1
  const list = useMemo(() => {
    return Object.values(patches).filter((patch) => {
      if (!activeNightIds.has(patch.leafGroupId)) return false
      // When multiple detectors are loaded, only show patches for the active
      // detector so the other detector's patches don't bleed through as Unassigned.
      if (multiDetector && selectedDetectorId) return isShownRun(patch)
      return true
    })
  }, [patches, activeNightIds, multiDetector, selectedDetectorId, isShownRun])

  // Detections scoped to the active detector. `detectionsStore` always holds
  // every run's detections — switching runs is a view filter, never a store
  // mutation. (Filtering the store in place used to get persisted into the
  // session cache on the next save, silently dropping the other run's IDs and
  // clusters until the cache was rebuilt.)
  const visibleDetections = useMemo(() => {
    if (!multiDetector || !selectedDetectorId) return detections
    const out: typeof detections = {}
    for (const [id, detection] of Object.entries(detections)) {
      const patch = patches[id]
      if (patch && isShownRun(patch)) out[id] = detection
    }
    return out
  }, [detections, patches, multiDetector, selectedDetectorId, isShownRun])

  // Night counts / progress are derived from the visible run, like the grid.
  useEffect(() => {
    rebuildLeafGroupSummariesFromDetections(visibleDetections)
  }, [visibleDetections])

  // Oversized nights (swarms: 50k–160k+ patches) are viewed one capture-time
  // part at a time so every interaction stays responsive. This is a view filter
  // layered on `list` / `visibleDetections`, exactly like the detector-run
  // filter above: ids, leafGroupIds, saves, cluster overrides, exports, and the
  // night summaries (built just above) all still see one whole night.
  const nightParts = useMemo(() => buildNightParts({ patches: list }), [list])
  const [nightPartChoice, setNightPartChoice] = useState<number | 'all'>(0)
  // Reset only on night change — `list` also changes when saves relink patch
  // images, and snapping back to part 1 then would lose the user's place.
  useEffect(() => {
    setNightPartChoice(0)
  }, [leafGroupId])
  const activeNightPart =
    nightParts.length > 1 && nightPartChoice !== 'all'
      ? nightParts[Math.min(nightPartChoice, nightParts.length - 1)]
      : undefined
  const partList = useMemo(
    () => (activeNightPart ? list.filter((patch) => activeNightPart.patchIds.has(patch.id)) : list),
    [list, activeNightPart],
  )
  // Built from the part's ids (O(part)), not by scanning every detection.
  const partDetections = useMemo(() => {
    if (!activeNightPart) return visibleDetections
    const out: typeof visibleDetections = {}
    for (const id of activeNightPart.patchIds) {
      const detection = visibleDetections[id]
      if (detection) out[id] = detection
    }
    return out
  }, [visibleDetections, activeNightPart])
  const nightPartOptions = useMemo(
    () =>
      nightParts.map((part) => ({
        label: formatNightPartTimeRange(part, { withDate: activeNightIds.size > 1 }),
        count: part.count,
      })),
    [nightParts, activeNightIds],
  )
  useEffect(() => {
    if (nightParts.length < 2) return
    notifyNightSplitOnce({ key: `${leafGroupId}|${Array.from(activeNightIds).join(',')}`, total: list.length, parts: nightParts.length })
  }, [nightParts.length, leafGroupId, activeNightIds, list.length])

  const collapsedClusterSet = useMemo(() => {
    if (!clustersCollapsed && clusterOverrides.size === 0) return new Set<number>()
    const allTopIds = new Set<number>()
    for (const det of Object.values(partDetections)) {
      if (activeNightIds.has((det as any).leafGroupId) && typeof (det as any).clusterId === 'number' && (det as any).clusterId >= 0) {
        allTopIds.add(Math.trunc((det as any).clusterId as number))
      }
    }
    const result = new Set<number>()
    for (const topId of allTopIds) {
      const overridden = clusterOverrides.has(topId)
      if (overridden ? !clustersCollapsed : clustersCollapsed) result.add(topId)
    }
    return result
  }, [clustersCollapsed, clusterOverrides, partDetections, activeNightIds])

  const visibleErrorCount = useMemo(
    () =>
      Object.values(partDetections).filter(
        (d) => activeNightIds.has(d.leafGroupId) && d.detectedBy === 'user' && d.isError === true,
      ).length,
    [partDetections, activeNightIds],
  )
  const nonTargetCategories = useMemo(
    () =>
      buildNonTargetTree(
        Object.values(partDetections)
          .filter((d) => activeNightIds.has(d.leafGroupId) && d.detectedBy === 'user' && d.isError === true)
          .map((d) => d.label),
      ),
    [partDetections, activeNightIds],
  )
  const taxonomyAuto = useMemo(() => buildTaxonomyTreeForLeafGroup({ detections: partDetections, leafGroupIds: activeNightIds, bucket: 'auto' }), [partDetections, activeNightIds])
  const taxonomyUser = useMemo(() => buildTaxonomyTreeForLeafGroup({ detections: partDetections, leafGroupIds: activeNightIds, bucket: 'user' }), [partDetections, activeNightIds])
  const totalDetections = useMemo(
    () => Array.from(activeNightIds).reduce((sum, id) => sum + (leafGroupSummaries[id]?.totalDetections ?? 0), 0),
    [leafGroupSummaries, activeNightIds],
  )
  const totalIdentified = useMemo(
    () => Array.from(activeNightIds).reduce((sum, id) => sum + (leafGroupSummaries[id]?.totalIdentified ?? 0), 0),
    [leafGroupSummaries, activeNightIds],
  )
  const sizeThresholdMax = useMemo(() => {
    return getMaxDetectionLongestDimension({ patches: partList, detections: partDetections })
  }, [partList, partDetections])
  const clampedSizeThreshold = clampSizeThreshold({ value: sizeThreshold, max: sizeThresholdMax })

  const hasBlurData = useMemo(() => partList.some((patch) => typeof patch.blurScore === 'number'), [partList])
  // Tags in use among the patches in view (before the other filters), for the Tags filter.
  const { tagCounts, taggedCount } = useMemo(() => {
    const counts = new Map<string, number>()
    let tagged = 0
    for (const patch of partList) {
      const tags = patchTags[patch.id]
      if (!tags?.length) continue
      tagged++
      for (const tag of tags) counts.set(tag, (counts.get(tag) ?? 0) + 1)
    }
    const list = [...counts].map(([tag, count]) => ({ tag, count })).sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag))
    return { tagCounts: list, taggedCount: tagged }
  }, [partList, patchTags])

  const filtered = useMemo(() => {
    const result = filterPatches({
      patches: partList,
      detections: partDetections,
      selectedTaxon,
      selectedBucket,
      sizeThreshold: clampedSizeThreshold,
      blurLimit: hasBlurData ? blurLimit : 100,
    })
    return result.filter((patch) => matchesTagFilter(patchTags[patch.id], selectedTags))
  }, [partList, partDetections, selectedTaxon, selectedBucket, clampedSizeThreshold, hasBlurData, blurLimit, selectedTags, patchTags])
  const totalPatches = list.length
  const selectedCount = useMemo(() => Array.from(selected ?? []).filter((id) => !!id).length, [selected])
  const selectedDetectionIds = useMemo(() => Array.from(selected ?? []), [selected])

  const hasSelectedInCluster = useMemo(() => {
    if (!selected?.size) return false
    for (const id of Array.from(selected)) {
      const det = detections?.[id]
      if (typeof det?.clusterId === 'number' && det.clusterId >= 0) return true
    }
    return false
  }, [selected, detections])

  const hasMultipleSelectedInSameCluster = useMemo(() => {
    if ((selected?.size ?? 0) < 2) return false
    const clusterCounts = new Map<number, number>()
    for (const id of Array.from(selected!)) {
      const det = detections?.[id]
      if (typeof det?.clusterId === 'number' && det.clusterId >= 0) {
        const topId = Math.trunc(det.clusterId)
        clusterCounts.set(topId, (clusterCounts.get(topId) ?? 0) + 1)
      }
    }
    for (const count of clusterCounts.values()) {
      if (count >= 2) return true
    }
    return false
  }, [selected, detections])

  // Warnings only depend on which detections exist and whether their patch
  // has an image — never on labels. Detections and patches are hydrated
  // together, so recompute when patches/photos change rather than after every
  // accept/label (a full scan per click on large nights).
  const leafGroupWarnings = useMemo(
    () => computeLeafGroupWarnings({ photos, detections: detectionsStore.get() ?? {}, patches, leafGroupId }),
    [photos, patches, leafGroupId],
  )
  const hasMachineIdentification = useMemo(
    () => Array.from(activeNightIds).some((id) => nightHasMachineIdentification({ photos, detections, leafGroupId: id })),
    [photos, detections, activeNightIds],
  )
  const unassignedCount = useMemo(
    () => Array.from(activeNightIds).reduce((sum, id) => sum + countUnassignedDetectionsForNight({ detections: partDetections, leafGroupId: id }), 0),
    [partDetections, activeNightIds],
  )

  function onIdentify() {
    if (selectedCount === 0) return
    ensureSpeciesListSelection({ projectId: night?.datasetId, onReady: () => setIdentifyOpen(true) })
  }

  // Selected detections tagged "Needs attention" (the Mark checked button shows when there are any).
  const selectedNeedingAttention = useMemo(
    () => selectedDetectionIds.filter((id) => patchHasTag(patchTags[id], NEEDS_ATTENTION_TAG)).length,
    [selectedDetectionIds, patchTags],
  )

  function onAccept() {
    if (selectedDetectionIds.length === 0) return
    const ids = selectedDetectionIds
    // Agreeing also takes "Needs attention" off (as any identification by a person does).
    acceptDetections({ detectionIds: ids })
    clearPatchSelection()
  }

  function onMarkChecked() {
    if (selectedDetectionIds.length === 0) return
    const ids = selectedDetectionIds
    clearPatchSelection()
    void clearNeedsAttention(ids)
  }

  function onMarkError() {
    if (selectedDetectionIds.length === 0) return
    labelDetections({ detectionIds: selectedDetectionIds, label: NON_TARGET })
    clearPatchSelection()
  }

  function onSubmitLabel(label: string, taxon?: any) {
    if (!label) return
    if (selectedDetectionIds.length === 0) return

    labelDetections({ detectionIds: selectedDetectionIds, label, taxon })
    clearPatchSelection()
  }

  function onUnselect() {
    if (selectedCount === 0) return
    clearPatchSelection()
  }

  function onSelectAll() {
    const allPatchIds = filtered.map((p) => p.id)
    if (activeNightIds.size > 1) {
      selectedPatchIdsStore.set(new Set(allPatchIds))
    } else {
      setSelection({ leafGroupId, patchIds: allPatchIds })
    }
  }

  function onBotAlgorithmChange(algorithm: string) {
    const files = activePackage?.loaded?.classificationFiles
    if (!files) return

    setSelectedBotAlgorithm(algorithm)

    // Filter to only the selected algorithm's bot rows (keep all human rows intact)
    const filteredFiles = files.map((file) => ({
      ...file,
      rows: file.rows.filter((row) => row.classifier_type !== 'bot' || row.classifier_id === algorithm),
    }))

    const flattened = flattenClassificationFiles({ files: filteredFiles })
    const resolvedClassifications = resolveCurrentClassifications({ rows: flattened })
    const classificationByPatch = new Map(resolvedClassifications.map((r) => [r.patch_id, r]))

    const currentDetections = detectionsStore.get() || {}
    const updatedDetections: Record<string, DetectionEntity> = {}

    for (const [patchId, detection] of Object.entries(currentDetections)) {
      const classification = classificationByPatch.get(patchId)
      if (classification) {
        updatedDetections[patchId] = {
          ...detection,
          ...detectionFromClassification({
            row: classification,
            leafGroupId: detection.leafGroupId,
            photoId: detection.photoId,
          }),
          // Preserve geometry fields that come from patchSource, not classification
          direction: detection.direction,
          shapeType: detection.shapeType,
          points: detection.points,
          clusterId: detection.clusterId,
        }
      } else {
        updatedDetections[patchId] = {
          ...detection,
          label: undefined,
          taxon: undefined,
          detectedBy: 'auto',
          botClassifierId: undefined,
          score: undefined,
          classificationType: undefined,
          humanClassifierId: undefined,
          morphospecies: undefined,
        }
      }
    }

    detectionsStore.set(updatedDetections)
  }

  function onDetectorChange(detectorId: string) {
    // Pure view state — the store keeps every run; `visibleDetections` does the filtering.
    detectorChosenRef.current = true
    setSelectedDetectorId(detectorId)
    setSelectedBotAlgorithm(undefined)
  }

  async function onResetToAuto() {
    if (selectedDetectionIds.length === 0) return

    setConfirmDialog({
      content: (
        <div>
          <div className='text-ink-primary'>Reset selected items to auto?</div>
          <div className='mt-8 text-ink-secondary text-13'>This will remove your identifications and revert to the automatic labels.</div>
        </div>
      ),
      confirmText: 'Reset to auto',
      confirmVariant: 'destructive',
      cancelText: 'Cancel',
      closeAfterConfirm: true,
      onConfirm: async () => {
        await resetDetections({ detectionIds: selectedDetectionIds })
        clearPatchSelection()
      },
    })
  }

  function onRemoveSelectedFromCluster() {
    if (!selectedDetectionIds.length) return
    removeDetectionsFromCluster({ detectionIds: selectedDetectionIds })
    clearPatchSelection()
  }

  function onSplitSelectedCluster() {
    if (!selectedDetectionIds.length || !leafGroupId) return
    splitDetectionsToNewCluster({ detectionIds: selectedDetectionIds, leafGroupId })
    clearPatchSelection()
  }

  function onOpenPatchDetail(id: string) {
    if (!id) return
    setDetailPatchId(id)
    setDetailOpen(true)
  }

  useHotkey('c', () => {
    setClustersCollapsed((prev) => !prev)
    setClusterOverrides(new Set())
  }, [])

  useHotkey('mod+z', () => {
    const snapshot = popClusterUndo()
    if (!snapshot) return
    const current = detectionsStore.get() || {}

    if (snapshot.kind === 'cluster-move') {
      const { prevClusterIds, leafGroupIds } = snapshot
      const updated = { ...current }
      for (const [id, clusterId] of Object.entries(prevClusterIds)) {
        if (updated[id]) updated[id] = { ...updated[id], clusterId }
      }
      detectionsStore.set(updated)
      for (const lgId of leafGroupIds) triggerClusterOverridesSave(lgId)
    } else if (snapshot.kind === 'identification') {
      const { prevDetections, leafGroupIds } = snapshot
      const updated = { ...current, ...prevDetections }
      detectionsStore.set(updated)
      for (const lgId of leafGroupIds) scheduleSaveForLeafGroup(lgId)
    }
  }, [])

  if (!night) return <p className='text-sm text-neutral-500'>Session not found</p>

  return (
    <Row className='w-full h-full overflow-hidden gap-x-4'>
      <LeafGroupLeftPanel
        leafGroupId={leafGroupId}
        hasMachineIdentification={hasMachineIdentification}
        unassignedCount={unassignedCount}
        taxonomyAuto={taxonomyAuto}
        taxonomyUser={taxonomyUser}
        totalPatches={totalPatches}
        totalDetections={totalDetections}
        totalIdentified={totalIdentified}
        sizeThreshold={clampedSizeThreshold}
        sizeThresholdMax={sizeThresholdMax}
        warnings={leafGroupWarnings}
        groupByTaxon={groupByTaxon}
        clusteredFirst={clusteredFirst}
        groupByClusters={groupByClusters}
        sortBySize={sortBySize}
        sortByBlur={sortByBlur}
        blurLimit={blurLimit}
        hasBlurData={hasBlurData}
        reversed={reversed}
        clustersCollapsed={clustersCollapsed}
        onSizeThresholdChange={(value) => setSizeThreshold(clampSizeThreshold({ value, max: sizeThresholdMax }))}
        onGroupByTaxonChange={setGroupByTaxon}
        onClusteredFirstChange={setClusteredFirst}
        onGroupByClustersChange={setGroupByClusters}
        onSortBySizeChange={(v) => {
          setSortBySize(v)
          if (v) setSortByBlur(false) // one leaf sort at a time
        }}
        onSortByBlurChange={(v) => {
          setSortByBlur(v)
          if (v) setSortBySize(false)
        }}
        onBlurLimitChange={setBlurLimit}
        onReversedChange={setReversed}
        onClustersCollapsedChange={(v) => { setClustersCollapsed(v); setClusterOverrides(new Set()) }}
        availableDetectorIds={availableDetectorIds.length > 1 ? [NEWEST_RUN_PER_NIGHT, ...availableDetectorIds] : undefined}
        selectedDetectorId={selectedDetectorId}
        shownCountByNight={shownCountByNight}
        onDetectorChange={onDetectorChange}
        errorCount={visibleErrorCount}
        nonTargetCategories={nonTargetCategories}
        nightParts={nightPartOptions.length > 1 ? nightPartOptions : undefined}
        nightPartsTotal={list.length}
        selectedNightPart={nightPartChoice === 'all' ? 'all' : Math.min(nightPartChoice, Math.max(0, nightPartOptions.length - 1))}
        onNightPartChange={(choice) => {
          clearPatchSelection()
          setNightPartChoice(choice)
        }}
        availableBotAlgorithms={availableBotAlgorithms.length > 0 ? availableBotAlgorithms : undefined}
        selectedBotAlgorithm={selectedBotAlgorithm}
        onBotAlgorithmChange={onBotAlgorithmChange}
        tagCounts={tagCounts}
        taggedCount={taggedCount}
        selectedTags={selectedTags}
        onSelectTags={setSelectedTags}
        selectedTaxon={selectedTaxon as any}
        selectedBucket={selectedBucket}
        onSelectTaxon={({ taxon, bucket }) => {
          setSelectedTaxon(taxon as any)
          setSelectedBucket(bucket)
          navigateToTaxonSelection({ router, routeContext, taxon, bucket, singleLeafDataset })
        }}
        className='w-[300px] overflow-y-auto'
      />
      <div className='relative flex-1 min-h-0 overflow-hidden'>
        <PatchGrid
          patches={filtered}
          leafGroupId={leafGroupId}
          viewKey={activeNightPart ? `part:${activeNightPart.index}` : 'all'}
          className='h-full'
          onOpenPatchDetail={onOpenPatchDetail}
          selectedTaxon={selectedTaxon as any}
          selectedBucket={selectedBucket}
          groupByTaxon={groupByTaxon}
          clusteredFirst={clusteredFirst}
          groupByClusters={groupByClusters}
          sortBySize={sortBySize}
          sortByBlur={sortByBlur && hasBlurData}
          reversed={reversed}
          hasMachineIdentification={hasMachineIdentification}
          collapsedClusterSet={collapsedClusterSet.size > 0 ? collapsedClusterSet : undefined}
          onClusterCollapseToggle={onClusterCollapseToggle}
        />
        <SelectionBar
          selectedCount={selectedCount}
          onIdentify={onIdentify}
          onAccept={onAccept}
          onMarkError={onMarkError}
          onTag={() => setTagDialogOpen(true)}
          needsAttentionCount={selectedNeedingAttention}
          onMarkChecked={onMarkChecked}
          onUnselect={onUnselect}
          onSelectAll={onSelectAll}
          onResetToAuto={onResetToAuto}
          onUncluster={hasSelectedInCluster ? onRemoveSelectedFromCluster : undefined}
          onSplitCluster={hasMultipleSelectedInSameCluster ? onSplitSelectedCluster : undefined}
        />
      </div>
      <IdentifyDialog
        open={identifyOpen}
        onOpenChange={setIdentifyOpen}
        onSubmit={onSubmitLabel}
        datasetId={night?.datasetId}
        detectionIds={selectedDetectionIds}
      />
      <TagDialog open={tagDialogOpen} onOpenChange={setTagDialogOpen} patchIds={selectedDetectionIds} />
      <PatchDetailDialog open={detailOpen} onOpenChange={setDetailOpen} patchId={detailPatchId} />
    </Row>
  )
}

type TaxonomyNode = {
  rank: TaxonRank
  name: string
  count: number
  children?: TaxonomyNode[]
  isMorpho?: boolean
}

const UNASSIGNED_LABEL = 'Unassigned'

function buildTaxonomyTreeForLeafGroup(params: { detections: Record<string, any>; leafGroupIds: Set<string>; bucket: 'auto' | 'user' }) {
  const { detections, leafGroupIds, bucket } = params
  const onlyUser = bucket === 'user'
  const roots: TaxonomyNode[] = []
  function ensureChild(nodes: TaxonomyNode[], rank: TaxonomyNode['rank'], name: string, isMorphoSpecies?: boolean): TaxonomyNode {
    let node = nodes.find((n) => n.rank === rank && n.name === name)
    if (!node) {
      node = { rank, name, count: 0, children: [] }
      nodes.push(node)
    }
    node.count++
    if (rank === 'species' && isMorphoSpecies) node.isMorpho = true
    return node
  }
  for (const d of Object.values(detections ?? {})) {
    if (!leafGroupIds.has((d as any)?.leafGroupId)) continue
    const detectedBy = (d as any)?.detectedBy === 'user' ? 'user' : 'auto'
    if ((onlyUser && detectedBy !== 'user') || (!onlyUser && detectedBy !== 'auto')) continue
    // Skip Non-Target items from taxonomy tree; they are shown as a separate "Non-Target" row
    if (onlyUser && (d as any)?.isError) continue
    const klass = (d as any)?.taxon?.class as string | undefined
    const order = (d as any)?.taxon?.order as string | undefined
    const family = (d as any)?.taxon?.family as string | undefined
    const genus = (d as any)?.taxon?.genus as string | undefined
    const species = (d as any)?.taxon?.species as string | undefined
    const morphospecies = (d as any)?.morphospecies as string | undefined
    const hasSpecies = !!species || !!morphospecies
    const speciesName = morphospecies || species
    const hasGenus = !!genus
    const hasFamily = !!family
    const hasOrder = !!order
    const hasAnyLowerThanClass = hasOrder || hasFamily || hasGenus || hasSpecies
    const path: Array<{ rank: TaxonomyNode['rank']; name: string }> = []
    if (onlyUser) {
      // Identified: include class when present; use placeholders for lower ranks when deeper info exists
      if (klass) path.push({ rank: 'class', name: klass })
      const orderName = hasAnyLowerThanClass ? order || UNASSIGNED_LABEL : undefined
      const familyName = hasFamily || hasGenus || hasSpecies ? family || UNASSIGNED_LABEL : undefined
      const genusName = hasGenus || hasSpecies ? genus || UNASSIGNED_LABEL : undefined
      if (orderName) path.push({ rank: 'order', name: orderName })
      if (familyName) path.push({ rank: 'family', name: familyName })
      if (genusName) path.push({ rank: 'genus', name: genusName })
      if (hasSpecies && speciesName) path.push({ rank: 'species', name: speciesName })
    } else {
      // Auto: include only known ranks without placeholders
      if (klass) path.push({ rank: 'class', name: klass })
      if (order) path.push({ rank: 'order', name: order })
      if (family) path.push({ rank: 'family', name: family })
      if (genus) path.push({ rank: 'genus', name: genus })
      if (speciesName) path.push({ rank: 'species', name: speciesName })
    }
    // An identification above class (Animalia, Arthropoda) gets a row at its own rank.
    if (path.length === 0) {
      const higher = identifiedAboveClass(d as DetectionEntity)
      if (higher) path.push(higher)
    }
    if (path.length === 0) continue
    let currentLevel = roots
    for (const seg of path) {
      const node = ensureChild(
        currentLevel,
        seg.rank,
        seg.name,
        seg.rank === 'species' ? typeof (d as any)?.morphospecies === 'string' && !!(d as any)?.morphospecies : undefined,
      )
      if (!node.children) node.children = []
      currentLevel = node.children
    }
  }
  function sortTree(nodes: TaxonomyNode[]) {
    nodes.sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
    for (const n of nodes) sortTree(n.children || [])
  }
  sortTree(roots)
  return roots
}

function filterPatchesByTaxon(params: {
  patches: PatchEntity[]
  detections: Record<string, DetectionEntity>
  selectedTaxon: TaxonSelection
  selectedBucket?: 'auto' | 'user'
}) {
  const { patches, detections, selectedTaxon, selectedBucket } = params
  // Non-Target (`ERROR`) or one of its categories (`ERROR/Error/Blur`) under Human reviewed.
  const nonTargetPath = selectedBucket === 'user' ? nonTargetSelectionPath(selectedTaxon) : undefined
  if (nonTargetPath) {
    return patches.filter((p) => {
      const det = detections?.[p.id]
      return det?.isError === true && det.detectedBy === 'user' && isInNonTargetCategory(det.label, nonTargetPath)
    })
  }
  if (!selectedTaxon && selectedBucket) {
    const result = patches.filter((p) => {
      const det = detections?.[p.id]
      const detectedBy = det?.detectedBy === 'user' ? 'user' : 'auto'
      return detectedBy === selectedBucket
    })
    return result
  }
  if (!selectedTaxon) return patches
  const result = patches.filter((p) => {
    const det = detections?.[p.id]
    const tax = det?.taxon
    const morphospecies = det?.morphospecies
    // Use same logic as getLabelForMorphoKey: prefer taxon.species, fallback to morphospecies
    const speciesName = tax?.species || morphospecies
    let matches = false
    if (selectedTaxon?.rank === 'kingdom' || selectedTaxon?.rank === 'phylum') {
      // The row counts identifications that stop at this rank, so it shows just those.
      const higher = det ? identifiedAboveClass(det) : undefined
      matches = higher?.rank === selectedTaxon.rank && higher.name === selectedTaxon.name
    } else if (selectedTaxon?.rank === 'class') matches = tax?.class === selectedTaxon?.name
    else if (selectedTaxon?.rank === 'order') matches = tax?.order === selectedTaxon?.name
    else if (selectedTaxon?.rank === 'family') matches = tax?.family === selectedTaxon?.name
    else if (selectedTaxon?.rank === 'genus') matches = tax?.genus === selectedTaxon?.name
    else if (selectedTaxon?.rank === 'species') {
      matches = matchesSpeciesName({ taxon: tax, morphospecies, searchName: selectedTaxon.name })
    }
    if (!matches) return false
    if (!selectedBucket) return true
    const detectedBy = det?.detectedBy === 'user' ? 'user' : 'auto'
    return detectedBy === selectedBucket
  })
  return result
}

function filterPatches(params: {
  patches: PatchEntity[]
  detections: Record<string, DetectionEntity>
  selectedTaxon: TaxonSelection
  selectedBucket?: 'auto' | 'user'
  sizeThreshold: number
  /** Hide patches blurrier than this (0-100); 100 = no limit. Unscored patches always show. */
  blurLimit?: number
}) {
  const { patches, detections, selectedTaxon, selectedBucket, sizeThreshold, blurLimit = 100 } = params
  let result = filterPatchesByTaxon({ patches, detections, selectedTaxon, selectedBucket })

  if (sizeThreshold > 0) {
    result = result.filter((patch) => {
      const detection = detections?.[patch.id]
      const longestDimension = computeDetectionLongestDimension({ detection })
      return longestDimension >= sizeThreshold
    })
  }
  if (blurLimit < 100) {
    result = result.filter((patch) => typeof patch.blurScore !== 'number' || patch.blurScore <= blurLimit)
  }
  return result
}

function getMaxDetectionLongestDimension(params: { patches: PatchEntity[]; detections: Record<string, DetectionEntity> }) {
  const { patches, detections } = params
  let maxLongestDimension = 0

  for (const patch of patches) {
    const detection = detections?.[patch.id]
    const longestDimension = computeDetectionLongestDimension({ detection })
    if (longestDimension > maxLongestDimension) maxLongestDimension = longestDimension
  }

  const result = Math.ceil(maxLongestDimension)
  return result
}

function clampSizeThreshold(params: { value: number; max: number }) {
  const { value, max } = params
  const result = Math.max(0, Math.min(value, max))
  return result
}

function expandLeftPanelPathForSelection(params: {
  selectedBucket?: 'auto' | 'user'
  selectedTaxon?: TaxonSelection
  leafGroupIds: Set<string>
  detections: Record<string, DetectionEntity>
}) {
  const { selectedBucket, selectedTaxon, leafGroupIds, detections } = params
  if (!selectedBucket || !selectedTaxon) return
  if (selectedTaxon.rank === 'class' || selectedTaxon.rank === 'kingdom' || selectedTaxon.rank === 'phylum') return

  let match: DetectionEntity | undefined
  for (const d of Object.values(detections || {})) {
    const det = d as DetectionEntity
    if (!leafGroupIds.has((det as any)?.leafGroupId)) continue
    const detectedBy = det?.detectedBy === 'user' ? 'user' : 'auto'
    if (selectedBucket && detectedBy !== selectedBucket) continue
    const t = det?.taxon
    if (!t) continue
    const name = selectedTaxon?.name
    let ok = false
    if (selectedTaxon.rank === 'order') ok = t?.order === name
    else if (selectedTaxon.rank === 'family') ok = t?.family === name
    else if (selectedTaxon.rank === 'genus') ok = t?.genus === name
    else if (selectedTaxon.rank === 'species') ok = t?.species === name
    if (ok) {
      match = det
      break
    }
  }
  if (!match) return

  const t = match?.taxon || ({} as any)
  const keys: string[] = []

  if (selectedTaxon.rank === 'order') {
    const orderName = t?.order
    if (orderName) keys.push(makeKey({ bucket: selectedBucket, rank: 'order', path: orderName }))
  } else if (selectedTaxon.rank === 'family') {
    const orderName = selectedBucket === 'user' ? t?.order || UNASSIGNED_LABEL : t?.order
    const familyName = t?.family
    if (orderName) keys.push(makeKey({ bucket: selectedBucket, rank: 'order', path: orderName }))
    if (orderName && familyName) keys.push(makeKey({ bucket: selectedBucket, rank: 'family', path: `${orderName}/${familyName}` }))
  } else if (selectedTaxon.rank === 'genus') {
    const orderName = selectedBucket === 'user' ? t?.order || UNASSIGNED_LABEL : t?.order
    const familyName = selectedBucket === 'user' ? t?.family || UNASSIGNED_LABEL : t?.family
    const genusName = t?.genus
    if (orderName) keys.push(makeKey({ bucket: selectedBucket, rank: 'order', path: orderName }))
    if (orderName && familyName) keys.push(makeKey({ bucket: selectedBucket, rank: 'family', path: `${orderName}/${familyName}` }))
    if (genusName) {
      // Build the collapse key to match GenusNode: order/family/genus when all present,
      // order/genus when family absent, or just genus when both are absent (StandaloneGenusNode).
      const genusPath =
        orderName && familyName
          ? `${orderName}/${familyName}/${genusName}`
          : orderName
            ? `${orderName}/${genusName}`
            : genusName
      keys.push(makeKey({ bucket: selectedBucket, rank: 'genus', path: genusPath }))
    }
  } else if (selectedTaxon.rank === 'species') {
    const orderName = selectedBucket === 'user' ? t?.order || UNASSIGNED_LABEL : t?.order
    const familyName = selectedBucket === 'user' ? t?.family || UNASSIGNED_LABEL : t?.family
    const genusName = selectedBucket === 'user' ? t?.genus || UNASSIGNED_LABEL : t?.genus
    if (orderName) keys.push(makeKey({ bucket: selectedBucket, rank: 'order', path: orderName }))
    if (orderName && familyName) keys.push(makeKey({ bucket: selectedBucket, rank: 'family', path: `${orderName}/${familyName}` }))
    if (genusName) {
      const genusPath =
        orderName && familyName
          ? `${orderName}/${familyName}/${genusName}`
          : orderName
            ? `${orderName}/${genusName}`
            : genusName
      keys.push(makeKey({ bucket: selectedBucket, rank: 'genus', path: genusPath }))
    }
  }

  if (keys.length) expandMany(keys)
}

function parseBucketFromSearch(params: {
  search?: { bucket?: 'auto' | 'user'; rank?: string; name?: string }
}): 'auto' | 'user' | undefined {
  const { search } = params
  return search?.bucket === 'user' || search?.bucket === 'auto' ? search.bucket : undefined
}

const TAXON_RANKS: readonly TaxonRank[] = ['kingdom', 'phylum', 'class', 'order', 'family', 'genus', 'species']

function parseTaxonFromSearch(params: { search?: { bucket?: 'auto' | 'user'; rank?: string; name?: string } }): {
  validRank: TaxonRank | undefined
  name: string
} {
  const { search } = params
  const rank = search?.rank
  const name = (search?.name ?? '').trim()
  const validRank = TAXON_RANKS.includes(rank as TaxonRank) ? (rank as TaxonRank) : undefined
  return { validRank, name }
}

function navigateToTaxonSelection(params: {
  router: ReturnType<typeof useRouter>
  routeContext: {
    folderName?: string | null
    projectId: string
    deploymentId: string
    leafGroupId: string
    nightName: string
  }
  taxon?: TaxonSelection
  bucket: 'auto' | 'user'
  singleLeafDataset?: boolean
}) {
  const { router, routeContext, taxon, bucket, singleLeafDataset } = params
  const search: { bucket?: 'auto' | 'user'; rank?: TaxonRank; name?: string } = {
    bucket,
  }

  if (taxon) {
    search.rank = taxon.rank
    search.name = taxon.name
  }

  const link = buildLeafGroupLinkParams({
    folderName: routeContext.folderName,
    projectId: routeContext.projectId,
    deploymentId: routeContext.deploymentId,
    night: { id: routeContext.leafGroupId, name: routeContext.nightName },
    singleLeafDataset,
  })

  router.navigate({
    to: link.to,
    params: link.params,
    search,
  })
}

function computeLeafGroupWarnings(params: {
  photos: Record<string, any>
  detections: Record<string, DetectionEntity>
  patches: Record<string, PatchEntity>
  leafGroupId: string
}) {
  const { photos, detections, patches, leafGroupId } = params
  let jsonWithoutPhotoCount = 0
  let missingPatchImageCount = 0

  for (const photo of Object.values(photos ?? {})) {
    if ((photo as any)?.leafGroupId !== leafGroupId) continue
    const hasJson = !!(photo as any)?.botDetectionFile
    const hasImage = !!(photo as any)?.imageFile
    if (hasJson && !hasImage) jsonWithoutPhotoCount++
  }

  for (const detection of Object.values(detections ?? {})) {
    if ((detection as any)?.leafGroupId !== leafGroupId) continue
    const patchId = (detection as any)?.patchId
    const patch = patches?.[patchId]
    const hasPatchImage = !!patch?.imageFile
    if (!hasPatchImage) missingPatchImageCount++
  }

  return { jsonWithoutPhotoCount, missingPatchImageCount }
}

function matchesSpeciesName(params: { taxon?: { species?: string }; morphospecies?: string; searchName: string }) {
  const { taxon, morphospecies, searchName } = params
  if (taxon?.species && taxon.species === searchName) return true
  if (morphospecies && normalizeMorphoKey(morphospecies) === normalizeMorphoKey(searchName)) return true
  return false
}

function buildDefaultFallbackSnapshot(params: {
  detections: Record<string, DetectionEntity>
  leafGroupId: string
}) {
  const { detections, leafGroupId } = params
  let hasUserDetections = false
  let hasUserInsecta = false

  // Recomputed after every detection change. The fallback only applies when
  // the night has *no* auto detections, so stop at the first one found — and
  // iterate with for…in so nothing proportional to the store is allocated.
  // The user-side answers are only read when no auto detection exists, in
  // which case the scan runs to completion and they're exact.
  for (const id in detections ?? {}) {
    const detection = detections[id]
    if (detection?.leafGroupId !== leafGroupId) continue
    if (detection?.detectedBy !== 'user') return { hasAutoDetections: true, hasUserDetections, hasUserInsecta }
    hasUserDetections = true
    if (detection?.taxon?.class === 'Insecta') hasUserInsecta = true
  }

  return { hasAutoDetections: false, hasUserDetections, hasUserInsecta }
}

const notifiedNightSplits = new Set<string>()

/** One toast per night (per session) explaining why the night is in parts. */
function notifyNightSplitOnce(params: { key: string; total: number; parts: number }) {
  const { key, total, parts } = params
  if (notifiedNightSplits.has(key)) return
  notifiedNightSplits.add(key)
  toast.info(`Large session: ${total.toLocaleString()} patches`, {
    description: `Showing it in ${parts} parts by capture time so Classify stays responsive. Switch parts in the left panel.`,
    duration: 8000,
  })
}
