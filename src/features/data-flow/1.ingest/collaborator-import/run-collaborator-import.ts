/**
 * Importing a collaborator's changes into the open project (plan-import-merge.md):
 *   1. read their copy's records (a zip or a folder; images are never read);
 *   2. read this project's records from disk and merge in memory (merge-collaborator-records.ts);
 *   3. after the person confirms: copy every file about to change to
 *      `_backups/import-<time>/` and check each copy byte for byte, then write;
 *   4. add species lists they sent that this computer doesn't have;
 *   5. reopen the project, so everything shown comes from the merged files.
 * Nothing is written before step 3, and a failed backup stops the import there.
 */
import { mothboxNextPackageStore } from '~/features/mothbox-next/active-package'
import { parseDatasetManifest } from '~/features/mothbox-next/dataset-manifest'
import { joinPackagePath } from '~/features/mothbox-next/package-paths'
import {
  mergeCollaboratorRecords,
  type DisagreementChoice,
  recordFilesTheMergeReads,
  type MergePlan,
  type MergeSide,
  type RecordTexts,
} from '~/features/mothbox-next/merge-collaborator-records'
import { currentHumanClassifierId, currentHumanIdentifierName } from '~/features/mothbox-next/human-classifier-id'
import { speciesListsStore } from '~/features/data-flow/2.identify/species-list.store'
import { gbifSidecarPathForCsv } from '~/models/taxonomy/species-list-source'
import {
  fileExistsAt,
  readFileBlob,
  readTextFile,
  writeBlobFile,
  writeTextFile,
  type FileSystemDirectoryHandleLike,
} from '~/utils/fs-directory-handle'
import { BACKUPS_DIR, backupStamp, readBytes, writeChecked } from '../combine-project-packages'
import { chooseFileNameInSpeciesFolder, isSameFile } from '../add-species-list-from-file'
import { COPIED_SPECIES_LISTS_DIR, loadWorkspaceSpeciesLists } from '../load-workspace-species-lists'
import { ZIP_SPECIES_LISTS_DIR } from '~/features/data-flow/4.export/package-zip/plan-package-zip'
import type { CollaboratorSource } from './collaborator-source'
import type { ClassificationRecord } from '~/features/mothbox-next/records'
import { flushDerivedPackageFiles } from '~/features/mothbox-next/persist/derived-package-files'
import { IMPORT_BACKUP_MANIFEST, importBackupManifest } from './undo-collaborator-import'

const RECORDS_FOLDER = '02_records'

export type TheirSide = MergeSide & {
  exportedAt?: string
  /** Who exported the copy (their name in Classify), from export-report.json. */
  exportedBy?: string
  /** Species list files in their copy (`_specieslists/…csv`). */
  speciesListPaths: string[]
}

export type SpeciesListToAdd = { path: string; fileName: string; size: number }

export type PreparedImport = {
  source: CollaboratorSource
  theirs: TheirSide
  plan: MergePlan
  /** Lists in their copy that aren't on this computer yet. */
  speciesListsToAdd: SpeciesListToAdd[]
}

/** Reads the records of a collaborator's copy. */
export async function readTheirSide(source: CollaboratorSource): Promise<TheirSide> {
  const manifestText = await source.readText('dataset.json')
  let manifest: ReturnType<typeof parseDatasetManifest> = null
  try {
    manifest = manifestText ? parseDatasetManifest(JSON.parse(manifestText)) : null
  } catch {
    manifest = null
  }
  if (!manifest) throw new Error(`${source.label} has a dataset.json Classify can't read (or one from a newer Classify).`)

  const texts: RecordTexts = {}
  const classifications = (manifest.folders.classifications || '03_classifications').replace(/^\/+|\/+$/g, '')
  const wanted = new Set(recordFilesTheMergeReads(manifest))
  for (const path of await source.listFiles(RECORDS_FOLDER)) {
    if (!wanted.has(path)) continue
    const text = await source.readText(path)
    if (text !== null) texts[path] = text
  }
  for (const path of await source.listFiles(classifications)) {
    // Machine identifications are Process's and never taken: don't read them (they can be 100 MB).
    if (!path.endsWith('.ndjson') || path.endsWith('/_bot.ndjson')) continue
    const text = await source.readText(path)
    if (text !== null) texts[path] = text
  }

  let exportedAt: string | undefined
  let exportedBy: string | undefined
  try {
    const report = JSON.parse((await source.readText('export-report.json')) ?? '{}') as { exportedAt?: unknown; exportedBy?: unknown }
    if (typeof report.exportedAt === 'string') exportedAt = report.exportedAt
    if (typeof report.exportedBy === 'string' && report.exportedBy.trim()) exportedBy = report.exportedBy.trim()
  } catch {
    exportedAt = undefined
  }

  const speciesListPaths = (await source.listFiles(ZIP_SPECIES_LISTS_DIR)).filter((path) => /\.(csv|tsv)$/i.test(path))
  return { manifest, texts, ...(exportedAt ? { exportedAt } : {}), ...(exportedBy ? { exportedBy } : {}), speciesListPaths }
}

