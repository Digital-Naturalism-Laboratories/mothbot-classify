/**
 * The open project's derived files, written once saving pauses rather than on every save:
 * - `02_records/current-classifications.ndjson`, the determinations (a cache: loading
 *   re-determines from `03_classifications/`, so a stale one is harmless);
 * - the session cache in the browser, which makes reopening fast (its fingerprint covers
 *   the record files, so a stale one is simply not used).
 * Each costs hundreds of MB of memory on a big project, which is why a few quick saves used
 * to crash the tab (see apply-appended-identifications.ts).
 *
 * Written `QUIET_MS` after the last save, when the page is hidden or closed, and before
 * anything reads or replaces the project's records (opening a project, an import).
 */
import { mothboxNextPackageStore } from '../active-package'
import { fileKeyStyleForVersion, serializePackageRows } from '../file-keys'
import { activeDatasetFolderNameStore } from '~/stores/datasets-registry'
import type { PackageTextWriter } from './persist-human-classifications'

const QUIET_MS = 20_000

type Pending = {
  /** The project it was scheduled for (writes are skipped once another one is open). */
  datasetId: string
  folderName: string | null
  writer?: PackageTextWriter
  determinations: boolean
  sessionCache: boolean
}

let pending: Pending | null = null
let timer: ReturnType<typeof setTimeout> | undefined
let flushing: Promise<void> = Promise.resolve()

export function scheduleDerivedPackageFiles(params: { writer?: PackageTextWriter; determinations?: boolean; sessionCache?: boolean }) {
  const active = mothboxNextPackageStore.get()
  if (!active) return
  const datasetId = active.manifest.dataset_id
  if (pending && pending.datasetId !== datasetId) void flushDerivedPackageFiles()
  pending = {
    datasetId,
    folderName: activeDatasetFolderNameStore.get(),
    writer: params.writer ?? pending?.writer,
    determinations: !!params.determinations || !!pending?.determinations,
    sessionCache: params.sessionCache !== false || !!pending?.sessionCache,
  }
  if (timer) clearTimeout(timer)
  timer = setTimeout(() => void flushDerivedPackageFiles(), QUIET_MS)
}

/** Writes whatever is waiting now. Safe to call any time; resolves when done. */
export function flushDerivedPackageFiles(): Promise<void> {
  if (timer) clearTimeout(timer)
  timer = undefined
  const job = pending
  pending = null
  flushing = flushing.then(() => (job ? writeNow(job) : undefined)).catch((err) => {
    console.warn('🚨 derivedPackageFiles: could not write', err)
  })
  return flushing
}

async function writeNow(job: Pending) {
  const active = mothboxNextPackageStore.get()
  // Another project is open now: its own saves will write its files.
  if (!active?.loaded || active.manifest.dataset_id !== job.datasetId) return
  const currentRel = active.manifest.records.current_classifications
  if (job.determinations && job.writer && currentRel) {
    const style = fileKeyStyleForVersion(active.manifest.version)
    await job.writer.writeText(currentRel, serializePackageRows(active.loaded.resolvedClassifications, style))
  }
  if (job.sessionCache && job.folderName) {
    const { savePackageSessionCacheFromStores } = await import('~/features/data-flow/3.persist/save-package-session-cache')
    await savePackageSessionCacheFromStores({ folderName: job.folderName })
  }
}

if (typeof window !== 'undefined') {
  const flushIfHidden = () => {
    if (document.visibilityState === 'hidden') void flushDerivedPackageFiles()
  }
  document.addEventListener('visibilitychange', flushIfHidden)
  window.addEventListener('pagehide', () => void flushDerivedPackageFiles())
}
