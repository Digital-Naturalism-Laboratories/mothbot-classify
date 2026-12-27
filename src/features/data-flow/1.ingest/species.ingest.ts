import { speciesListsStore, speciesListsLoadingStore, type SpeciesList } from '~/features/data-flow/2.identify/species-list.store'
import { invalidateSpeciesIndexForListId } from '~/features/data-flow/2.identify/species-search'
import type { IndexedFile as FolderIndexedFile } from './files.state'
import type { SpeciesCsvWorkerRequest, SpeciesCsvWorkerResponse } from '~/workers/species-csv.types'
import { isSpeciesListIndexedPath } from './species-indexed-paths'
import { leaveOutExportedCsvs } from './exported-csv'
import {
  applyGbifInfoToList,
  getCachedGbifInfo,
  indexGbifSidecars,
  readGbifSidecar,
  resolveSpeciesListsFromGbif,
  retryGbifLookupsWhenOnline,
} from './species-list-gbif'

export type IndexedFile = FolderIndexedFile
export { isSpeciesListIndexedPath } from './species-indexed-paths'

let workerInstance: Worker | null = null

function getWorker(): Worker {
  if (!workerInstance) {
    try {
      workerInstance = new Worker(new URL('../../../workers/species-csv.worker.ts', import.meta.url), { type: 'module' })
    } catch (err) {
      throw err
    }
  }
  return workerInstance
}

/**
 * Parses every species-list CSV in `files`. `.gbif.json` sidecars in `files`
 * (saved by Mothbot Process) supply each GBIF download's DOI and description.
 * Exported observations (e.g. Classify's Darwin Core CSVs) are left out. Returns how
 * many CSVs were taken as possible lists.
 */
export async function ingestSpeciesListsFromFiles(params: { files: IndexedFile[] }): Promise<number> {
  const { files } = params
  if (!files?.length) return 0
  const sidecars = indexGbifSidecars(files)

  const lists: Record<string, SpeciesList> = { ...(speciesListsStore.get() || {}) }

  speciesListsLoadingStore.set(true)

  const speciesFiles = await leaveOutExportedCsvs(files.filter((f) => isSpeciesListIndexedPath(f?.path ?? '')))

  if (speciesFiles.length === 0) {
    speciesListsLoadingStore.set(false)
    return 0
  }

  const worker = getWorker()

  try {
    for (const f of speciesFiles) {
      try {
        const file = f?.file || (await (f?.handle as any)?.getFile?.())
        if (!file) continue

        if (!file.size) continue

        const fileId = f?.name || f?.path
        const fileName = f?.name || f?.path

        // Hand the File itself to the worker (a cheap reference, not a copy): the
        // worldwide list is >300 MB and reading it into a string crashed the tab.
        const response = await processFileInWorker({ worker, file, fileId, fileName, sourcePath: f.path })

        if (response) {
          let list: SpeciesList = {
            id: response.id,
            name: response.name,
            doi: response.doi,
            doiStatus: response.doiStatus,
            downloadKey: response.downloadKey,
            pendingRef: response.pendingRef,
            taxonIDSource: response.taxonIDSource,
            fileName: response.fileName,
            sourcePath: response.sourcePath,
            records: response.records,
            recordCount: response.recordCount,
            validation: response.validation,
          }
          const gbif = (await readGbifSidecar(sidecars.forCsv(f.path))) ?? (await getCachedGbifInfo(list))
          if (gbif) list = applyGbifInfoToList(list, gbif)
          lists[response.id] = list

          invalidateSpeciesIndexForListId(response.id)
        }
      } catch (err) {
        console.log('🚨 species: failed to parse species list', { path: f?.path, err })
      }
    }

    const current = speciesListsStore.get() || {}
    speciesListsStore.set({ ...current, ...lists })
  } finally {
    speciesListsLoadingStore.set(false)
  }

  // Background, offline-safe: fetch DOIs still pending (and retry once back online).
  retryGbifLookupsWhenOnline()
  void resolveSpeciesListsFromGbif()
  return speciesFiles.length
}

function processFileInWorker(params: {
  worker: Worker
  file: Blob
  fileId: string
  fileName: string
  sourcePath: string
}): Promise<SpeciesCsvWorkerResponse | null> {
  const { worker, file, fileId, fileName, sourcePath } = params
  const requestId = `${fileId}-${Date.now()}-${Math.random()}`

  return new Promise((resolve) => {
    const request: SpeciesCsvWorkerRequest = {
      requestId,
      file,
      fileId,
      fileName,
      sourcePath,
    }

    const finish = (response: SpeciesCsvWorkerResponse | null) => {
      worker.removeEventListener('message', messageHandler)
      worker.removeEventListener('error', errorHandler)
      resolve(response)
    }
    const messageHandler = (event: MessageEvent<any>) => {
      if (!event.data || event.data.requestId !== requestId) return
      // The worker answers { failed } / { empty } instead of a list when it can't
      // parse the file — without the requestId it used to hang the loader forever.
      finish(event.data.failed || event.data.empty ? null : (event.data as SpeciesCsvWorkerResponse))
    }
    const errorHandler = (event: ErrorEvent) => {
      console.warn('🚨 species: worker failed while parsing', { path: sourcePath, message: event.message })
      finish(null)
    }

    worker.addEventListener('message', messageHandler)
    worker.addEventListener('error', errorHandler)
    worker.postMessage(request)
  })
}
