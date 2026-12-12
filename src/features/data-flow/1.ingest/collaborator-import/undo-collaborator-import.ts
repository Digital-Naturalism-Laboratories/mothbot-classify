/**
 * Undoing the last collaborator import. Each import leaves `import.json` in its backup
 * folder (`_backups/import-<time>/`), saying which files it wrote and how:
 * - an appended file (identifications, tags, cluster changes, …) loses exactly the lines
 *   the import added; anything appended since (a new identification, a tag) stays;
 * - a rewritten whole-file record (links, covers, deployments, …) goes back to its backup,
 *   but only if it hasn't changed since;
 * - `current-classifications.ndjson` is rebuilt from the identification files.
 * If any file changed in a way that can't be undone cleanly, nothing is touched and the
 * files are named. Species lists the import added stay (they're harmless).
 */
import { mothboxNextPackageStore } from '~/features/mothbox-next/active-package'
import { joinPackagePath } from '~/features/mothbox-next/package-paths'
import { fileKeyStyleForVersion } from '~/features/mothbox-next/file-keys'
import { parseClassificationRecords } from '~/features/mothbox-next/parse-package-records'
import { occurrenceIdByPatchFromRecords } from '~/features/mothbox-next/identifications'
import { buildCurrentClassificationsNdjson } from '~/features/mothbox-next/persist/rebuild-current-classifications'
import type { MergeWrite } from '~/features/mothbox-next/merge-collaborator-records'
import {
  fileExistsAt,
  getDirectoryAt,
  listNdjsonPathsInFolder,
  readTextFile,
  removeFileAt,
  writeTextFile,
  type FileSystemDirectoryHandleLike,
} from '~/utils/fs-directory-handle'
import { BACKUPS_DIR } from '../combine-project-packages'

export const IMPORT_BACKUP_MANIFEST = 'import.json'

export type ImportBackupManifest = {
  format: 'mothbox-import-backup'
  version: 1
  importedAt: string
  importedBy?: string
  from?: string
  files: Array<{
    path: string
    kind: MergeWrite['kind']
    /** False: the import created the file. */
    existed: boolean
    keptLength?: number
    writtenLength: number
    writtenHash: string
  }>
  speciesListsAdded?: string[]
  undoneAt?: string
}

/** FNV-1a over the text: enough to tell whether a file changed since the import wrote it. */
export function textHash(text: string): string {
  let hash = 0x811c9dc5
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0).toString(16).padStart(8, '0')
}

export function importBackupManifest(params: {
  writes: readonly MergeWrite[]
  existed: ReadonlySet<string>
  importedAt: string
  importedBy?: string
  from?: string
}): ImportBackupManifest {
  return {
    format: 'mothbox-import-backup',
    version: 1,
    importedAt: params.importedAt,
    ...(params.importedBy ? { importedBy: params.importedBy } : {}),
    ...(params.from ? { from: params.from } : {}),
    files: params.writes.map((write) => ({
      path: write.path,
      kind: write.kind,
      existed: params.existed.has(write.path),
      ...(write.keptLength !== undefined ? { keptLength: write.keptLength } : {}),
      writtenLength: write.text.length,
      writtenHash: textHash(write.text),
    })),
  }
}

export type UndoPlan =
  | { ok: true; writes: Array<{ path: string; text: string | null }>; rebuildDeterminations: boolean }
  | { ok: false; changed: string[] }

/**
 * What to write to take an import back out (`text: null` removes a file the import made).
 * `current` holds each file as it is now (null when gone); `backup` the replaced files' backups.
 */
export function planUndo(params: {
  manifest: ImportBackupManifest
  current: Record<string, string | null>
  backup: Record<string, string | null>
}): UndoPlan {
  const writes: Array<{ path: string; text: string | null }> = []
  const changed: string[] = []
  let rebuildDeterminations = false
  for (const file of params.manifest.files) {
    if (file.kind === 'derived') {
      rebuildDeterminations = true
      continue
    }
    const now = params.current[file.path] ?? null
    if (now === null) {
      changed.push(file.path)
      continue
    }
    if (file.kind === 'append') {
      const written = now.slice(0, file.writtenLength)
      if (written.length !== file.writtenLength || textHash(written) !== file.writtenHash) {
        changed.push(file.path)
        continue
      }
      const text = now.slice(0, file.keptLength ?? 0) + now.slice(file.writtenLength)
      writes.push({ path: file.path, text: !file.existed && !text ? null : text })
      continue
    }
    if (now.length !== file.writtenLength || textHash(now) !== file.writtenHash) {
      changed.push(file.path)
      continue
    }
    if (!file.existed) writes.push({ path: file.path, text: null })
    else {
      const backup = params.backup[file.path]
      if (backup === null || backup === undefined) changed.push(file.path)
      else writes.push({ path: file.path, text: backup })
    }
  }
  return changed.length ? { ok: false, changed } : { ok: true, writes, rebuildDeterminations }
}

