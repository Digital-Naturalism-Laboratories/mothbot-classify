import { memo, useState } from 'react'
import { useStore } from '@nanostores/react'
import { PatchDownloadContextMenu } from '~/components/atomic/patch-download-context-menu'
import { ContextMenuSeparator, ContextMenuItem } from '~/components/ui/context-menu'
import { detectionStoreById, detectionsStore, assignDetectionsToCluster, removeDetectionsFromCluster, splitDetectionsToNewCluster } from '~/stores/entities/detections'
import { patchStoreById } from '~/stores/entities/patch-selectors'
import { Badge } from '~/components/ui/badge'
import { TaxonRankLetterBadge } from '~/components/taxon-rank-badge'
import {
  selectedPatchIdsStore,
  togglePatchSelection,
  setSelection,
  clearPatchSelection,
  selectedClusterIdStore,
  setSelectedClusterId,
  selectedSubClusterIdStore,
  setSelectedSubClusterId,
  selectionLeafGroupIdStore,
  activeNightIdsStore,
} from '~/stores/ui'
import { leafGroupsStore } from '~/stores/entities/leaf-groups'
import { cn } from '~/utils/cn'
import { useObjectUrl } from '~/utils/use-object-url'
import { makeIndexedFileHandle } from '~/stores/entities/photos'
import { Button } from '~/components/ui/button'
import { ZoomInIcon } from 'lucide-react'
import type { BadgeVariants } from '~/components/ui/badge'
import { getClusterVariant } from '~/utils/colors'
import { MoreVertical } from 'lucide-react'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '~/components/ui/dropdown-menu'
import { setMorphoCover } from '~/features/data-flow/3.persist/covers'
import { normalizeMorphoKey } from '~/models/taxonomy/morphospecies'
import { leafGroupSummariesStore } from '~/stores/entities/night-summaries'
import { Column, Row } from '~/styles'
import { toast } from 'sonner'
import { deriveTaxonNameFromDetection } from '~/models/taxonomy/extract'
import { patchTagsStore } from '~/features/tags/tags-store'
import { TagGlyph } from '~/features/tags/tag-icon'

export type PatchItemProps = {
  id: string
  index?: number
  onOpenDetail?: (id: string) => void
  onImageLoad?: (id: string) => void
  onImageError?: (id: string) => void
  compact?: boolean
  clusterVariant?: BadgeVariants['variant']
  collapsedClusterSize?: number
  isClusterCollapsed?: boolean
  onToggleClusterCollapse?: (topClusterId: number) => void
}