/**
 * Reads this project's record files from disk (by package-relative path): the ones the
 * merge reads, and the identification files their copy would append to. The other
 * identification files (the machine's can be 100 MB) come parsed from the open project.
 */
export async function readMySide(
  root: FileSystemDirectoryHandleLike,
  theirs: TheirSide,
): Promise<MergeSide & { packageRoot: string; classificationFiles: Array<{ path: string; rows: ClassificationRecord[] }> }> {
  const active = mothboxNextPackageStore.get()
  if (!active?.loaded) throw new Error('Open the project first.')
  const { manifest, packageRoot } = active
  const relative = (path: string) => {
    const clean = path.replaceAll('\\', '/').replace(/^\.?\/+/, '')
    const prefix = packageRoot.replace(/^\.?\/+|\/+$/g, '')
    return prefix && clean.startsWith(`${prefix}/`) ? clean.slice(prefix.length + 1) : clean
  }
  const texts: RecordTexts = {}
  // Only the record files the merge reads (not patches or patch sources: those can be
  // hundreds of MB), and every identification file.
  for (const rel of recordFilesTheMergeReads(manifest)) {
    const full = joinPackagePath(packageRoot, rel)
    if (await fileExistsAt(root, full)) texts[rel] = await readTextFile(root, full)
  }
  const classifications = (manifest.folders.classifications || '03_classifications').replace(/^\/+|\/+$/g, '')
  const theirFolder = (theirs.manifest.folders.classifications || '03_classifications').replace(/^\/+|\/+$/g, '')
  for (const path of Object.keys(theirs.texts)) {
    if (!path.startsWith(`${theirFolder}/`)) continue
    const name = path.slice(theirFolder.length + 1)
    if (name === '_bot.ndjson' || name.includes('/')) continue
    const mine = `${classifications}/${name}`
    if (await fileExistsAt(root, joinPackagePath(packageRoot, mine))) texts[mine] = await readTextFile(root, joinPackagePath(packageRoot, mine))
  }
  const classificationFiles = active.loaded.classificationFiles.map((file) => ({ path: relative(file.path), rows: file.rows }))
  return { manifest, texts, packageRoot, classificationFiles }
}

/** Reads both sides and merges them in memory. Writes nothing. */
export async function prepareCollaboratorImport(params: {
  root: FileSystemDirectoryHandleLike
  source: CollaboratorSource
  useTheirs?: ReadonlySet<string>
  /** Where identifications disagree: tag them (default), keep the one here, or take theirs. */
  disagreements?: DisagreementChoice
  workspace?: FileSystemDirectoryHandleLike | null
  /** Already read (when re-planning with different choices). */
  theirs?: TheirSide
}): Promise<PreparedImport> {
  const { root, source } = params
  // Saves waiting to write the derived files land first, so the merge sees the files as they are.
  await flushDerivedPackageFiles()
  const active = mothboxNextPackageStore.get()
  if (!active?.loaded) throw new Error('Open the project first.')
  const theirs = params.theirs ?? (await readTheirSide(source))
  const mine = await readMySide(root, theirs)
  const plan = mergeCollaboratorRecords({
    mine: { ...mine, patches: active.loaded.patches },
    theirs,
    importerName: currentHumanIdentifierName(),
    importerClassifierId: currentHumanClassifierId(),
    sourceLabel: source.label,
    theirExportedAt: theirs.exportedAt,
    useTheirs: params.useTheirs,
    disagreements: params.disagreements,
  })
  const speciesListsToAdd = params.workspace ? await speciesListsNotHere({ source, theirs, workspace: params.workspace }) : []
  return { source, theirs, plan, speciesListsToAdd }
}

