/**
 * Offers, and runs, the rewrite of a project's record files when they name its
 * deployments and nights differently from its folders (what changes:
 * mothbox-next/rewrite-night-records.ts).
 *
 * Order, so nothing is lost at any point:
 *   1. read the record files that name nights: patches, camera days, deployments,
 *      sessions and morphospecies covers;
 *   2. work out the new files in memory and check them: every patch kept, each in the
 *      night it's shown in, and opening the project with the new files gives the same
 *      nights. On any problem nothing is written;
 *   3. copy each file that will change to `_backups/night-records-<time>/`, checking
 *      every copy byte for byte;
 *   4. write the new files, patches last, checking each after writing.
 * If it stops between files, opening the project still shows every patch in its night
 * (opening fills in what the files lack), and the backup holds the originals.
 */
import { toast } from 'sonner'
import { fileExistsAt, type FileSystemDirectoryHandleLike } from '~/utils/fs-directory-handle'
import { parseNdjson } from '~/features/mothbox-next/incremental-nights'
import { fileKeyStyleForVersion } from '~/features/mothbox-next/file-keys'
import { PACKAGE_SESSIONS_RECORD } from '~/features/mothbox-next/sessions'
import { PACKAGE_MORPHO_COVERS_RECORD } from '~/features/mothbox-next/morpho-covers-package'
import type { MothboxNextDatasetManifest } from '~/features/mothbox-next/dataset-manifest'
import type { CameraDayRecord, PatchRecord } from '~/features/mothbox-next/records'
import {
  checkRewrittenNightRecords,
  outdatedNightRecordsStore,
  rewriteNightRecordFiles,
  type NightRecordsRewrite,
  type NightRecordTexts,
  type OutdatedNightRecords,
} from '~/features/mothbox-next/rewrite-night-records'
import { BACKUPS_DIR, backupStamp, readBytes, writeChecked } from './combine-project-packages'

const TOAST_ID = 'outdated-night-records'

type FileKey = keyof NightRecordTexts

function nightRecordPaths(manifest: MothboxNextDatasetManifest): Record<FileKey, string> {
  return {
    patches: manifest.records.patches,
    cameraDays: manifest.records.camera_days ?? '02_records/camera-days.ndjson',
    deployments: manifest.records.deployments ?? '02_records/deployments.ndjson',
    sessions: manifest.records.sessions ?? PACKAGE_SESSIONS_RECORD,
    morphoCovers: PACKAGE_MORPHO_COVERS_RECORD,
  }
}

export async function updateNightRecordFiles(params: {
  /** The package folder (`<project>/_processed` for a project). */
  packageDir: FileSystemDirectoryHandleLike
  manifest: MothboxNextDatasetManifest
  outdated: OutdatedNightRecords
  now?: Date
}): Promise<{ rewrite: NightRecordsRewrite; backupPath: string }> {
  const { packageDir, manifest, outdated } = params
  const paths = nightRecordPaths(manifest)
  const decoder = new TextDecoder()

  // 1. Read. Only patches must exist; a missing file reads as empty.
  const bytes: Partial<Record<FileKey, Uint8Array>> = {}
  for (const key of Object.keys(paths) as FileKey[]) {
    if (key !== 'patches' && !(await fileExistsAt(packageDir, paths[key]))) continue
    bytes[key] = await readBytes(packageDir, paths[key])
  }
  const text = (key: FileKey) => (bytes[key] ? decoder.decode(bytes[key]) : '')
  const before: NightRecordTexts = {
    patches: text('patches'),
    cameraDays: text('cameraDays'),
    deployments: text('deployments'),
    ...(bytes.sessions ? { sessions: text('sessions') } : {}),
    ...(bytes.morphoCovers ? { morphoCovers: text('morphoCovers') } : {}),
  }

  // 2. Work out the new files and check them.
  const rewrite = rewriteNightRecordFiles({ texts: before, plan: outdated.plan, style: fileKeyStyleForVersion(manifest.version) })
  const problems = checkRewrittenNightRecords({ before, rewrite, plan: outdated.plan })
  if (!problems.length) {
    const patches = parseNdjson<PatchRecord>(rewrite.texts.patches)
    const cameraDays = parseNdjson<CameraDayRecord>(rewrite.texts.cameraDays)
    const nightIds = new Set(cameraDays.map((night) => night.camera_day_id))
    let moved = 0
    outdated.nightsShownFor(patches, cameraDays).forEach((patch, index) => {
      const night = patch.camera_day_id
      if (night !== patches[index]?.camera_day_id || (night && !nightIds.has(night))) moved++
    })
    if (moved) problems.push(`Opening the project with the new files would still move ${moved.toLocaleString()} patches.`)
  }
  if (problems.length) throw new Error(`Nothing was changed. ${problems.join(' ')}`)
  if (!rewrite.changed.length) return { rewrite, backupPath: '' }

  // 3. Back up every file that will change.
  const backupPath = `${BACKUPS_DIR}/${backupStamp(params.now, 'night-records')}`
  for (const key of rewrite.changed) {
    const original = bytes[key]
    if (original) await writeChecked(packageDir, `${backupPath}/${paths[key]}`, original, paths[key])
  }

  // 4. Write, patches last.
  const encoder = new TextEncoder()
  for (const key of rewrite.changed) {
    await writeChecked(packageDir, paths[key], encoder.encode(rewrite.texts[key] ?? ''), paths[key])
  }
  return { rewrite, backupPath }
}