function PatchItemImpl(props: PatchItemProps) {
  const { id, index, compact, collapsedClusterSize, isClusterCollapsed, onToggleClusterCollapse } = props
  const patch = useStore(patchStoreById(id))
  const detection = useStore(detectionStoreById(id))
  const summaries = useStore(leafGroupSummariesStore)
  const detections = useStore(detectionsStore)
  const hoveredTopClusterId = useStore(selectedClusterIdStore)
  const hoveredSubClusterId = useStore(selectedSubClusterIdStore)
  const selected = useStore(selectedPatchIdsStore)
  const activeNightIds = useStore(activeNightIdsStore)
  const tags = useStore(patchTagsStore)[id]
  const leafGroups = useStore(leafGroupsStore)
  const isMultiNight = activeNightIds.size > 1
  const nightName = isMultiNight && patch?.leafGroupId ? (leafGroups[patch.leafGroupId]?.name ?? '') : ''
  const label = detection ? deriveTaxonNameFromDetection({ detection }) || 'Unlabeled' : 'Unlabeled'
  const rank = typeof detection?.morphospecies === 'string' && !!detection?.morphospecies ? 'morphospecies' : detection?.taxon?.taxonRank
  const morphoKeyForDetection = (detection?.morphospecies || '').trim() ? normalizeMorphoKey(detection?.morphospecies || '') : ''
  const isMorphoBySummary = !!(
    patch?.leafGroupId &&
    morphoKeyForDetection &&
    (summaries?.[patch.leafGroupId] as any)?.morphoCounts?.[morphoKeyForDetection]
  )
  const isMorphoEffective = !!((typeof detection?.morphospecies === 'string' && !!detection?.morphospecies) || isMorphoBySummary)
  const clusterId = typeof detection?.clusterId === 'number' ? detection.clusterId : undefined
  const isSelected = selected?.has?.(id)

  const url = useObjectUrl(patch?.imageFile?.file, makeIndexedFileHandle(patch?.imageFile))

  const [controlsPinned, setControlsPinned] = useState(false)

  function onToggle() {
    if (!id) return
    togglePatchSelection({ patchId: id })
  }

  function onClickZoom(e: React.MouseEvent) {
    e.stopPropagation()
    if (!id) return
    const open = props?.onOpenDetail
    if (open) open(id)
  }

  function onSetMorphoCover(e: React.MouseEvent) {
    e.stopPropagation()
    const morphoKey = (typeof detection?.morphospecies === 'string' ? detection?.morphospecies || '' : '').trim()
    if (!morphoKey) return
    if (!patch?.leafGroupId || !patch?.id) return
    void setMorphoCover({ label: morphoKey, leafGroupId: patch.leafGroupId, patchId: patch.id })
    toast.success('Image will be shown as morphospecies cover')
  }

  const clusterVariant: BadgeVariants['variant'] | undefined =
    props?.clusterVariant ?? (typeof clusterId === 'number' ? getClusterVariant(clusterId) : undefined)

  // Cluster operation targets:
  // "remove/split" uses the selection if this patch is in it (same leaf group), else just this patch.
  // "add to cluster" uses the selection from the same leaf group regardless of whether this patch is selected.
  const hasActiveSelection = (selected?.size ?? 0) > 0 && selectionLeafGroupIdStore.get() === patch?.leafGroupId
  const clusterTargetIds =
    selected?.has(id) && hasActiveSelection ? Array.from(selected) : [id]
  const clusterTargetCount = clusterTargetIds.length

  const addToClusterTargetIds = hasActiveSelection ? Array.from(selected!) : [id]
  const addToClusterCount = addToClusterTargetIds.length
  // Non-trivial when there are multiple items OR the single selected item differs from the right-clicked patch
  const canAddToCluster = addToClusterCount > 1 || (hasActiveSelection && !selected?.has(id))

  const topClusterIdOfPatch = typeof clusterId === 'number' && clusterId >= 0 ? Math.trunc(clusterId) : undefined
  // Items among clusterTargetIds that share the same top-level cluster as the right-clicked patch
  const sameClusterTargetIds = topClusterIdOfPatch !== undefined
    ? clusterTargetIds.filter((tid) => {
        const det = detections?.[tid]
        return typeof det?.clusterId === 'number' && det.clusterId >= 0 && Math.trunc(det.clusterId) === topClusterIdOfPatch
      })
    : []
  const canSplit = sameClusterTargetIds.length > 1

  function onAssignToCluster(topClusterId: number) {
    assignDetectionsToCluster({ detectionIds: addToClusterTargetIds, clusterId: topClusterId })
    clearPatchSelection()
  }

  function onRemoveFromCluster() {
    removeDetectionsFromCluster({ detectionIds: clusterTargetIds })
    clearPatchSelection()
  }

  function onSplitToNewCluster() {
    const leafGroupId = patch?.leafGroupId
    if (!leafGroupId) return
    splitDetectionsToNewCluster({ detectionIds: sameClusterTargetIds, leafGroupId })
    clearPatchSelection()
  }

  function onCreateNewCluster() {
    const leafGroupId = patch?.leafGroupId
    if (!leafGroupId) return
    splitDetectionsToNewCluster({ detectionIds: clusterTargetIds, leafGroupId })
    clearPatchSelection()
  }

  function onSelectCluster(e?: React.MouseEvent | React.KeyboardEvent) {
    const leafGroupId = patch?.leafGroupId

    if (typeof clusterId !== 'number') return
    if (!leafGroupId) return

    const all = Object.values(detections || {})

    const topId = Math.trunc(clusterId)

    const ids = all
      .filter((d) => d?.leafGroupId === leafGroupId && typeof d?.clusterId === 'number' && Math.trunc((d as any)?.clusterId as number) === topId)
      .map((d) => (d as any)?.id)
      .filter((x): x is string => typeof x === 'string' && !!x)

    if (ids.length === 0) return

    const append = !!(e as any)?.metaKey || !!(e as any)?.ctrlKey
    const currentNightId = selectionLeafGroupIdStore.get()

    if (append && currentNightId && currentNightId === leafGroupId) {
      const current = new Set(selectedPatchIdsStore.get() ?? new Set<string>())
      for (const pid of ids) current.add(pid)
      setSelection({ leafGroupId, patchIds: Array.from(current) })
      return
    }

    setSelection({ leafGroupId, patchIds: ids })
  }

  function onSelectSubCluster(e?: React.MouseEvent | React.KeyboardEvent) {
    const leafGroupId = patch?.leafGroupId

    if (typeof clusterId !== 'number') return
    if (!leafGroupId) return

    const all = Object.values(detections || {})

    const ids = all
      .filter((d) => d?.leafGroupId === leafGroupId && typeof d?.clusterId === 'number' && d?.clusterId === clusterId)
      .map((d) => (d as any)?.id)
      .filter((x): x is string => typeof x === 'string' && !!x)

    if (ids.length === 0) return

    const append = !!(e as any)?.metaKey || !!(e as any)?.ctrlKey
    const currentNightId = selectionLeafGroupIdStore.get()

    if (append && currentNightId && currentNightId === leafGroupId) {
      const current = new Set(selectedPatchIdsStore.get() ?? new Set<string>())
      for (const pid of ids) current.add(pid)
      setSelection({ leafGroupId, patchIds: Array.from(current) })
      return
    }

    setSelection({ leafGroupId, patchIds: ids })
  }

  return (
    <Column
      className={cn(
        'group w-full select-none relative bg-neutral-100 rounded-md cursor-pointer outline-none',
        isSelected && 'bg-blue-500/20',
      )}
      tabIndex={0}
      data-index={index}
      data-id={id}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') onToggle()
      }}
      onDoubleClick={(e) => {
        e.stopPropagation()
        if (id && props.onOpenDetail) props.onOpenDetail(id)
      }}
      role='button'
      aria-pressed={isSelected}
    >
      {!compact && typeof clusterId === 'number' && (
        <ClusterRow clusterId={clusterId} clusterVariant={clusterVariant} onClickTop={onSelectCluster} onClickSub={onSelectSubCluster} />
      )}

      <Row className={cn('absolute top-8 right-8 z-5 gap-4', controlsPinned ? 'opacity-100' : 'opacity-0 group-hover:opacity-100')}>
        {!compact && (
          <Button
            icon={ZoomInIcon}
            size='icon-sm'
            onMouseDown={(e) => {
              e.stopPropagation()
            }}
            onClick={onClickZoom}
            aria-label='Open details'
          />
        )}

        {!compact && isMorphoEffective && (
          <DropdownMenu onOpenChange={setControlsPinned}>
            <DropdownMenuTrigger asChild>
              <Button size='icon-sm' onMouseDown={(e) => e.stopPropagation()} aria-label='More actions'>
                <MoreVertical size={16} />
              </Button>
            </DropdownMenuTrigger>

            <DropdownMenuContent side='bottom' align='end' className='min-w-[220px] p-4'>
              <DropdownMenuItem onClick={onSetMorphoCover} className='text-13'>
                Use this image as morphospecies cover
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </Row>
      <div
        className={cn(
          'absolute pointer-events-none inset-0 ring-inset rounded-md ring-1 ring-black/5',
          'group-hover:ring-black/20 ',
          (() => {
            const topId = typeof clusterId === 'number' ? Math.trunc(clusterId) : undefined
            const previewByTop = typeof hoveredTopClusterId === 'number' && typeof topId === 'number' && hoveredTopClusterId === topId
            const previewBySub =
              typeof hoveredSubClusterId === 'number' && typeof clusterId === 'number' && hoveredSubClusterId === clusterId
            const preview = (previewByTop || previewBySub) && !isSelected
            return preview ? 'ring-[1.5px] ring-black/40 ring-inset' : ''
          })(),
          isSelected && 'ring-2 group-hover:ring-2 group-hover:ring-blue-400 ring-blue-600',
        )}
      />
      <PatchDownloadContextMenu
        file={patch?.imageFile?.file}
        handle={makeIndexedFileHandle(patch?.imageFile)}
        originalUrl={url}
        originalDownloadName={patch?.name ?? 'patch.jpg'}
        extraItems={
          (() => {
            const isInCluster = typeof clusterId === 'number' && clusterId >= 0
            const showMenu = isInCluster || clusterTargetCount > 1
            if (!showMenu) return null
            return (
              <>
                <ContextMenuSeparator />
                {isInCluster && onToggleClusterCollapse ? (
                  <ContextMenuItem onSelect={() => onToggleClusterCollapse(Math.trunc(clusterId as number))}>
                    {isClusterCollapsed ? `Expand cluster C${Math.trunc(clusterId as number)}` : `Collapse cluster C${Math.trunc(clusterId as number)}`}
                  </ContextMenuItem>
                ) : null}
                {isInCluster && canAddToCluster ? (
                  <ContextMenuItem onSelect={() => onAssignToCluster(Math.trunc(clusterId as number))}>
                    {addToClusterCount > 1
                      ? `Add ${addToClusterCount} selected to C${Math.trunc(clusterId as number)}`
                      : `Add selected to C${Math.trunc(clusterId as number)}`}
                  </ContextMenuItem>
                ) : null}
                {isInCluster && canSplit ? (
                  <ContextMenuItem onSelect={() => onSplitToNewCluster()}>
                    {`Split ${sameClusterTargetIds.length} into new cluster`}
                  </ContextMenuItem>
                ) : null}
                {isInCluster ? (
                  <ContextMenuItem onSelect={() => onRemoveFromCluster()}>
                    {clusterTargetCount > 1 ? `Uncluster ${clusterTargetCount} selected` : 'Remove from cluster'}
                  </ContextMenuItem>
                ) : null}
                {clusterTargetCount > 1 ? (
                  <ContextMenuItem onSelect={() => onCreateNewCluster()}>
                    {`Create new cluster from ${clusterTargetCount} selected`}
                  </ContextMenuItem>
                ) : null}
              </>
            )
          })()
        }
      >
        {url ? (
          <div className='flex-1 relative'>
            <img
              src={url}
              alt={patch?.name ?? 'patch'}
              className='aspect-square w-full object-contain rounded-t-[5px]'
              onDragStart={(e) => e.preventDefault()}
              decoding='async'
              loading='lazy'
              onLoad={() => {
                if (!id) return
                props?.onImageLoad?.(id)
              }}
              onError={() => {
                if (!id) return
                props?.onImageError?.(id)
              }}
            />
            {tags?.length ? <TagBadges tags={tags} /> : null}
            {collapsedClusterSize != null && collapsedClusterSize > 1 && (
              <div className='absolute bottom-4 right-4 bg-black/65 text-white text-[10px] font-mono font-semibold px-[5px] py-[2px] rounded pointer-events-none leading-none'>
                ×{collapsedClusterSize}
              </div>
            )}
          </div>
        ) : (
          <div className='aspect-square w-full ' />
        )}
      </PatchDownloadContextMenu>

      {!compact && <TaxonRankRow rank={rank} label={label} nightName={nightName} />}
    </Column>
  )
}

