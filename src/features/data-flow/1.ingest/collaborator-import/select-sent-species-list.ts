import { readTextFile, type FileSystemDirectoryHandleLike } from '~/utils/fs-directory-handle'
import { speciesListsStore, type SpeciesList } from '~/features/data-flow/2.identify/species-list.store'
import {
  loadProjectSpeciesSelection,
  projectSpeciesSelectionStore,
  saveProjectSpeciesSelection,
} from '~/stores/species/project-species-list'
import { matchSpeciesListId } from '~/features/mothbox-next/restore-species-selection-from-package'
import { EXPORT_REPORT_NAME } from '~/features/data-flow/4.export/package-zip/write-package-zip'

export type SentSpeciesList = { file: string; name?: string; doi?: string; chosen?: boolean }

/** The species lists a collaborator export says it carries (`export-report.json`). */
export function sentSpeciesLists(report: unknown): SentSpeciesList[] {
  const lists = (report as { speciesLists?: unknown })?.speciesLists
  if (!Array.isArray(lists)) return []
  return lists.filter((l): l is SentSpeciesList => !!l && typeof (l as SentSpeciesList).file === 'string')
}

/** The loaded list that is the sent one: by DOI, else by file name. */
export function findSentSpeciesList(sent: SentSpeciesList, lists: Record<string, SpeciesList>): string | undefined {
  if (sent.doi) {
    const id = matchSpeciesListId({ ref: sent.doi, speciesLists: lists })
    if (id) return id
  }
  const fileName = sent.file.split('/').pop() ?? sent.file
  return Object.values(lists).find((list) => list.fileName === fileName)?.id
}

const WAIT_FOR_LISTS_MS = 120_000

/**
 * A project opened from a collaborator export uses the species list the sender chose,
 * unless one is already chosen for it here. Lists load in the background when the
 * projects folder is read, so this waits for the sent one to appear (up to two minutes).
 */
export async function selectSentSpeciesListIfNoneChosen(params: {
  packageHandle: FileSystemDirectoryHandleLike
  projectId: string
}): Promise<void> {
  const { packageHandle, projectId } = params
  let report: unknown
  try {
    report = JSON.parse(await readTextFile(packageHandle, EXPORT_REPORT_NAME))
  } catch {
    return
  }
  const sent = sentSpeciesLists(report)
  const wanted = sent.find((list) => list.chosen) ?? sent[0]
  if (!wanted || !projectId) return

  await loadProjectSpeciesSelection()
  const chosenAlready = () => !!projectSpeciesSelectionStore.get()?.[projectId]
  if (chosenAlready()) return

  const tryChoose = () => {
    const id = findSentSpeciesList(wanted, speciesListsStore.get() || {})
    if (!id) return false
    void saveProjectSpeciesSelection({ projectId, speciesListId: id })
    return true
  }
  if (tryChoose()) return

  const waiting: { timer?: ReturnType<typeof setTimeout> } = {}
  const stop = speciesListsStore.listen(() => {
    if (chosenAlready() || tryChoose()) {
      stop()
      clearTimeout(waiting.timer)
    }
  })
  waiting.timer = setTimeout(stop, WAIT_FOR_LISTS_MS)
}