function count(n: number, word: string) {
  return `${n.toLocaleString()} ${word}${n === 1 ? '' : 's'}`
}

/** After a project opens: offers to update its record files when they're outdated. */
export function offerNightRecordsUpdate(params: { folderName: string }): boolean {
  const outdated = outdatedNightRecordsStore.get()
  if (!outdated) {
    toast.dismiss(TOAST_ID)
    return false
  }
  const shown = `${count(outdated.plan.deployments.length, 'deployment')} and ${count(outdated.plan.cameraDays.length, 'session')}`
  const inFiles = `${count(outdated.deploymentsInFiles, 'deployment')} and ${count(outdated.nightsInFiles, 'session')}`
  toast.info('Record files use older deployment names', {
    id: TOAST_ID,
    description: `Classify shows ${shown} from the folders, but the record files (used by exports) list ${inFiles}. Update the files to match? Identifications aren't touched, and the old files are kept in _backups.`,
    duration: Infinity,
    action: { label: 'Update records', onClick: () => void runNightRecordsUpdate(params.folderName) },
  })
  return true
}

async function runNightRecordsUpdate(folderName: string) {
  const [{ resolveOpenPackageIO }, { ensureReadWritePermission }, { openDatasetByFolderName }] = await Promise.all([
    import('./check-for-new-nights'),
    import('~/features/data-flow/3.persist/files.persistence'),
    import('./open-dataset-by-folder'),
  ])
  const outdated = outdatedNightRecordsStore.get()
  const resolved = await resolveOpenPackageIO()
  if (!outdated || !resolved?.active.manifest) {
    toast.error('Could not update the record files', {
      id: TOAST_ID,
      description: 'Open the project again and retry.',
      duration: 8000,
      action: undefined,
    })
    return
  }

  toast.loading('Updating record files…', { id: TOAST_ID, description: 'Backing up, then rewriting.', action: undefined })
  try {
    if (!(await ensureReadWritePermission(resolved.packageDir as never))) {
      toast.error('Write access is needed to update the records', {
        id: TOAST_ID,
        description: 'Grant access to the project folder and try again.',
        duration: 8000,
        action: undefined,
      })
      return
    }
    const { rewrite, backupPath } = await updateNightRecordFiles({
      packageDir: resolved.packageDir,
      manifest: resolved.active.manifest,
      outdated,
    })
    await openDatasetByFolderName({ folderName, showSuccessToast: false })
    const folder = (resolved.packageDir as { name?: string }).name
    toast.success('Record files updated', {
      id: TOAST_ID,
      description: `${count(rewrite.deploymentsAfter, 'deployment')} and ${count(rewrite.nightsAfter, 'session')}, as Classify shows them. The old files are in ${folder ? `${folder}/` : ''}${backupPath}.`,
      duration: 10000,
      action: undefined,
    })
  } catch (err) {
    console.warn('🚨 updateNightRecords: failed', err)
    toast.error('Could not update the record files', {
      id: TOAST_ID,
      description: err instanceof Error ? err.message : 'Unknown error.',
      duration: Infinity,
      action: undefined,
    })
  }
}
