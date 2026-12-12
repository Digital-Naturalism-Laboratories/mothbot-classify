import type { TaxonRecord } from '~/models/taxonomy/types'

/**
 * An identification that stops above class: the standard "Animalia" (kingdom) and
 * "Arthropoda" (phylum) choices, or any taxon with only those ranks. The taxonomy trees
 * start at class, so these get a row of their own at their rank; without one they couldn't
 * be found again. Undefined for anything with a class or a lower rank.
 */
export function identifiedAboveClass(detection: {
  taxon?: Partial<TaxonRecord> | null
  morphospecies?: string | null
}): { rank: 'kingdom' | 'phylum'; name: string } | undefined {
  const t = detection?.taxon
  if (!t) return undefined
  if (t.class || t.order || t.family || t.genus || t.species || detection.morphospecies) return undefined
  const rank = (t.taxonRank ?? '').toLowerCase()
  const phylum = t.phylum || (rank === 'phylum' ? t.scientificName : undefined)
  if (phylum) return { rank: 'phylum', name: phylum }
  const kingdom = t.kingdom || (rank === 'kingdom' ? t.scientificName : undefined)
  if (kingdom) return { rank: 'kingdom', name: kingdom }
  return undefined
}
