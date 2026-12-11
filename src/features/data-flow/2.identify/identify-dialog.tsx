import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Command, CommandDialog, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '~/components/ui/command'
import { projectSpeciesSelectionStore } from '~/stores/species/project-species-list'
import { searchSpecies } from './species-search'
import { TaxonRecord, speciesListsLoadingStore } from './species-list.store'

import { useStore } from '@nanostores/react'
import { DialogTitle } from '@radix-ui/react-dialog'
import { TaxonRankBadge, TaxonRankLetterBadge } from '~/components/taxon-rank-badge'
import { detectionsStore, type DetectionEntity } from '~/stores/entities/detections'
import { leafGroupsStore } from '~/stores/entities/leaf-groups'
import { isDetectionInDataset } from '~/features/mothbox-next/dataset-scope'
import { Column } from '~/styles'
import { deriveTaxonNameFromDetection } from '~/models/taxonomy/extract'
import { openGlobalDialog } from '~/components/dialogs/global-dialog'
import { TaxonKeyDialogContent } from './taxon-key-dialog'
import { useConfirmDialog } from '~/components/dialogs/ConfirmDialog'
import { detectMissingRanks } from '~/models/taxonomy/rank'
import { withKnownOrderLineage } from '~/models/taxonomy/known-lineage'
import { TaxonomyGapFillDialogContent } from './taxonomy-gap-fill-dialog'
import { CenteredLoader } from '~/components/atomic/CenteredLoader'
import { matchDefaultTaxa } from './default-taxa'
import { referenceMorphospeciesStore } from '~/features/catalogues/morphospecies/reference-morphospecies'
import { ReferenceCoverThumb } from '~/features/catalogues/morphospecies/reference-cover-thumb'
import {
  addNonTargetCategory,
  matchNonTargetQuery,
  nonTargetCategoriesInUse,
  nonTargetCategoriesStore,
  uniqueKeys,
} from './non-target-categories'
import { BUILT_IN_NON_TARGET_CATEGORIES, NON_TARGET, formatNonTargetPath, nonTargetLabel } from '~/models/non-target'

const MAX_SPECIES_UI_RESULTS = 50

export type IdentifyDialogProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  onSubmit: (label: string, taxon?: TaxonRecord) => void
  /** Manifest dataset_id for species list and recents scope */
  datasetId?: string
  detectionIds?: string[]
}