/** The detection's tags, as icons over the image's lower-left corner; names on hover. */
function TagBadges(props: { tags: readonly string[] }) {
  const { tags } = props
  return (
    <div
      className='absolute bottom-4 left-4 flex items-center gap-2 rounded bg-black/65 px-[4px] py-[3px] text-white'
      title={tags.join(', ')}
      aria-label={`Tags: ${tags.join(', ')}`}
    >
      {tags.slice(0, 4).map((tag) => (
        <TagGlyph key={tag} name={tag} size={11} strokeWidth={2.25} />
      ))}
      {tags.length > 4 ? <span className='text-[10px] font-mono leading-none'>+{tags.length - 4}</span> : null}
    </div>
  )
}

function TaxonRankRow(props: { rank: string | undefined; label: string | undefined; nightName?: string }) {
  const { rank, label, nightName } = props

  return (
    <div className='w-full mx-4 flex flex-col'>
      <div className='h-[22px] flex gap-4 items-center'>
        {rank && <TaxonRankLetterBadge rank={rank} size='xsm' />}
        <Badge size='sm'>{label}</Badge>
      </div>
      {nightName && (
        <div className='h-[18px] flex items-center'>
          <span className='text-[10px] text-neutral-400 font-mono truncate leading-none'>{nightName}</span>
        </div>
      )}
    </div>
  )
}

