import { toast } from 'sonner'
import { userSessionStore } from '~/stores/ui'
import { mothboxNextPackageStore } from '~/features/mothbox-next/active-package'
import { createBrowserDinalabAdapterIO } from '~/features/mothbox-next/adapters/dinalab-mothbox-v1/browser-adapter-io'
import { addNewNightsToPackage, detectNewNightFolders } from '~/features/mothbox-next/add-new-nights'
import { currentDetectorRunByNightStore } from '~/features/mothbox-next/detector-runs'
import { activeDatasetFolderNameStore } from '~/stores/datasets-registry'
import { ensureReadPermission, ensureReadWritePermission, persistenceConstants } from '~/features/data-flow/3.persist/files.persistence'
import { idbGet } from '~/utils/index-db'
import { openDatasetByFolderName } from './open-dataset-by-folder'
import type { FileSystemDirectoryHandleLike } from '~/utils/fs-directory-handle'

const NEW_NIGHTS_TOAST_ID = 'new-nights-found'

/**
 * Set while a merge is running. The merge reopens the dataset when it finishes,
 * which would otherwise re-enter the check from `openDatasetByFolderName`.
 */
let suppressCheck = false

type DirectoryHandleWithGet = FileSystemDirectoryHandleLike & {
  getDirectoryHandle?: (name: string, opts?: { create?: boolean }) => Promise<FileSystemDirectoryHandleLike>
}

async function resolveDirectory(
  root: FileSystemDirectoryHandleLike,
  relativePath: string,
): Promise<FileSystemDirectoryHandleLike | null> {
  let dir: FileSystemDirectoryHandleLike | undefined = root
  for (const segment of relativePath.split('/').filter(Boolean)) {
    try {
      dir = await (dir as DirectoryHandleWithGet)?.getDirectoryHandle?.(segment, { create: false })
    } catch {
      return null
    }
    if (!dir) return null
  }
  return dir ?? null
}

function nightName(folder: string): string {
  return folder.split('/').pop() || folder
}

function previewList(names: string[]): string {
  return names.slice(0, 3).join(', ') + (names.length > 3 ? `, +${names.length - 3} more` : '')
}

/** Toast title/description for what Process left on disk: new nights, new runs, or both. */
function describeDetection(detection: Awaited<ReturnType<typeof detectNewNightFolders>>): {
  title: string
  description: string
} {
  const nights = detection.newNightFolders.length
  const runs = detection.newRunFolders.length
  const parts: string[] = []
  if (nights) parts.push(`${nights} new session${nights === 1 ? '' : 's'}`)
  if (runs) parts.push(`${runs} session${runs === 1 ? '' : 's'} with a new detection run`)
  const title = `${parts.join(' and ')} found on disk`

  const descriptions: string[] = []
  if (nights) descriptions.push(`${previewList(detection.newNightFolders.map(nightName))} — not yet in this project.`)
  if (runs) {
    const detectors = [...new Set(detection.newRunFolders.flatMap((entry) => entry.newDetectors))]
    descriptions.push(
      `${previewList(detection.newRunFolders.map((entry) => nightName(entry.folder)))} re-run with ${detectors.join(', ')} — the earlier run stays.`,
    )
  }
  return { title, description: descriptions.join(' ') }
}

/**
 * Looks for night folders that Mothbot Process wrote into the open package but
 * which aren't in its records yet, and offers to add them.
 *
 * Detection is read-only. The merge only runs if the user accepts, and it
 * appends records rather than rebuilding the package, so existing
 * identification work is left untouched.
 */
export type OpenPackageIO = {
  io: ReturnType<typeof createBrowserDinalabAdapterIO>
  packageDir: FileSystemDirectoryHandleLike
  active: NonNullable<ReturnType<typeof mothboxNextPackageStore.get>>
  folderName: string
  /** Where the source tree sits relative to the package ('' = in place). */
  sourcePrefix: string
}

/** Adapter IO for the open package's source + package folders, or null (read access only). */
export async function resolveOpenPackageIO(): Promise<OpenPackageIO | null> {
  // `packageRoot` is '' for a package opened at its own root, so presence of an
  // active package is the signal here — not a non-empty packageRoot.
  const active = mothboxNextPackageStore.get()
  if (!active) return null

  const folderName = activeDatasetFolderNameStore.get()
  if (!folderName) return null

  // The persisted `projectsRoot` handle IS the package directory (it's what
  // openMothboxNextPackageFromHandle stored), so resolve from there rather than
  // walking down from the datasets folder.
  const projectsRoot = (await idbGet(
    persistenceConstants.IDB_NAME,
    persistenceConstants.IDB_STORE,
    'projectsRoot',
  )) as FileSystemDirectoryHandleLike | null
  if (!projectsRoot) return null

  const granted = await ensureReadPermission(projectsRoot as never)
  if (!granted) return null

  const packageDir = active.packageRoot
    ? await resolveDirectory(projectsRoot, active.packageRoot)
    : projectsRoot
  if (!packageDir) return null

  // The manifest records where the source tree sits relative to the package.
  const sourcePath = active.manifest?.source?.path ?? './'
  const sourcePrefix = sourcePath === './' || sourcePath === '.' ? '' : sourcePath.replace(/\/+$/, '')
  const sourceDir = sourcePrefix ? await resolveDirectory(packageDir, sourcePrefix) : packageDir
  if (!sourceDir) return null

  const io = createBrowserDinalabAdapterIO({ sourceHandle: sourceDir, packageHandle: packageDir })
  return { io, packageDir, active, folderName, sourcePrefix }
}