export function IdentifyDialog(props: IdentifyDialogProps) {
  const { open, onOpenChange, onSubmit, datasetId, detectionIds } = props

  const [query, setQuery] = useState('')
  const selection = useStore(projectSpeciesSelectionStore)
  const detections = useStore(detectionsStore)
  const storedNonTargetCategories = useStore(nonTargetCategoriesStore)
  const leafGroups = useStore(leafGroupsStore)
  const referenceMorphospecies = useStore(referenceMorphospeciesStore)
  const isSpeciesLoading = useStore(speciesListsLoadingStore)
  const listRef = useRef<HTMLDivElement>(null)
  const { setConfirmDialog } = useConfirmDialog()

  useEffect(() => {
    if (open) setQuery('')
  }, [open])

  useLayoutEffect(() => {
    if (listRef.current) {
      listRef.current.scrollTop = 0
    }
  }, [query])

  useEffect(() => {
    if (!listRef.current) return

    // Double-check scroll position after React has finished rendering
    // This catches any cmdk internal scrolling that happens after layout
    const timeoutId = setTimeout(() => {
      if (listRef.current && listRef.current.scrollTop !== 0) {
        listRef.current.scrollTop = 0
      }
    }, 0)

    return () => clearTimeout(timeoutId)
  }, [query])

  const speciesOptions = useMemo(() => {
    const res = getSpeciesOptions({ selection, datasetId, query })
    return res
  }, [selection, datasetId, query])

  const speciesOptionsLimited = useMemo(() => {
    const list = speciesOptions || []
    const limited = limitOptions(list)
    return limited
  }, [speciesOptions])

  // Both option lists scan every detection. The dialog stays mounted while
  // closed (night view, catalogs), so only build them while it's open instead
  // of after every accept/label.
  const recentOptions = useMemo(() => {
    if (!open) return []
    return getRecentOptions({ detections, datasetId, leafGroups })
  }, [open, detections, datasetId, leafGroups])

  const filteredRecentOptions = useMemo(() => {
    const q = (query ?? '').trim().toLowerCase()
    if (!q) return recentOptions
    return (recentOptions || []).filter((r) => (r?.label || '').toLowerCase().includes(q))
  }, [recentOptions, query])

  const morphoOptions = useMemo(() => {
    if (!open) return []
    return getMorphoOptions({ detections, datasetId, leafGroups, query, reference: referenceMorphospecies })
  }, [open, detections, datasetId, leafGroups, query, referenceMorphospecies])

  const morphoOptionsLimited = useMemo(() => {
    return limitOptions(morphoOptions || [])
  }, [morphoOptions])

  const standardTaxaMatches = useMemo(() => matchDefaultTaxa(query), [query])

  // Built-in, saved, and already-used Non-Target categories ("Error", "Error/Blur", "Plantae").
  const nonTargetCategories = useMemo(() => {
    if (!open) return storedNonTargetCategories
    return uniqueKeys([...storedNonTargetCategories, ...nonTargetCategoriesInUse(Object.values(detections || {}))])
  }, [open, storedNonTargetCategories, detections])

  const nonTargetUi = useMemo(
    () => matchNonTargetQuery({ query, categories: nonTargetCategories }),
    [query, nonTargetCategories],
  )

  function submitSelection(label: string, taxon?: TaxonRecord) {
    const value = (label ?? '').trim()
    if (!value) return
    logIdentificationResult({ detectionIds, label: value, taxon })
    onSubmit(value, taxon)
    onOpenChange(false)
  }

  function handleSelectRecentTaxon(t: TaxonRecord) {
    if (!t) return
    const label = deriveLabelFromTaxon(t)
    if (!label) return

    submitSelection(label, t)
  }

  function handleSelectTaxon(t: TaxonRecord) {
    if (!t) return
    const label = deriveLabelFromTaxon(t)
    if (!label) return

    const missingRanks = detectMissingRanks(t)
    if (missingRanks.length > 0) {
      const existingTaxon = getExistingTaxonFromDetections({ detectionIds, detections })
      onOpenChange(false)
      openTaxonomyGapFillDialog({
        taxon: t,
        missingRanks,
        existingTaxon,
        onSubmit: (filledTaxon) => {
          const filledLabel = deriveLabelFromTaxon(filledTaxon)
          logIdentificationResult({ detectionIds, label: filledLabel, taxon: filledTaxon })
          onSubmit(filledLabel, filledTaxon)
        },
        onSkip: () => {
          logIdentificationResult({ detectionIds, label, taxon: t })
          onSubmit(label, t)
        },
      })
      return
    }

    logIdentificationResult({ detectionIds, label, taxon: t })
    onSubmit(label, t)
    onOpenChange(false)
  }

  function handleSubmitFreeText() {
    const value = query.trim()
    if (!value) return
    submitSelection(value)
  }

  function finalizeTaxonIdentification(partialTaxon: TaxonRecord, taxonID: string | number | undefined) {
    const completeTaxon: TaxonRecord = {
      ...partialTaxon,
      ...(taxonID !== undefined && { taxonID }),
    }
    handleSelectTaxon(completeTaxon)
  }

  function handleSubmitRank(params: { rank: 'class' | 'order' | 'genus' | 'family' | 'species' }) {
    const { rank } = params
    const value = (query ?? '').trim()
    if (!value) return

    // A typed well-known order (e.g. "Araneae") gets its real class, so it can't
    // inherit the class of whatever the detection was before.
    const partialTaxon: TaxonRecord = withKnownOrderLineage({
      scientificName: value,
      taxonRank: rank,
      ...(rank === 'class' && { class: value }),
      ...(rank === 'order' && { order: value }),
      ...(rank === 'genus' && { genus: value }),
      ...(rank === 'family' && { family: value }),
      ...(rank === 'species' && { species: value }),
    })

    openTaxonKeyDialog({ partialTaxon, onConfirm: (taxonID) => finalizeTaxonIdentification(partialTaxon, taxonID) })
  }

  function handleSubmitClass() {
    handleSubmitRank({ rank: 'class' })
  }

  function handleSubmitOrder() {
    handleSubmitRank({ rank: 'order' })
  }

  function handleSubmitGenus() {
    handleSubmitRank({ rank: 'genus' })
  }

  function handleSubmitFamily() {
    handleSubmitRank({ rank: 'family' })
  }

  function submitRankWithParentValidation(params: {
    value: string
    rank: 'tribe' | 'subfamily' | 'suborder'
    requiredParentRank: 'order' | 'family'
    parentRankLabel: string
  }) {
    const { value, rank, requiredParentRank, parentRankLabel } = params

    const hasParent = checkParentRankExists({ detectionIds, detections, requiredRank: requiredParentRank })
    if (!hasParent) {
      showParentRankMissingDialog({ setConfirmDialog, parentRankLabel })
      return
    }

    const partialTaxon: TaxonRecord = { scientificName: value, taxonRank: rank }
    logIdentificationResult({ detectionIds, label: value, taxon: partialTaxon })
    onSubmit(value, partialTaxon)
    onOpenChange(false)
  }

  function handleSubmitTribe() {
    const value = (query ?? '').trim()
    if (!value) return
    submitRankWithParentValidation({
      value,
      rank: 'tribe',
      requiredParentRank: 'family',
      parentRankLabel: 'family',
    })
  }

  function handleSubmitSubfamily() {
    const value = (query ?? '').trim()
    if (!value) return
    submitRankWithParentValidation({
      value,
      rank: 'subfamily',
      requiredParentRank: 'family',
      parentRankLabel: 'family',
    })
  }

  function handleSubmitSuborder() {
    const value = (query ?? '').trim()
    if (!value) return
    submitRankWithParentValidation({
      value,
      rank: 'suborder',
      requiredParentRank: 'order',
      parentRankLabel: 'order',
    })
  }

  function handleSubmitSpecies() {
    handleSubmitRank({ rank: 'species' })
  }

  return (
    <CommandDialog open={open} onOpenChange={onOpenChange} className='max-w-[520px] !p-0'>
      <DialogTitle className='hidden'>Identitfy</DialogTitle>
      {isSpeciesLoading ? (
        <div className='p-40'>
          <CenteredLoader>🌀 Loading taxa lists…</CenteredLoader>
        </div>
      ) : (
        <Command shouldFilter={false}>
          <CommandInput
            placeholder='Type a label (species, genus, family, ...)'
            value={query}
            onValueChange={setQuery as any}
            withSearchIcon
            onKeyDown={(e: any) => {
              // Enter picks the highlighted row (e.g. "Insecta" while typing "inse"). Only
              // with nothing highlighted does it fall back to the typed text — checking the
              // species-list results alone missed standard taxa, recents and morphospecies,
              // and turned half-typed names into new morphospecies.
              const root = (e.currentTarget as HTMLElement | null)?.closest('[cmdk-root]')
              const hasHighlightedRow = !!root?.querySelector('[cmdk-item][aria-selected="true"]')
              if (e.key === 'Enter' && query.trim() && !hasHighlightedRow) {
                e.preventDefault()
                handleSubmitFreeText()
              }
            }}
          ></CommandInput>
          <CommandList ref={listRef}>
            <CommandEmpty>No matches. Press Enter to use your text.</CommandEmpty>

            {nonTargetUi.show ? (
              <CommandGroup heading='Non-Target'>
                <NonTargetItem itemKey='non-target-generic' path={[]} onSelect={submitSelection} />
                {nonTargetUi.matches.map((key) => (
                  <NonTargetItem key={'non-target-' + key} itemKey={'non-target-' + key} path={key.split('/')} onSelect={submitSelection} />
                ))}
                {nonTargetUi.novelPath ? (
                  <CommandItem
                    key='non-target-new'
                    onSelect={() => {
                      const path = nonTargetUi.novelPath!
                      void addNonTargetCategory(path)
                      submitSelection(nonTargetLabel(path))
                    }}
                  >
                    <span className='text-13 text-red-700'>
                      Add Non-Target category: “{formatNonTargetPath(nonTargetUi.novelPath)}”
                    </span>
                  </CommandItem>
                ) : null}
              </CommandGroup>
            ) : null}

            {standardTaxaMatches.length > 0 ? (
              <CommandGroup heading='Standard taxa'>
                {standardTaxaMatches.map((t) => (
                  <SpeciesOptionRow
                    key={'std:' + t.scientificName}
                    label={getDisplayLabelForTaxon(t)}
                    taxon={t}
                    onSelect={() => handleSelectTaxon(t)}
                    itemClassName='row gap-x-8 !py-8'
                  />
                ))}
              </CommandGroup>
            ) : null}

            {(!query.trim() && recentOptions.length > 0) || (query.trim() && filteredRecentOptions.length > 0) ? (
              <CommandGroup heading='Recent'>
                {(query.trim() ? filteredRecentOptions : recentOptions).map((r) => (
                  <SpeciesOptionRow
                    key={r.label}
                    label={r.label}
                    taxon={r.taxon}
                    isMorphospecies={r.isMorphospecies}
                    onSelect={() => {
                      if (r.isMorphospecies) {
                        submitSelection(r.label, r.taxon)
                      } else if (r.taxon) {
                        handleSelectRecentTaxon(r.taxon)
                      } else {
                        submitSelection(r.label)
                      }
                    }}
                    subtitleClassName='text-11 text-neutral-500 flex items-center gap-4'
                  />
                ))}
              </CommandGroup>
            ) : null}

            {morphoOptionsLimited?.length ? (
              <CommandGroup heading='Morphospecies'>
                {morphoOptionsLimited.map((r) => (
                  <SpeciesOptionRow
                    key={'morpho:' + r.label}
                    label={r.label}
                    taxon={r.taxon}
                    coverImage={r.coverImage}
                    onSelect={() => submitSelection(r.label, r.taxon)}
                    itemClassName='row gap-x-8 !py-8'
                  />
                ))}
              </CommandGroup>
            ) : null}

            {speciesOptionsLimited?.length ? (
              <CommandGroup heading='Species'>
                {speciesOptionsLimited.map((t) => (
                  <SpeciesOptionRow
                    key={(t.taxonID as any) ?? t.scientificName}
                    label={getDisplayLabelForTaxon(t)}
                    taxon={t}
                    onSelect={() => handleSelectTaxon(t)}
                    itemClassName='row gap-x-8 !py-8'
                  />
                ))}
              </CommandGroup>
            ) : null}

            {query && (
              <CommandGroup>
                <CommandItem key='morphospecies' onSelect={() => handleSubmitFreeText()} className='aria-selected:bg-brand/20 '>
                  <span className={`${rankToTextClass('morphospecies')} font-medium flex items-center gap-8`}>
                    <TaxonRankLetterBadge rank='morphospecies' size='xsm' />
                    Add morpho species: "{query}"
                  </span>
                </CommandItem>

                <CommandItem key='species' onSelect={() => handleSubmitSpecies()} className='aria-selected:bg-brand/20 '>
                  <span className={`${rankToTextClass('species')} font-medium flex items-center gap-8`}>
                    <TaxonRankLetterBadge rank='species' size='xsm' />
                    Add Species "{query}"
                  </span>
                </CommandItem>

                <CommandItem key='genus' onSelect={() => handleSubmitGenus()} className='aria-selected:bg-brand/20 '>
                  <span className={`${rankToTextClass('genus')} font-medium flex items-center gap-8`}>
                    <TaxonRankLetterBadge rank='genus' size='xsm' />
                    Add Genus "{query}"
                  </span>
                </CommandItem>

                <CommandItem key='tribe' onSelect={() => handleSubmitTribe()} className='aria-selected:bg-brand/20 '>
                  <span className={`${rankToTextClass('tribe')} font-medium flex items-center gap-8`}>
                    <TaxonRankLetterBadge rank='tribe' size='xsm' />
                    Add Tribe "{query}"
                  </span>
                </CommandItem>

                <CommandItem key='subfamily' onSelect={() => handleSubmitSubfamily()} className='aria-selected:bg-brand/20 '>
                  <span className={`${rankToTextClass('subfamily')} font-medium flex items-center gap-8`}>
                    <TaxonRankLetterBadge rank='subfamily' size='xsm' />
                    Add Subfamily "{query}"
                  </span>
                </CommandItem>

                <CommandItem key='family' onSelect={() => handleSubmitFamily()} className='aria-selected:bg-brand/20 '>
                  <span className={`${rankToTextClass('family')} font-medium flex items-center gap-8`}>
                    <TaxonRankLetterBadge rank='family' size='xsm' />
                    Add Family "{query}"
                  </span>
                </CommandItem>

                <CommandItem key='order' onSelect={() => handleSubmitOrder()} className='aria-selected:bg-brand/20 '>
                  <span className={`${rankToTextClass('order')} font-medium flex items-center gap-8`}>
                    <TaxonRankLetterBadge rank='order' size='xsm' />
                    Add Order "{query}"
                  </span>
                </CommandItem>

                <CommandItem key='suborder' onSelect={() => handleSubmitSuborder()} className='aria-selected:bg-brand/20 '>
                  <span className={`${rankToTextClass('suborder')} font-medium flex items-center gap-8`}>
                    <TaxonRankLetterBadge rank='suborder' size='xsm' />
                    Add Suborder "{query}"
                  </span>
                </CommandItem>

                <CommandItem key='class' onSelect={() => handleSubmitClass()} className='aria-selected:bg-brand/20 '>
                  <span className={`${rankToTextClass('class')} font-medium flex items-center gap-8`}>
                    <TaxonRankLetterBadge rank='class' size='xsm' />
                    Add Class "{query}"
                  </span>
                </CommandItem>
              </CommandGroup>
            )}

            {/* Before anything is typed, offer Non-Target and its built-in categories too —
                last in the list, so the first (auto-highlighted) option an Enter would pick
                is never Non-Target. */}
            {!query.trim() ? (
              <CommandGroup heading='Non-Target'>
                <NonTargetItem itemKey='empty-non-target-generic' path={[]} onSelect={submitSelection} />
                {BUILT_IN_NON_TARGET_CATEGORIES.map((category) => (
                  <NonTargetItem
                    key={'empty-non-target-' + category}
                    itemKey={'empty-non-target-' + category}
                    path={[category]}
                    onSelect={submitSelection}
                  />
                ))}
              </CommandGroup>
            ) : null}

            {/* No legacy suggestions rendered */}
          </CommandList>
        </Command>
      )}
    </CommandDialog>
  )
}

