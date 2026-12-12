import type { TaxonRank } from './taxonomy-prefix'
export type NightWarnings = {
  jsonWithoutPhotoCount?: number
  missingPatchImageCount?: number
}

export type TaxonomyNode = {
  rank: TaxonRank
  name: string
  count: number
  children?: TaxonomyNode[]
  isMorpho?: boolean
}

export type LeafGroupLeftPanelProps = {
  leafGroupId: string
  hasMachineIdentification?: boolean
  unassignedCount?: number
  taxonomyAuto?: TaxonomyNode[]
  taxonomyUser?: TaxonomyNode[]
  totalPatches: number
  totalDetections: number
  totalIdentified?: number
  sizeThreshold: number
  sizeThresholdMax: number
  groupByTaxon: boolean
  clusteredFirst: boolean
  groupByClusters: boolean
  sortBySize: boolean
  /** Order blurriest first by blurriness (overrides size). */
  sortByBlur?: boolean
  /** Hide patches blurrier than this (0-100); 100 shows all. */
  blurLimit?: number
  /** Whether any patch in view has a blurriness score. */
  hasBlurData?: boolean
  reversed: boolean
  clustersCollapsed: boolean
  onSizeThresholdChange: (value: number) => void
  onGroupByTaxonChange: (enabled: boolean) => void
  onClusteredFirstChange: (enabled: boolean) => void
  onGroupByClustersChange: (enabled: boolean) => void
  onSortBySizeChange: (enabled: boolean) => void
  onSortByBlurChange?: (enabled: boolean) => void
  onBlurLimitChange?: (value: number) => void
  onReversedChange: (enabled: boolean) => void
  onClustersCollapsedChange: (enabled: boolean) => void
  availableDetectorIds?: string[]
  /** Patches each night shows with the current run choice (Sessions list counts). */
  shownCountByNight?: Record<string, number>
  selectedDetectorId?: string
  onDetectorChange?: (detectorId: string) => void
  /** User-flagged errors for the night, scoped to the visible detector run. */
  errorCount?: number
  /** Their Non-Target categories (Error › Blur, Abiotic, …), shown under the Non-Target row. */
  nonTargetCategories?: import('./non-target-tree').NonTargetNode[]
  /** Present only when the night is too large to show at once (see night-parts.ts). */
  nightParts?: Array<{ label: string; count: number }>
  /** Patches in the whole night, for the large-night notice. */
  nightPartsTotal?: number
  selectedNightPart?: number | 'all'
  onNightPartChange?: (choice: number | 'all') => void
  availableBotAlgorithms?: string[]
  selectedBotAlgorithm?: string
  onBotAlgorithmChange?: (algorithm: string) => void
  selectedTaxon?: { rank: TaxonRank; name: string }
  selectedBucket?: 'auto' | 'user'
  onSelectTaxon: (params: {
    taxon?: { rank: TaxonRank; name: string }
    bucket: 'auto' | 'user'
  }) => void
  warnings?: NightWarnings
  /** Tags in use in the patches shown, with counts (see tags-section.tsx). */
  tagCounts?: Array<{ tag: string; count: number }>
  taggedCount?: number
  /** Ticked tags (`ANY_TAG` for any tag); empty for no tag filter. */
  selectedTags?: string[]
  onSelectTags?: (tags: string[]) => void
  className?: string
}