/** Their species lists this computer doesn't have (same name and same contents counts as had). */
async function speciesListsNotHere(params: {
  source: CollaboratorSource
  theirs: TheirSide
  workspace: FileSystemDirectoryHandleLike
}): Promise<SpeciesListToAdd[]> {
  const loaded = Object.values(speciesListsStore.get() || {})
  const out: SpeciesListToAdd[] = []
  for (const path of params.theirs.speciesListPaths) {
    const file = await params.source.readFile(path)
    if (!file) continue
    const fileName = path.split('/').pop() ?? path
    let have = false
    for (const list of loaded) {
      if (list.fileName !== fileName || !list.sourcePath) continue
      const mineFile = await readFileBlob(params.workspace, list.sourcePath).catch(() => null)
      if (mineFile && (await isSameFile(mineFile, file))) {
        have = true
        break
      }
    }
    if (!have) {
      const existing = await readFileBlob(params.workspace, `${COPIED_SPECIES_LISTS_DIR}/${fileName}`).catch(() => null)
      have = !!existing && (await isSameFile(existing, file))
    }
    if (!have) out.push({ path, fileName, size: file.size })
  }
  return out
}

export type AppliedImport = { written: string[]; backupFolder: string | null; speciesListsAdded: string[] }

/**
 * Writes a prepared import: backs up every file about to change (checked), then writes.
 * The plan must have been made from the files as they are now (prepare again first).
 */
export async function applyCollaboratorImport(params: {
  root: FileSystemDirectoryHandleLike
  prepared: PreparedImport
  workspace?: FileSystemDirectoryHandleLike | null
  addSpeciesLists?: boolean
  now?: Date
}): Promise<AppliedImport> {
  const { root, prepared } = params
  const packageRoot = mothboxNextPackageStore.get()?.packageRoot ?? ''
  const at = (path: string) => joinPackagePath(packageRoot, path)
  const writes = prepared.plan.writes

  let backupFolder: string | null = null
  if (writes.length) {
    const now = params.now ?? new Date()
    backupFolder = joinPackagePath(packageRoot, `${BACKUPS_DIR}/${backupStamp(now, 'import')}`)
    const existed = new Set<string>()
    for (const write of writes) {
      if (!(await fileExistsAt(root, at(write.path)))) continue
      existed.add(write.path)
      const bytes = await readBytes(root, at(write.path))
      await writeChecked(root, `${backupFolder}/${write.path}`, bytes, write.path)
    }
    // What this import writes, for Undo (written before the files, so an interrupted
    // import can still be undone).
    const manifest = importBackupManifest({
      writes,
      existed,
      importedAt: now.toISOString(),
      importedBy: currentHumanIdentifierName(),
      from: prepared.source.label,
    })
    await writeTextFile(root, `${backupFolder}/${IMPORT_BACKUP_MANIFEST}`, JSON.stringify(manifest, null, 2) + '\n')
    for (const write of writes) await writeTextFile(root, at(write.path), write.text)
  }

  const speciesListsAdded: string[] = []
  if (params.addSpeciesLists && params.workspace && prepared.speciesListsToAdd.length) {
    for (const list of prepared.speciesListsToAdd) {
      const file = await prepared.source.readFile(list.path)
      if (!file) continue
      const named = new File([file], list.fileName, { type: file.type })
      const fileName = await chooseFileNameInSpeciesFolder({ root: params.workspace, file: named })
      const target = `${COPIED_SPECIES_LISTS_DIR}/${fileName}`
      const existing = await readFileBlob(params.workspace, target).catch(() => null)
      if (!existing || !(await isSameFile(existing, named))) await writeBlobFile(params.workspace, target, named)
      const sidecar = await prepared.source.readFile(gbifSidecarPathForCsv(list.path))
      if (sidecar) await writeBlobFile(params.workspace, gbifSidecarPathForCsv(target), sidecar)
      speciesListsAdded.push(fileName)
    }
    if (speciesListsAdded.length) await loadWorkspaceSpeciesLists()
  }

  return { written: writes.map((write) => write.path), backupFolder, speciesListsAdded }
}