type RankLettersInlineProps = {
  taxon?: TaxonRecord
}

function RankLettersInline(props: RankLettersInlineProps) {
  const { taxon } = props

  const ranks: string[] = []

  if (taxon?.genus) ranks.push('genus')
  if (taxon?.family) ranks.push('family')
  if (taxon?.order) ranks.push('order')

  if (!ranks.length) return null

  return (
    <span className='flex items-center gap-4'>
      {ranks.map((r) => (
        <TaxonRankLetterBadge key={r} rank={r} size='xsm' />
      ))}
    </span>
  )
}

type SpeciesOptionRowProps = {
  label: string
  taxon?: TaxonRecord
  /** A sent morphospecies' cover image (package path), shown before the name. */
  coverImage?: string
  isMorphospecies?: boolean
  onSelect: () => void
  itemClassName?: string
  subtitleClassName?: string
}

function SpeciesOptionRow(props: SpeciesOptionRowProps) {
  const { label, taxon, coverImage, isMorphospecies, onSelect, itemClassName, subtitleClassName } = props

  const rankToShow = isMorphospecies ? 'morphospecies' : taxon?.taxonRank

  return (
    <CommandItem onSelect={onSelect} className={itemClassName}>
      {coverImage ? <ReferenceCoverThumb path={coverImage} /> : null}
      <Column className='gap-0 flex-1'>
        <span className='text-14 line-clamp-1'>{label}</span>
        {taxon && (
          <span className={subtitleClassName ?? 'text-11 text-ink-secondary flex items-center gap-4'}>
            <RankLettersInline taxon={taxon} />
            {taxon.vernacularName || [taxon.genus, taxon.family, taxon.order].filter(Boolean).join(' • ')}
          </span>
        )}
      </Column>

      {rankToShow && <TaxonRankBadge rank={rankToShow} />}
    </CommandItem>
  )
}