/** The latest import's backup folder (package-relative) and what it says, unless undone. */
export async function findLastImport(
  root: FileSystemDirectoryHandleLike,
): Promise<{ folder: string; manifest: ImportBackupManifest } | null> {
  const packageRoot = mothboxNextPackageStore.get()?.packageRoot ?? ''
  const backups = await getDirectoryAt(root, joinPackagePath(packageRoot, BACKUPS_DIR)).catch(() => null)
  if (!backups?.entries) return null
  const names: string[] = []
  for await (const [name, handle] of backups.entries()) {
    if (handle?.kind === 'directory' && name.startsWith('import-')) names.push(name)
  }
  const latest = names.sort().pop()
  if (!latest) return null
  const folder = `${BACKUPS_DIR}/${latest}`
  try {
    const manifest = JSON.parse(await readTextFile(root, joinPackagePath(packageRoot, `${folder}/${IMPORT_BACKUP_MANIFEST}`)))
    if (manifest?.format !== 'mothbox-import-backup' || manifest.undoneAt) return null
    return { folder, manifest }
  } catch {
    return null
  }
}

export type UndoResult = { ok: true; from?: string } | { ok: false; changed?: string[]; message: string }

/** Takes the last import back out of the open project (the caller reopens it). */
export async function undoLastCollaboratorImport(root: FileSystemDirectoryHandleLike): Promise<UndoResult> {
  const active = mothboxNextPackageStore.get()
  if (!active?.loaded) return { ok: false, message: 'Open the project first.' }
  const last = await findLastImport(root)
  if (!last) return { ok: false, message: 'There is no import to undo.' }
  const at = (path: string) => joinPackagePath(active.packageRoot, path)

  const current: Record<string, string | null> = {}
  const backup: Record<string, string | null> = {}
  for (const file of last.manifest.files) {
    if (file.kind === 'derived') continue
    current[file.path] = (await fileExistsAt(root, at(file.path))) ? await readTextFile(root, at(file.path)) : null
    if (file.kind === 'replace' && file.existed) {
      const backupPath = at(`${last.folder}/${file.path}`)
      backup[file.path] = (await fileExistsAt(root, backupPath)) ? await readTextFile(root, backupPath) : null
    }
  }

  const plan = planUndo({ manifest: last.manifest, current, backup })
  if (!plan.ok) {
    return {
      ok: false,
      changed: plan.changed,
      message: `These files changed since the import, so it can't be undone cleanly: ${plan.changed.join(', ')}. The backup is in ${last.folder}/.`,
    }
  }

  for (const write of plan.writes) {
    if (write.text === null) await removeFileAt(root, at(write.path))
    else await writeTextFile(root, at(write.path), write.text)
  }

  const currentPath = active.manifest.records.current_classifications
  if (plan.rebuildDeterminations && currentPath) {
    const folder = (active.manifest.folders.classifications || '03_classifications').replace(/^\/+|\/+$/g, '')
    const files: Array<{ path: string; rows: ReturnType<typeof parseClassificationRecords> }> = []
    for (const path of await listNdjsonPathsInFolder(root, at(folder))) {
      files.push({ path, rows: parseClassificationRecords(await readTextFile(root, path)) })
    }
    await writeTextFile(
      root,
      at(currentPath),
      buildCurrentClassificationsNdjson({
        classificationFiles: files,
        occurrenceIdByPatch: occurrenceIdByPatchFromRecords(active.loaded.patches),
        style: fileKeyStyleForVersion(active.manifest.version),
      }),
    )
  }

  await writeTextFile(
    root,
    at(`${last.folder}/${IMPORT_BACKUP_MANIFEST}`),
    JSON.stringify({ ...last.manifest, undoneAt: new Date().toISOString() }, null, 2) + '\n',
  )
  return { ok: true, ...(last.manifest.from ? { from: last.manifest.from } : {}) }
}
