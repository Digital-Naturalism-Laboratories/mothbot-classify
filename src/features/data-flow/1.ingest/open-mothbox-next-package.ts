import { mothboxNextPackageStore, originalSourceFolderStore } from '~/features/mothbox-next/active-package'
import { migratePackageToCamelCaseIfNeeded, type CamelCaseMigrationResult } from '~/features/mothbox-next/migrate-package-to-camel-case'
import { ensureReadWritePermission } from '~/features/data-flow/3.persist/files.persistence'
import { toast } from 'sonner'
import { resetAllEntityStores } from '~/stores/entities'
import { pickerErrorStore } from '~/stores/ui'
import { setActiveDatasetFolderName } from '~/stores/datasets-registry'
import { persistPickedDirectory } from '~/features/data-flow/3.persist/files.persistence'
import type { FileSystemDirectoryHandleLike } from '~/features/mothbox-next/adapters/dinalab-mothbox-v1/browser-adapter-io'
import { collectIndexedFromDirectoryHandle } from './files.fs'
import { singlePassIngest } from './files.single-pass'
import { overlayHumanDetections } from './overlay-human-detections'
import { formatFilesystemError } from '~/utils/fs-error'
import { migrateLegacyMorphoLinksInPackage } from '~/features/mothbox-next/morpho-links-package'
import { syncMorphoCoversWithPackage } from '~/features/mothbox-next/morpho-covers-package'
import { loadTagsForOpenedPackage } from '~/features/tags/tags-store'
import { loadReferenceMorphospecies } from '~/features/catalogues/morphospecies/reference-morphospecies'
import { flushDerivedPackageFiles } from '~/features/mothbox-next/persist/derived-package-files'
import { fillDeviceNamesFromSessionFolders } from '~/features/mothbox-next/device-name-from-folders'
import { fileKeyStyleForVersion, serializePackageRows } from '~/features/mothbox-next/file-keys'
import { joinPackagePath } from '~/features/mothbox-next/package-paths'
import { writeTextFile } from '~/utils/fs-directory-handle'
import { selectSentSpeciesListIfNoneChosen } from './collaborator-import/select-sent-species-list'
import { patchesStore } from '~/stores/entities/5.patches'
import { migratePackageSourceToArchiveIfNeeded } from '~/features/mothbox-next/migrate-package-source-to-archive'
import { normalizeIndexedPathsToPackageRoot } from '~/features/mothbox-next/package-indexed-access'
import { tryRestorePackageFromSessionCache } from '~/features/data-flow/3.persist/restore-package-session-cache'
import { savePackageSessionCacheFromStores } from '~/features/data-flow/3.persist/save-package-session-cache'
import { isMothboxNextPackageOpen } from '~/features/mothbox-next/active-package'
import { cancelDatasetAutoLoad, OPEN_PACKAGE_TOAST_ID } from './dataset-auto-load'

/** Cancel button attached to the "Opening dataset…" toast. */
const CANCEL_LOAD_ACTION = { label: 'Cancel', onClick: () => cancelDatasetAutoLoad() }

/**
 * Terminal toasts reuse OPEN_PACKAGE_TOAST_ID to replace the in-progress
 * "Opening dataset…" toast. Sonner carries over options that aren't respecified
 * when updating a toast by id, so duration/action must be set explicitly here —
 * otherwise the success toast inherits `duration: Infinity` and the Cancel
 * button from the loading toast and never goes away.
 */
const SUCCESS_TOAST_OPTIONS = { duration: 3000, action: undefined } as const
const ERROR_TOAST_OPTIONS = { duration: Infinity, action: undefined } as const

export type OpenPackageResult =
  | { ok: true; fromCache?: boolean }
  | { ok: false; message?: string }

export type OpenPackageOptions = {
  /** When false, skip success toast (e.g. background warm on startup). */
  showSuccessToast?: boolean
  /**
   * Sibling folder holding the original (primary) source data, when the
   * package lives in a different location (e.g. _processed/<name> mirror).
   * Indexed read-only and merged in just for resolving full-size source
   * photos that aren't included in the package's own files.
   */
  originalSourceHandle?: FileSystemDirectoryHandleLike
  /**
   * The project's name, when the package folder isn't named after it: a project keeps
   * its package in `<project>/_processed`, so the folder opened is called `_processed`.
   */
  folderName?: string
}