function getDisplayLabelForTaxon(t: TaxonRecord) {
  const rank = (t?.taxonRank ?? '').toLowerCase()
  if (rank === 'species') return t.species || t.scientificName
  if (rank === 'genus') return t.genus || t.scientificName
  if (rank === 'family') return t.family || t.scientificName
  if (rank === 'order') return t.order || t.scientificName
  if (rank === 'class') return (t as any)?.class || t.scientificName
  if (rank === 'phylum') return t.phylum || t.scientificName
  if (rank === 'kingdom') return t.kingdom || t.scientificName
  return t.scientificName || t.species || t.genus || t.family || t.order || t.phylum || t.kingdom || ''
}

// Helpers (atomic) — keep at bottom

function limitOptions<T>(list: T[]): T[] {
  return list.slice(0, MAX_SPECIES_UI_RESULTS)
}

type OpenTaxonKeyDialogParams = {
  partialTaxon: TaxonRecord
  onConfirm: (taxonID: string | number) => void
}

function openTaxonKeyDialog(params: OpenTaxonKeyDialogParams) {
  const { partialTaxon, onConfirm } = params
  openGlobalDialog({
    component: TaxonKeyDialogContent as any,
    props: {
      taxon: partialTaxon,
      onConfirm,
    },
    align: 'center',
  })
}

