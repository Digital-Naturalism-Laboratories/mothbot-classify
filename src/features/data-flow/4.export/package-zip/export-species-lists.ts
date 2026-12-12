import type { SpeciesList } from '~/features/data-flow/2.identify/species-list.store'
import type { ClassificationRecord } from '~/features/mothbox-next/records'
import { matchSpeciesListId, speciesListRefOfRow } from '~/features/mothbox-next/restore-species-selection-from-package'

/**
 * The species lists to put in a collaborator export: the one chosen for the project,
 * then any other loaded list the exported identifications were made from. Lists that
 * aren't loaded (or have no file in the projects folder) can't be sent and are skipped.
 */
export function speciesListsForExport(params: {
  chosenListId?: string
  rows: Iterable<Pick<ClassificationRecord, 'classifier_type' | 'species_list' | 'taxon'>>
  speciesLists: Record<string, SpeciesList>
}): SpeciesList[] {
  const { chosenListId, speciesLists } = params
  const ids: string[] = []
  const add = (id: string | undefined) => {
    if (id && speciesLists[id]?.sourcePath && !ids.includes(id)) ids.push(id)
  }
  add(chosenListId)
  const seenRefs = new Set<string>()
  for (const row of params.rows) {
    if (row.classifier_type !== 'human') continue
    const ref = speciesListRefOfRow(row)
    if (!ref || seenRefs.has(ref)) continue
    seenRefs.add(ref)
    add(matchSpeciesListId({ ref, speciesLists }))
  }
  return ids.map((id) => speciesLists[id]!)
}