export async function openMothboxNextPackageFromHandle(
  handle: FileSystemDirectoryHandleLike,
  options?: OpenPackageOptions,
): Promise<OpenPackageResult> {
  const folderName = options?.folderName?.trim() || (handle as { name?: string }).name?.trim() || 'dataset'
  const showSuccessToast = options?.showSuccessToast !== false
  const originalSourceHandle = options?.originalSourceHandle
  originalSourceFolderStore.set(originalSourceHandle ?? null)

  toast.loading('Opening project…', {
    id: OPEN_PACKAGE_TOAST_ID,
    description: `Reading ${folderName} from disk.`,
    duration: Infinity,
    action: CANCEL_LOAD_ACTION,
  })

  try {
    // The previous project's pending derived files are written before its stores go.
    await flushDerivedPackageFiles()
    await persistPickedDirectory(handle)
    resetAllEntityStores()

    // Older packages (format ≤ 3) are converted to camelCase field names before anything
    // is indexed, with a checked backup that is removed only once every file reads the
    // same as before. A failed conversion puts the originals back and keeps the backup.
    await migratePackageToCamelCaseIfNeeded({
      handle,
      canWrite: () => ensureReadWritePermission(handle),
      notify: notifyCamelCaseMigration,
    }).catch((err) => console.warn('🚨 openMothboxNextPackage: camelCase conversion skipped', err))

    const indexed = await collectIndexedFromDirectoryHandle(handle, { hydrateFiles: false })
    const normalizedIndexed = normalizeIndexedPathsToPackageRoot(indexed)

    // Index the sibling original-source folder (if any) read-only, purely
    // to make full-size source photos resolvable. Failures here are
    // non-fatal — the dataset still opens, just without source photos.
    let extraSourceResolutionFiles: Awaited<ReturnType<typeof collectIndexedFromDirectoryHandle>> = []
    if (originalSourceHandle) {
      try {
        extraSourceResolutionFiles = await collectIndexedFromDirectoryHandle(originalSourceHandle, {
          hydrateFiles: false,
        })
      } catch (err) {
        console.warn('🚨 openMothboxNextPackage: could not index original source folder', err)
        extraSourceResolutionFiles = []
      }
      // If the source folder only contained date-named subdirectories (all skipped during
      // scanning), extraSourceResolutionFiles is empty and the handle is lost. Add a
      // synthetic sentinel so originalSourceHandle survives into sourceResolutionByPath for
      // virtual photo navigation via rootDir.
      if (!extraSourceResolutionFiles.some((f) => (f as { rootDir?: unknown }).rootDir)) {
        extraSourceResolutionFiles = [
          ...extraSourceResolutionFiles,
          { path: '___source_root___', name: '___source_root___', size: 0, rootDir: originalSourceHandle },
        ]
      }
    }

    await migratePackageSourceToArchiveIfNeeded({
      packageHandle: handle,
      indexedPaths: normalizedIndexed.map((file) => file.path),
      showToast: showSuccessToast,
    })

    const restoredFromCache = await tryRestorePackageFromSessionCache({
      folderName,
      indexed: normalizedIndexed,
      extraSourceResolutionFiles,
    })
    if (restoredFromCache) {
      pickerErrorStore.set(null)
      setActiveDatasetFolderName(folderName)

      // Human detections aren't in the records, so the cache restore rebuilt only
      // the bot patches. Re-derive the x-anylabeling HumanDetection overlay from
      // those (their parentDir navigators point back into the night folders).
      await overlayHumanDetections()

      await syncMorphoCoversForOpenedPackage(handle)
      await loadTagsForOpenedPackage(handle)
      await loadReferenceMorphospecies(handle)
      await fillDeviceNamesForOpenedPackage(handle)
      selectSentSpeciesListForOpenedPackage(handle)
      const morphoLinks = await migrateLegacyMorphoLinksInPackage({ packageHandle: handle })
      if (morphoLinks.importedCount > 0) {
        console.log('✅ openPackage: migrated morpho links', morphoLinks)
        await savePackageSessionCacheFromStores({ folderName })
      }

      if (showSuccessToast) {
        toast.success('Project opened', {
          id: OPEN_PACKAGE_TOAST_ID,
          description: `Restored from cache · ${folderName}`,
          ...SUCCESS_TOAST_OPTIONS,
        })
      } else {
        toast.dismiss(OPEN_PACKAGE_TOAST_ID)
      }

      return { ok: true, fromCache: true }
    }

    toast.loading('Opening project…', {
      id: OPEN_PACKAGE_TOAST_ID,
      description: `Loading ${normalizedIndexed.length.toLocaleString()} file${normalizedIndexed.length === 1 ? '' : 's'}…`,
      duration: Infinity,
      action: CANCEL_LOAD_ACTION,
    })

    const hydrated = await hydrateIndexedForIngest(normalizedIndexed)
    const hydratedExtraSourceResolutionFiles = extraSourceResolutionFiles.length
      ? await hydrateIndexedForIngest(extraSourceResolutionFiles)
      : []
    const ingest = await singlePassIngest({
      files: hydrated,
      pathsAlreadyNormalized: true,
      extraSourceResolutionFiles: hydratedExtraSourceResolutionFiles,
    })
    if (!ingest.ok) {
      const message = formatFilesystemError(ingest.message)
      pickerErrorStore.set(message)
      toast.error('Could not open project', { id: OPEN_PACKAGE_TOAST_ID, description: message, ...ERROR_TOAST_OPTIONS })
      return { ok: false, message }
    }

    pickerErrorStore.set(null)
    setActiveDatasetFolderName(folderName)

    await syncMorphoCoversForOpenedPackage(handle)
    await loadTagsForOpenedPackage(handle)
    await loadReferenceMorphospecies(handle)
    await fillDeviceNamesForOpenedPackage(handle)
    selectSentSpeciesListForOpenedPackage(handle)
    const morphoLinks = await migrateLegacyMorphoLinksInPackage({ packageHandle: handle })
    if (morphoLinks.importedCount > 0) {
      console.log('✅ openPackage: migrated morpho links', morphoLinks)
    }

    if (isMothboxNextPackageOpen()) {
      await savePackageSessionCacheFromStores({ folderName })
    }

    if (showSuccessToast) {
      toast.success('Project opened', {
        id: OPEN_PACKAGE_TOAST_ID,
        description: `Mothbox-next package · ${folderName}`,
        ...SUCCESS_TOAST_OPTIONS,
      })
    } else {
      toast.dismiss(OPEN_PACKAGE_TOAST_ID)
    }

    return { ok: true }
  } catch (err) {
    const message = formatFilesystemError(err)
    pickerErrorStore.set(message)
    toast.error('Could not open project', { id: OPEN_PACKAGE_TOAST_ID, description: message, ...ERROR_TOAST_OPTIONS })
    return { ok: false, message }
  }
}

