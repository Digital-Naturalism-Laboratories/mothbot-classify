import { type DatasetRegistryEntry, setDatasetsRegistry } from '~/stores/datasets-registry'
import { discoverDatasetFolders } from './discover-dataset-folders'
import { migratePendingDatasetFolders } from './migrate-pending-dataset-folders'
import { promptUntrackedPendingDatasetSetup } from './check-for-new-dataset-folders'
import { toast } from 'sonner'
import { applyRecordsToMove, hasRecordsToMove } from './records-to-move'
import { requireDatasetsFolderHandle } from './datasets-folder-handle'
import { projectsToCombineStore, putRightInterruptedCombines } from './combine-projects'
import { withActivity, type ActivityHandle } from '~/stores/app-activity'

const MOVE_TOAST_ID = 'move-project-records'

async function moveRecordsBetweenProjects(root: Parameters<typeof applyRecordsToMove>[0]['root'], activity: ActivityHandle) {
  try {
    const result = await applyRecordsToMove({
      root,
      onProgress: (message) => {
        activity.update({ detail: message, done: undefined, total: undefined })
        toast.loading('Moving records with their folders…', { id: MOVE_TOAST_ID, description: message })
      },
    })
    if (result.moved.length) {
      const lines = result.moved.map(
        (m) => `${m.from} → ${m.to}: ${m.patches.toLocaleString()} patches, ${m.humanLines.toLocaleString()} human identifications`,
      )
      toast.success('Records moved with their folders', {
        id: MOVE_TOAST_ID,
        duration: 12000,
        description: `${lines.join('; ')}. Both projects' earlier records are in their _processed/_backups.`,
      })
    } else {
      toast.dismiss(MOVE_TOAST_ID)
    }
    if (result.waiting.length) {
      const w = result.waiting[0]
      toast.info(`Some of ${w.to}'s records are still in ${w.from}`, {
        duration: 15000,
        description: `Open the folder that holds both ${w.to} and ${w.from} so they can move across.`,
      })
    }
  } catch (err) {
    console.log('🚨 moveRecordsBetweenProjects: failed', err)
    toast.error("Couldn't move records with their folders", {
      id: MOVE_TOAST_ID,
      duration: 15000,
      description: `${err instanceof Error ? err.message : String(err)}`,
    })
  }
}

/** What the last scan of the picked folder found, so the picker can explain an empty result. */
export type LastScanSummary = { projectCount: number; pendingCount: number; unprocessedProjectName?: string }
let lastScanSummary: LastScanSummary = { projectCount: 0, pendingCount: 0 }
export function getLastScanSummary(): LastScanSummary {
  return lastScanSummary
}

export type ScanDatasetsFolderOptions = {
  /** When true (default), migrates legacy folders immediately. */
  autoMigrate?: boolean
}

export async function scanDatasetsFolder(options?: ScanDatasetsFolderOptions): Promise<DatasetRegistryEntry[]> {
  return withActivity('Looking for projects', (activity) => scanWithActivity(activity, options))
}

async function scanWithActivity(activity: ActivityHandle, options?: ScanDatasetsFolderOptions): Promise<DatasetRegistryEntry[]> {
  const autoMigrate = options?.autoMigrate ?? true
  const onProgress = ({ message, done, total }: { message: string; done?: number; total?: number }) =>
    activity.update({ detail: message, done, total })
  let found = await discoverDatasetFolders({ onProgress })
  // A combine the browser closed on part way: finish it, or put the project back as it was.
  if (found.toCombine?.length && (await requireDatasetsFolderHandle({ mode: 'readwrite', notifyOnDenied: false }))) {
    if (await putRightInterruptedCombines(found.toCombine, activity)) found = await discoverDatasetFolders({ onProgress })
  }
  // Folders Mothbot Process moved between projects: their records follow them. Moves
  // read each project's combined records, so they wait until every project here is
  // combined (an uncombined giver would look empty and the move note be dropped).
  activity.update({ detail: 'Checking for records Mothbot Process moved', done: undefined, total: undefined })
  const root = found.toCombine?.length ? null : await requireDatasetsFolderHandle({ mode: 'readwrite', notifyOnDenied: false })
  if (root && (await hasRecordsToMove(root))) {
    activity.update({ label: 'Moving records with their folders' })
    await moveRecordsBetweenProjects(root, activity)
    activity.update({ label: 'Looking for projects' })
    found = await discoverDatasetFolders({ onProgress })
  }
  // Older projects keep one package per folder inside _processed. Combining them can
  // take a long time on a big project, so the home page asks first (combine-projects.ts).
  projectsToCombineStore.set(found.toCombine ?? [])
  const { packages, pendingMigration, unprocessedProjectName } = found
  lastScanSummary = { projectCount: packages.length, pendingCount: pendingMigration.length, unprocessedProjectName }

  let entries = [...packages]

  if (autoMigrate && pendingMigration.length > 0) {
    const { migrated } = await migratePendingDatasetFolders(pendingMigration)
    entries = [...entries, ...migrated]
  }

  const sorted = entries.sort((a, b) => a.folderName.localeCompare(b.folderName))
  setDatasetsRegistry(sorted)
  await promptUntrackedPendingDatasetSetup({ registry: sorted, pendingMigration })

  return sorted
}

/** Re-scan datasets root and replace registry (drops folders removed from disk). */
export async function refreshRegisteredPackagesFromDisk(): Promise<DatasetRegistryEntry[]> {
  const { packages } = await discoverDatasetFolders()
  const sorted = [...packages].sort((a, b) => a.folderName.localeCompare(b.folderName))
  setDatasetsRegistry(sorted)
  return sorted
}