type OpenTaxonomyGapFillDialogParams = {
  taxon: TaxonRecord
  missingRanks: Array<{ rank: string; missingName: boolean; missingId: boolean }>
  existingTaxon?: TaxonRecord
  onSubmit: (filledTaxon: TaxonRecord) => void
  onSkip: () => void
}

function openTaxonomyGapFillDialog(params: OpenTaxonomyGapFillDialogParams) {
  const { taxon, missingRanks, existingTaxon, onSubmit, onSkip } = params
  openGlobalDialog({
    component: TaxonomyGapFillDialogContent as any,
    props: {
      taxon,
      missingRanks,
      existingTaxon,
      onSubmit,
      onSkip,
    },
    align: 'center',
  })
}

type GetExistingTaxonFromDetectionsParams = {
  detectionIds?: string[]
  detections?: Record<string, DetectionEntity>
}

function getExistingTaxonFromDetections(params: GetExistingTaxonFromDetectionsParams): TaxonRecord | undefined {
  const { detectionIds, detections } = params
  if (!detectionIds || detectionIds.length === 0) return undefined
  if (!detections) return undefined

  for (const id of detectionIds) {
    const detection = detections[id]
    if (!detection?.taxon) continue
    return detection.taxon
  }

  return undefined
}

type ShowParentRankMissingDialogParams = {
  setConfirmDialog: (dialog: any) => void
  parentRankLabel: string
}