function ClusterRow(props: {
  clusterId: number
  clusterVariant: BadgeVariants['variant']
  onClickTop?: (e: React.MouseEvent | React.KeyboardEvent) => void
  onClickSub?: (e: React.MouseEvent | React.KeyboardEvent) => void
}) {
  const { clusterId, clusterVariant, onClickTop, onClickSub } = props
  const hoveredClusterId = useStore(selectedClusterIdStore)
  const hoveredSubClusterId = useStore(selectedSubClusterIdStore)
  const isPreview = typeof hoveredClusterId === 'number' && hoveredClusterId === clusterId
  const isSubPreview = typeof hoveredSubClusterId === 'number' && hoveredSubClusterId === clusterId

  const topId = Math.trunc(clusterId)
  const frac = Math.abs(clusterId - topId)
  const subStr = frac > 0 ? `.${String(frac.toFixed(12)).replace(/^0\./, '').replace(/0+$/, '').replace(/\.$/, '')}` : ''

  if (clusterId === -1) return null

  return (
    <div className='h-[22px] flex items-center gap-4'>
      <Badge
        size='xsm'
        className={cn(
          'h-16 ml-4 cursor-pointer',
          'hover:ring-[1.5px] hover:ring-black/40 hover:ring-inset',
          isPreview && 'ring-[1.5px] ring-black/40 ring-inset',
        )}
        variant={clusterVariant}
        title='Cluster ID'
        role='button'
        tabIndex={0}
        onMouseDown={(e) => {
          e.stopPropagation()
        }}
        onMouseEnter={() => setSelectedClusterId({ clusterId: topId })}
        onMouseLeave={() => setSelectedClusterId({ clusterId: null })}
        onFocus={() => setSelectedClusterId({ clusterId: topId })}
        onBlur={() => setSelectedClusterId({ clusterId: null })}
        onClick={(e) => {
          if (onClickTop) onClickTop(e)
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault()
            e.stopPropagation()
            if (onClickTop) onClickTop(e)
          }
        }}
        aria-label={`Select cluster C${topId}`}
      >
        C{topId}
      </Badge>
      {subStr ? (
        <Badge
          size='xsm'
          className={cn(
            'h-16 mr-4 cursor-pointer',
            'hover:ring-[1.5px] hover:ring-black/40 hover:ring-inset',
            isSubPreview && 'ring-[1.5px] ring-black/40 ring-inset',
          )}
          variant={clusterVariant}
          title='Sub-cluster ID'
          role='button'
          tabIndex={0}
          onMouseDown={(e) => {
            e.stopPropagation()
          }}
          onMouseEnter={() => setSelectedSubClusterId({ clusterId })}
          onMouseLeave={() => setSelectedSubClusterId({ clusterId: null })}
          onFocus={() => setSelectedSubClusterId({ clusterId })}
          onBlur={() => setSelectedSubClusterId({ clusterId: null })}
          onClick={(e) => {
            if (onClickSub) onClickSub(e)
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault()
              e.stopPropagation()
              if (onClickSub) onClickSub(e)
            }
          }}
          aria-label={`Select sub-cluster ${subStr}`}
        >
          {subStr}
        </Badge>
      ) : null}
    </div>
  )
}

export const PatchItem = memo(PatchItemImpl)