export async function checkForNewNightsInOpenPackage(): Promise<number> {
  if (suppressCheck) return 0

  const resolved = await resolveOpenPackageIO()
  if (!resolved) return 0
  const { io, packageDir, active, folderName, sourcePrefix } = resolved

  let detection: Awaited<ReturnType<typeof detectNewNightFolders>>
  try {
    detection = await detectNewNightFolders(io, { projectName: folderName })
  } catch (err) {
    console.warn('🌀 checkForNewNights: detection failed', err)
    return 0
  }

  // Which run each night's current detections come from: the default run to show.
  currentDetectorRunByNightStore.set(detection.currentDetectorByNight ?? {})

  console.log('🌀 checkForNewNights:', {
    packageRoot: active.packageRoot,
    sourcePrefix,
    newNightFolders: detection.folders,
  })

  if (!detection.folders.length) return 0

  const count = detection.folders.length
  const { title, description } = describeDetection(detection)

  toast.info(title, {
    id: NEW_NIGHTS_TOAST_ID,
    description: `${description} Existing identifications are kept.`,
    duration: Infinity,
    action: {
      label: 'Add',
      onClick: () => {
        void runAddNewNights({
          io,
          packageDir,
          folders: detection.folders,
          datasetId: active.manifest?.dataset_id || folderName,
          sourcePrefix,
          folderName,
        })
      },
    },
  })

  return count
}

async function runAddNewNights(params: {
  io: ReturnType<typeof createBrowserDinalabAdapterIO>
  packageDir: FileSystemDirectoryHandleLike
  folders: string[]
  datasetId: string
  sourcePrefix: string
  folderName: string
}) {
  const { io, packageDir, folders, datasetId, sourcePrefix, folderName } = params
  const humanClassifierId = (userSessionStore.get()?.initials || 'user').trim().toLowerCase() || 'user'

  toast.loading('Adding to project…', {
    id: NEW_NIGHTS_TOAST_ID,
    description: `Building records for ${folders.length} night folder${folders.length === 1 ? '' : 's'}.`,
    duration: Infinity,
    action: undefined,
  })

  suppressCheck = true
  try {
    // Now we actually need to write — ask for it on the package folder itself.
    const writable = await ensureReadWritePermission(packageDir as never)
    if (!writable) {
      toast.error('Write access is needed to add sessions', {
        id: NEW_NIGHTS_TOAST_ID,
        description: 'Grant access to the project folder and try again.',
        duration: 8000,
        action: undefined,
      })
      return
    }

    const result = await addNewNightsToPackage({
      datasetId,
      io,
      folders,
      humanClassifierId,
      packageRelativeSourcePrefix: sourcePrefix,
      packageSourceLayout: sourcePrefix ? 'archive' : 'in_place',
    })

    if (!result.patchesAdded) {
      toast.error('No new patches were added', {
        id: NEW_NIGHTS_TOAST_ID,
        description: 'The night folders were found but produced no patch records.',
        duration: 8000,
        action: undefined,
      })
      return
    }

    // Records changed on disk, so reopening re-ingests (the session cache
    // fingerprint covers 02_records/ and 03_classifications/).
    await openDatasetByFolderName({ folderName, showSuccessToast: false })

    const merged: string[] = []
    if (result.cameraDaysAdded) merged.push(`${result.cameraDaysAdded} new session${result.cameraDaysAdded === 1 ? '' : 's'}`)
    const runFolders = folders.length - result.cameraDaysAdded
    if (runFolders > 0) merged.push(`a new detection run on ${runFolders} session${runFolders === 1 ? '' : 's'}`)
    toast.success(`Added ${result.patchesAdded.toLocaleString()} patches`, {
      id: NEW_NIGHTS_TOAST_ID,
      description: `${merged.join(' and ') || 'Records'} merged into this project. Pick the run from the Detection run menu.`,
      duration: 6000,
      action: undefined,
    })
  } catch (err) {
    console.warn('🚨 checkForNewNights: merge failed', err)
    const message = err instanceof Error ? err.message : 'Unknown error.'
    toast.error('Could not add the new sessions', {
      id: NEW_NIGHTS_TOAST_ID,
      // The setup wording ("Pick a folder…") doesn't fit here: the folders were found.
      description: message.startsWith('No patches found')
        ? `The patch images their detections point to aren't in ${previewList(folders.map(nightName))}. Running Mothbot Process on those sessions again should recreate them.`
        : message,
      duration: Infinity,
      action: undefined,
    })
  } finally {
    suppressCheck = false
  }
}