function showParentRankMissingDialog(params: ShowParentRankMissingDialogParams) {
  const { setConfirmDialog, parentRankLabel } = params
  const article = parentRankLabel === 'order' ? 'an' : 'a'
  setConfirmDialog({
    content: `You need to add ${article} ${parentRankLabel} first: OK`,
    confirmText: 'OK',
    onConfirm: () => {},
    closeAfterConfirm: true,
  })
}

type CheckParentRankExistsParams = {
  detectionIds?: string[]
  detections?: Record<string, DetectionEntity>
  requiredRank: 'order' | 'family'
}

function checkParentRankExists(params: CheckParentRankExistsParams) {
  const { detectionIds, detections, requiredRank } = params

  if (!detectionIds || detectionIds.length === 0) return false
  if (!detections) return false

  for (const id of detectionIds) {
    const detection = detections[id]
    if (!detection) continue

    const taxon = detection.taxon
    if (!taxon) continue

    if (requiredRank === 'order' && taxon.order) return true
    if (requiredRank === 'family' && taxon.family) return true
  }

  return false
}

type LogIdentificationResultParams = {
  detectionIds?: string[]
  label?: string
  taxon?: TaxonRecord
}

function logIdentificationResult(params: LogIdentificationResultParams) {
  const { detectionIds, label, taxon } = params
  if (!detectionIds || detectionIds.length === 0) return

  const prevState = detectionsStore.get() || {}
  const prevEntities = detectionIds.map((id) => prevState?.[id]).filter(Boolean) as DetectionEntity[]

  // Use setTimeout to ensure store has been updated after onSubmit callback
  setTimeout(() => {
    const updated = detectionsStore.get() || {}
    const identifiedEntities = detectionIds.map((id) => updated?.[id]).filter(Boolean) as DetectionEntity[]

    if (identifiedEntities.length > 0) {
      console.log('✅ identify: stored entities', {
        count: identifiedEntities.length,
        action: { label, taxon },
        prevEntities: prevEntities.map((e) => e?.taxon),
        identifiedEntities: identifiedEntities.map((e) => e?.taxon),
      })
    }
  }, 0)
}

