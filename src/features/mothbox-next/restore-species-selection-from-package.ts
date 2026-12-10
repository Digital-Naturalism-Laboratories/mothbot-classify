import { canonicalSpeciesListRef } from '~/models/taxonomy/species-list-source'
import type { ClassificationRecord } from './records'
import type { SpeciesList } from '~/features/data-flow/2.identify/species-list.store'
import { saveProjectSpeciesSelection } from '~/stores/species/project-species-list'

export function restoreSpeciesListSelectionFromPackage(params: {
  projectId: string
  classifications: ClassificationRecord[]
  speciesLists: Record<string, SpeciesList>
}) {
  const { projectId, classifications, speciesLists } = params
  if (!projectId) return

  const counts = new Map<string, number>()
  for (const row of classifications) {
    if (row.classifier_type !== 'human') continue
    const raw = row.species_list || readSpeciesListRef(row.taxon)
    if (typeof raw !== 'string' || !raw.trim()) continue
    const key = normalizeSpeciesListRef(raw)
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }

  if (!counts.size) return

  let bestRef = ''
  let bestCount = 0
  for (const [ref, count] of counts) {
    if (count > bestCount) {
      bestCount = count
      bestRef = ref
    }
  }

  const listId = matchSpeciesListId({ ref: bestRef, speciesLists })
  if (!listId) return

  void saveProjectSpeciesSelection({ projectId, speciesListId: listId })
}

/** The loaded list an identification's `species_list` reference names (DOI, download page, file name…). */
export function matchSpeciesListId(params: { ref: string; speciesLists: Record<string, SpeciesList> }) {
  const { ref, speciesLists } = params
  const normalizedRef = normalizeSpeciesListRef(ref)

  for (const list of Object.values(speciesLists)) {
    if (normalizeSpeciesListRef(list.id) === normalizedRef) return list.id
    if (normalizeSpeciesListRef(list.fileName) === normalizedRef) return list.id
    if (normalizeSpeciesListRef(list.doi) === normalizedRef) return list.id
    // A DOI or GBIF download ref in any of its historical spellings.
    if (list.pendingRef && normalizeSpeciesListRef(list.pendingRef) === normalizedRef) return list.id
    if (normalizeSpeciesListRef(list.sourcePath) === normalizedRef) return list.id
  }

  return undefined
}

/** The species list reference an identification row carries (its own field, else its taxon's). */
export function speciesListRefOfRow(row: Pick<ClassificationRecord, 'species_list' | 'taxon'>): string | undefined {
  const raw = row.species_list || readSpeciesListRef(row.taxon)
  return typeof raw === 'string' && raw.trim() ? raw : undefined
}

function readSpeciesListRef(taxon: ClassificationRecord['taxon']) {
  if (!taxon) return undefined
  const extras = taxon.extras?.species_list
  if (typeof extras === 'string') return extras
  const direct = (taxon as { species_list?: unknown }).species_list
  return typeof direct === 'string' ? direct : undefined
}

function normalizeSpeciesListRef(value: string) {
  return canonicalSpeciesListRef(value)
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/^doi:/, '')
    .replace(/^doi\.org\/?/, '')
    .replace(/[^a-z0-9]+/g, '')
}