/**
 * Deployments without a device name get the one their session folders give (the firmware's
 * `<deviceName>_<date>`; device-name-from-folders.ts), written into the records so exports and
 * collaborators see it. Without write access it is only shown. Never fails the open.
 */
async function fillDeviceNamesForOpenedPackage(handle: FileSystemDirectoryHandleLike) {
  const active = mothboxNextPackageStore.get()
  const loaded = active?.loaded
  if (!active || !loaded) return
  const { deployments, filled } = fillDeviceNamesFromSessionFolders({
    deployments: loaded.deployments,
    patches: loaded.patches,
    patchSources: loaded.patchSources,
  })
  if (!filled) return
  mothboxNextPackageStore.set({ ...active, loaded: { ...loaded, deployments } })
  try {
    const path = joinPackagePath(active.packageRoot, active.manifest.records.deployments ?? '02_records/deployments.ndjson')
    await writeTextFile(handle, path, serializePackageRows(deployments, fileKeyStyleForVersion(active.manifest.version)))
    console.log('✅ openPackage: device names from session folders', { filled })
  } catch (err) {
    console.warn('🚨 openPackage: could not save device names from session folders (shown only)', err)
  }
}

/** A collaborator export's species list is chosen for it, unless one is chosen already. In the background. */
function selectSentSpeciesListForOpenedPackage(handle: FileSystemDirectoryHandleLike) {
  const projectId = mothboxNextPackageStore.get()?.manifest.dataset_id
  if (!projectId) return
  void selectSentSpeciesListIfNoneChosen({ packageHandle: handle, projectId }).catch((err) =>
    console.warn('🚨 openPackage: could not choose the sent species list', err),
  )
}

/** Loads the package's morpho covers (seeding them once from the old browser-wide covers). Never fails the open. */
async function syncMorphoCoversForOpenedPackage(handle: FileSystemDirectoryHandleLike) {
  try {
    const patches = patchesStore.get()
    const covers = await syncMorphoCoversWithPackage({ packageHandle: handle, findPatch: (patchId) => patches[patchId] })
    if (covers.source === 'seeded') console.log('✅ openPackage: moved morpho covers into the project', covers)
  } catch (err) {
    console.warn('🚨 openPackage: could not load morpho covers', err)
  }
}

async function hydrateIndexedForIngest(
  indexed: Awaited<ReturnType<typeof collectIndexedFromDirectoryHandle>>,
) {
  const { hydrateIndexedHandleFiles } = await import('./files.fs')
  return hydrateIndexedHandleFiles(indexed)
}

function notifyCamelCaseMigration(result: CamelCaseMigrationResult) {
  if (result.status === 'migrated') {
    toast.success('Project files updated', {
      description: `${result.fileCount} files now use camelCase field names. Every file was checked against a backup, which was then removed.`,
    })
  } else if (result.status === 'failed') {
    toast.error('Could not update the project’s file format', {
      description: `${result.error}. ${
        result.restored ? 'The original files were put back; the project is unchanged.' : 'Some original files could not be put back.'
      }${result.backupPath ? ` A backup is kept in ${result.backupPath}/.` : ''}`,
      duration: Infinity,
    })
  }
}