type GetSpeciesOptionsParams = {
  selection?: Record<string, string>
  datasetId?: string
  query: string
}

function getSpeciesOptions(params: GetSpeciesOptionsParams) {
  const { selection, datasetId, query } = params

  const listId = datasetId ? selection?.[datasetId] : undefined
  if (!listId) {
    return []
  }

  return searchSpecies({ speciesListId: listId, query, limit: 20 })
}

type GetRecentOptionsParams = {
  detections?: Record<string, DetectionEntity>
  datasetId?: string
  leafGroups?: Record<string, { datasetId?: string }>
}

function getRecentOptions(params: GetRecentOptionsParams) {
  const { detections, datasetId, leafGroups } = params

  const all = Object.values(detections ?? {})
    .filter(
      (d: DetectionEntity | undefined) =>
        d?.detectedBy === 'user' &&
        isDetectionInDataset({ detection: d, datasetId: datasetId, leafGroups }) &&
        (!!d?.taxon?.scientificName || !!d?.label || !!d?.morphospecies),
    )
    .sort((a, b) => ((b?.identifiedAt ?? 0) as number) - ((a?.identifiedAt ?? 0) as number))

  const unique: Array<{ label: string; taxon?: TaxonRecord; isMorphospecies?: boolean }> = []
  const seen = new Set<string>()
  for (const d of all) {
    if (!d) continue
    const text = deriveTaxonNameFromDetection({ detection: d }).trim()
    const key = text.toLowerCase()
    if (!key || seen.has(key)) continue
    seen.add(key)
    unique.push({ label: text, taxon: d?.taxon, isMorphospecies: !!d?.morphospecies })
    if (unique.length >= 10) break
  }

  return unique
}

function rankToTextClass(rank?: string | null) {
  const value = (rank ?? '').toString().trim().toLowerCase()
  if (value === 'kingdom') return 'text-ink-primary'
  if (value === 'phylum') return 'text-ink-primary'
  if (value === 'class') return 'text-orange-700'
  if (value === 'order') return 'text-yellow-700'
  if (value === 'suborder') return 'text-yellow-700' // skip gbif keys
  if (value === 'genus') return 'text-teal-700'
  if (value === 'family') return 'text-green-700'
  if (value === 'subfamily') return 'text-green-700' // skip gbif keys
  if (value === 'tribe') return 'text-teal-700' // skip gbif keys
  if (value === 'species') return 'text-blue-700'
  if (value === 'morphospecies') return 'text-indigo-700'
  return 'text-brand'
}

type GetMorphoOptionsParams = {
  detections?: Record<string, DetectionEntity>
  datasetId?: string
  leafGroups?: Record<string, { datasetId?: string }>
  query: string
  /** Morphospecies that came with a collaborator export, offered after the ones used here. */
  reference?: ReadonlyArray<{ name: string; taxon?: TaxonRecord; coverImage?: string }>
}

function getMorphoOptions(params: GetMorphoOptionsParams) {
  const { detections, datasetId, leafGroups, query } = params

  const q = (query ?? '').trim().toLowerCase()
  const map = new Map<string, { label: string; taxon?: TaxonRecord; count: number; last: number }>()

  for (const d of Object.values(detections ?? {})) {
    const det = d as DetectionEntity | undefined
    if (!det) continue
    if (det.detectedBy !== 'user') continue
    if (!isDetectionInDataset({ detection: det, datasetId: datasetId, leafGroups })) continue
    const raw = typeof det.morphospecies === 'string' ? det.morphospecies : ''
    const label = (raw ?? '').trim()
    if (!label) continue
    if (q && !label.toLowerCase().includes(q)) continue
    const key = label.toLowerCase()
    const prev = map.get(key)
    const count = (prev?.count ?? 0) + 1
    const last = Math.max(prev?.last ?? 0, det.identifiedAt ?? 0)
    const taxon = prev?.taxon || det.taxon
    map.set(key, { label, taxon, count, last })
  }

  // A name also sent with the export keeps its cover image, wherever it's from.
  const coverByKey = new Map((params.reference ?? []).map((entry) => [entry.name.trim().toLowerCase(), entry.coverImage]))
  const used = Array.from(map.values())
    .sort((a, b) => b.last - a.last || b.count - a.count || a.label.localeCompare(b.label))
    .map((it) => ({ label: it.label, taxon: it.taxon, coverImage: coverByKey.get(it.label.toLowerCase()) }))
  const fromExport = (params.reference ?? [])
    .filter((entry) => !map.has(entry.name.trim().toLowerCase()) && (!q || entry.name.toLowerCase().includes(q)))
    .map((entry) => ({ label: entry.name, taxon: entry.taxon, coverImage: entry.coverImage }))
  return [...used, ...fromExport]
}

function deriveLabelFromTaxon(t: TaxonRecord): string {
  const preferred = (t?.scientificName ?? '').trim()
  return preferred || getDisplayLabelForTaxon(t)
}


/** One Non-Target choice: plain Non-Target (empty path) or a category below it. */
function NonTargetItem(props: { itemKey: string; path: string[]; onSelect: (label: string) => void }) {
  const { itemKey, path, onSelect } = props
  return (
    <CommandItem key={itemKey} onSelect={() => onSelect(path.length ? nonTargetLabel(path) : NON_TARGET)}>
      <div className='flex items-center justify-between w-full'>
        <span className='text-13 text-red-700'>{path.length ? `Non-Target › ${formatNonTargetPath(path)}` : 'Non-Target'}</span>
        {path.length ? null : <span className='text-11 text-neutral-500'>hotkey E</span>}
      </div>
    </CommandItem>
  )
}
