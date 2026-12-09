/**
 * Combines a project's older per-folder packages into one at `<project>/_processed`
 * (see mothbox-next/combine-project-records.ts for what changes in the records).
 *
 * Order, so a stop at any point loses nothing:
 *   1. copy each folder's dataset.json and record files to
 *      `_processed/_backups/combine-<time>/<folder>/`, checking every copy byte for byte;
 *   2. combine them in memory (on a problem, e.g. a patch in two folders, the backup
 *      just made is removed and nothing else has changed);
 *   3. note what is about to be written in `_processed/mothbox-combine-journal.json`;
 *   4. write the combined record files, then dataset.json last;
 *   5. remove each folder's old record folders and then its dataset.json (their
 *      backups stay), and the journal.
 *
 * *signal* can stop it during steps 1–2, between files: nothing in the project has
 * changed yet, and the half-made backup is removed. From step 3 on it always finishes.
 * If the browser closes mid-way instead, `finishInterruptedCombine` (run when the
 * folder is next scanned) puts the project back as it was, or finishes tidying, using
 * the journal and the backup.
 *
 * Memory: a big project's records can be a gigabyte of text, and a Chrome tab has
 * about 4 GB of heap. Each file is read once, as bytes; the backup is written from
 * those bytes and checked against them; the text is decoded once for the combine and
 * let go before the combined files are written.
 */
import { combineProjectRecords, type SubPackageRecords } from '~/features/mothbox-next/combine-project-records'
import { manifestFromFile } from '~/features/mothbox-next/file-keys'
import {
  fileExistsAt,
  getDirectoryAt,
  readFileBlob,
  removeFileAt,
  writeBlobFile,
  writeTextFile,
  type FileSystemDirectoryHandleLike,
} from '~/utils/fs-directory-handle'

type DirectoryHandleWithIter = FileSystemDirectoryHandleLike & {
  getDirectoryHandle?: (name: string, opts?: { create?: boolean }) => Promise<FileSystemDirectoryHandleLike>
  entries?: () => AsyncIterable<[string, { kind?: string }]>
  removeEntry?: (name: string, opts?: { recursive?: boolean }) => Promise<void>
}

const RECORD_FOLDERS = ['02_records', '03_classifications']
const PACKAGE_FILES = ['dataset.json', 'adapter-report.json']
export const BACKUPS_DIR = '_backups'
export const COMBINE_JOURNAL_FILE = 'mothbox-combine-journal.json'
/** The backup folder for records the project already had at `_processed` itself. */
const OWN_RECORDS_BACKUP = '_project'
/** Files in flight at once: overlaps disk latency without holding much in memory. */
const FILE_CONCURRENCY = 4

/** Folders directly inside `_processed` that hold their own package (dataset.json). */
export async function findSubPackages(
  processed: FileSystemDirectoryHandleLike,
): Promise<Array<{ folder: string; handle: DirectoryHandleWithIter }>> {
  const found: Array<{ folder: string; handle: DirectoryHandleWithIter }> = []
  const dir = processed as DirectoryHandleWithIter
  if (!dir.entries) return found
  for await (const [name, handle] of dir.entries()) {
    if (handle?.kind !== 'directory' || name.startsWith('.') || name === BACKUPS_DIR) continue
    if (await fileExistsAt(handle as FileSystemDirectoryHandleLike, 'dataset.json')) {
      found.push({ folder: name, handle: handle as DirectoryHandleWithIter })
    }
  }
  return found.sort((a, b) => a.folder.localeCompare(b.folder))
}

async function listFiles(dir: DirectoryHandleWithIter, folder: string): Promise<string[]> {
  let sub: DirectoryHandleWithIter | undefined
  try {
    sub = (await dir.getDirectoryHandle?.(folder, { create: false })) as DirectoryHandleWithIter
  } catch {
    return []
  }
  const names: string[] = []
  if (!sub?.entries) return names
  for await (const [name, handle] of sub.entries()) {
    if (handle?.kind === 'file' && !name.startsWith('.')) names.push(`${folder}/${name}`)
  }
  return names.sort()
}

/** A package's own files (dataset.json, adapter-report.json, record files) that exist. */
async function listPackageFiles(dir: DirectoryHandleWithIter): Promise<string[]> {
  const paths: string[] = []
  for (const name of PACKAGE_FILES) if (await fileExistsAt(dir, name)) paths.push(name)
  for (const folder of RECORD_FOLDERS) for (const path of await listFiles(dir, folder)) paths.push(path)
  return paths
}

/** A backup folder name, e.g. `combine-20261128-093600`. */
export function backupStamp(now = new Date(), kind = 'combine') {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${kind}-${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`
}

export async function readBytes(dir: FileSystemDirectoryHandleLike, path: string): Promise<Uint8Array> {
  return new Uint8Array(await (await readFileBlob(dir, path)).arrayBuffer())
}

function sameBytes(a: Uint8Array, b: Uint8Array) {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false
  return true
}

/** Writes *bytes* to *path* and reads them back; throws if the copy differs. */
export async function writeChecked(dir: FileSystemDirectoryHandleLike, path: string, bytes: Uint8Array, what: string) {
  await writeBlobFile(dir, path, new Blob([bytes]))
  if (!sameBytes(await readBytes(dir, path), bytes)) throw new Error(`The copy of ${what} could not be checked.`)
}

/** Runs *worker* over *items*, a few at a time; stops at the first error or when *signal* is aborted. */
async function forEachLimited<T>(items: T[], worker: (item: T) => Promise<void>, signal?: AbortSignal) {
  let next = 0
  let failed: unknown = null
  const runners = Array.from({ length: Math.min(FILE_CONCURRENCY, items.length) }, async () => {
    while (next < items.length && failed === null) {
      const item = items[next++]!
      try {
        signal?.throwIfAborted()
        await worker(item)
      } catch (err) {
        failed ??= err
      }
    }
  })
  await Promise.all(runners)
  if (failed !== null) throw failed
}

export type CombineStep = 'read' | 'backup' | 'write' | 'remove'

export type CombineProgress = {
  step: CombineStep
  message: string
  done?: number
  total?: number
}

/** Steps 1–2 can be stopped; from step 3 on the combine always finishes. */
export const STOPPABLE_COMBINE_STEPS: ReadonlySet<CombineStep> = new Set(['read', 'backup'])

export type CombineProjectResult = {
  folders: string[]
  patches: number
  backupPath: string
}

type CombineJournal = {
  format: 'mothbox-combine-journal'
  formatVersion: 1
  /** `writing`: combined files may be half written. `tidying`: they are all written. */
  phase: 'writing' | 'tidying'
  backupPath: string
  folders: string[]
  /** Every file the combine writes at `_processed`, dataset.json last. */
  writes: string[]
}

async function writeJournal(processed: FileSystemDirectoryHandleLike, journal: Omit<CombineJournal, 'format' | 'formatVersion'>) {
  const full: CombineJournal = { format: 'mothbox-combine-journal', formatVersion: 1, ...journal }
  await writeTextFile(processed, COMBINE_JOURNAL_FILE, JSON.stringify(full, null, 2) + '\n')
}

async function readJournal(processed: FileSystemDirectoryHandleLike): Promise<CombineJournal | null> {
  if (!(await fileExistsAt(processed, COMBINE_JOURNAL_FILE))) return null
  try {
    const parsed = JSON.parse(await (await readFileBlob(processed, COMBINE_JOURNAL_FILE)).text()) as CombineJournal
    if (parsed?.format !== 'mothbox-combine-journal' || !Array.isArray(parsed.writes) || !Array.isArray(parsed.folders)) return null
    return parsed
  } catch {
    return null
  }
}

export async function combineProjectPackages(params: {
  processed: FileSystemDirectoryHandleLike
  projectName: string
  onProgress?: (progress: CombineProgress) => void
  signal?: AbortSignal
}): Promise<CombineProjectResult | null> {
  const { processed, projectName, onProgress, signal } = params
  const subs = await findSubPackages(processed)
  if (!subs.length) return null // already one project
  // Projects merged into one that already has records: its own records join in,
  // with nothing put in front of their paths.
  const sources: Array<{ folder: string; handle: DirectoryHandleWithIter }> = [...subs]
  if (await fileExistsAt(processed, 'dataset.json')) sources.unshift({ folder: '', handle: processed as DirectoryHandleWithIter })

  // List first, so progress can count files.
  const listed: Array<{ folder: string; handle: DirectoryHandleWithIter; paths: string[] }> = []
  for (const { folder, handle } of sources) {
    signal?.throwIfAborted()
    onProgress?.({ step: 'read', message: `Listing ${folder || projectName} records` })
    listed.push({ folder, handle, paths: await listPackageFiles(handle) })
  }
  const total = listed.reduce((sum, l) => sum + l.paths.length, 0)

  // 1. Back up each file from the bytes read, check the copy, and decode the text once.
  const stamp = backupStamp()
  const backupPath = `${BACKUPS_DIR}/${stamp}`
  let records: SubPackageRecords[] = []
  let combined: ReturnType<typeof combineProjectRecords>
  try {
    let done = 0
    const decoder = new TextDecoder()
    for (const { folder, handle, paths } of listed) {
      const message = `Backing up and reading ${folder || projectName}`
      const files: Record<string, string> = {}
      let manifestText = ''
      await forEachLimited(
        paths,
        async (path) => {
          const bytes = await readBytes(handle, path)
          await writeChecked(processed, `${backupPath}/${folder || OWN_RECORDS_BACKUP}/${path}`, bytes, `${folder || projectName}/${path}`)
          if (path === 'dataset.json') manifestText = decoder.decode(bytes)
          else if (path !== 'adapter-report.json') files[path] = decoder.decode(bytes)
          onProgress?.({ step: 'backup', message, done: ++done, total })
        },
        signal,
      )
      records.push({ folder, manifestText, files })
    }

    // 2. Combine (throws if the folders can't be combined; the backup is then removed).
    signal?.throwIfAborted()
    onProgress?.({ step: 'backup', message: 'Combining records in memory' })
    combined = combineProjectRecords({ projectName, subPackages: records })
  } catch (err) {
    await removeUnfinishedBackup(processed, stamp)
    throw err
  }
  // The folders' text isn't needed any more; let it go before writing the combined files.
  records = []

  // 3. Note what is about to change, so an interrupted combine can be put right.
  const writes = [...Object.keys(combined.files), 'dataset.json']
  const folders = subs.map((s) => s.folder)
  await writeJournal(processed, { phase: 'writing', backupPath, folders, writes })

  // 4. Write the project's records; dataset.json last. Not stoppable from here on.
  let written = 0
  const message = 'Writing the project records'
  await forEachLimited(Object.keys(combined.files), async (path) => {
    await writeTextFile(processed, path, combined.files[path]!)
    delete combined.files[path] // written: let its text go
    onProgress?.({ step: 'write', message, done: ++written, total: writes.length })
  })
  await writeTextFile(processed, 'dataset.json', combined.manifestText)
  onProgress?.({ step: 'write', message, done: writes.length, total: writes.length })
  await writeJournal(processed, { phase: 'tidying', backupPath, folders, writes })

  // 5. Remove each folder's old package files (backed up in step 1), then the journal.
  let removed = 0
  for (const { folder, handle } of subs) {
    onProgress?.({ step: 'remove', message: `Tidying ${folder}'s old records`, done: removed, total: subs.length })
    await removePackageFiles(handle)
    removed++
  }
  await removeFileAt(processed, COMBINE_JOURNAL_FILE)

  console.log('✅ combineProjectPackages', { projectName, folders, summary: combined.summary })
  return { folders, patches: combined.summary.patches, backupPath }
}

/**
 * Removes a folder's package: record folders first and dataset.json last, so a folder
 * still counts as having records until it has been fully tidied.
 */
async function removePackageFiles(handle: DirectoryHandleWithIter) {
  for (const name of RECORD_FOLDERS) await removeIfThere(handle, name, true)
  for (const name of [...PACKAGE_FILES].reverse()) await removeIfThere(handle, name, false)
}

/** Removes only the backup folder this run created (`_backups/<stamp>`). */
async function removeUnfinishedBackup(processed: FileSystemDirectoryHandleLike, stamp: string) {
  try {
    const backups = await (processed as DirectoryHandleWithIter).getDirectoryHandle?.(BACKUPS_DIR, { create: false })
    if (backups) await removeIfThere(backups as DirectoryHandleWithIter, stamp, true)
  } catch (err) {
    console.log('🚨 combineProjectPackages: could not remove the unfinished backup', { stamp, err })
  }
}

async function removeIfThere(dir: DirectoryHandleWithIter, name: string, recursive: boolean) {
  try {
    await dir.removeEntry?.(name, { recursive })
  } catch (err) {
    if ((err as { name?: string })?.name !== 'NotFoundError') throw err
  }
}

// --- Putting an interrupted combine right -------------------------------------------

export type InterruptedCombineOutcome =
  | { kind: 'none' }
  /** Writing was cut off: the project is back as it was before the combine. */
  | { kind: 'rolled-back'; folders: string[] }
  /** Writing had finished: the folders' old records were tidied away. */
  | { kind: 'finished'; folders: string[]; backupPath: string }
  /** Some folders changed after their backup, so they were left as they are. */
  | { kind: 'left'; changed: string[]; backupPath: string }

/**
 * Finishes or undoes a combine that stopped part way (the browser closed, or the tab
 * crashed). Only ever touches files the combine wrote, or folders whose files still
 * match their backup byte for byte.
 *
 * Without a journal (combines by Classify before December 2026), a project with both
 * combined records and folders that still have their own counts as interrupted only
 * when combining the newest backup again gives exactly the combined records on disk.
 */
export async function finishInterruptedCombine(params: {
  processed: FileSystemDirectoryHandleLike
  onProgress?: (message: string) => void
}): Promise<InterruptedCombineOutcome> {
  const { processed, onProgress } = params
  const journal = await readJournal(processed)
  if (journal) {
    if (journal.phase === 'writing') {
      onProgress?.('Undoing an unfinished combine')
      await rollBack(processed, journal)
      await removeFileAt(processed, COMBINE_JOURNAL_FILE)
      return { kind: 'rolled-back', folders: journal.folders }
    }
    onProgress?.('Finishing an interrupted combine')
    const outcome = await tidyFolders(processed, journal.folders, journal.backupPath)
    if (outcome.kind !== 'left') await removeFileAt(processed, COMBINE_JOURNAL_FILE)
    return outcome
  }

  const subs = await findSubPackages(processed)
  if (!subs.length || !(await fileExistsAt(processed, 'dataset.json'))) return { kind: 'none' }
  onProgress?.('Checking for an interrupted combine')
  const backupPath = await findBackupMatchingCombinedRecords(processed, subs.map((s) => s.folder))
  if (!backupPath) return { kind: 'none' }
  return tidyFolders(processed, await backupFolders(processed, backupPath), backupPath)
}

/** Puts back the files the combine had started writing: the earlier copy, or nothing. */
async function rollBack(processed: FileSystemDirectoryHandleLike, journal: CombineJournal) {
  for (const path of journal.writes) {
    const earlier = `${journal.backupPath}/${OWN_RECORDS_BACKUP}/${path}`
    if (await fileExistsAt(processed, earlier)) {
      await writeChecked(processed, path, await readBytes(processed, earlier), path)
    } else if (await fileExistsAt(processed, path)) {
      await removeFileAt(processed, path)
    }
  }
}

/** Removes each folder's package files if every one still matches its backup. */
async function tidyFolders(
  processed: FileSystemDirectoryHandleLike,
  folders: string[],
  backupPath: string,
): Promise<InterruptedCombineOutcome> {
  const changed: string[] = []
  const tidied: string[] = []
  for (const folder of folders) {
    const handle = (await getDirectoryAt(processed, folder).catch(() => null)) as DirectoryHandleWithIter | null
    if (!handle) continue
    const paths = await listPackageFiles(handle)
    if (!paths.length) continue
    let same = true
    for (const path of paths) {
      const backup = `${backupPath}/${folder}/${path}`
      if (!(await fileExistsAt(processed, backup)) || !sameBytes(await readBytes(handle, path), await readBytes(processed, backup))) {
        same = false
        break
      }
    }
    if (!same) {
      changed.push(folder)
      continue
    }
    await removePackageFiles(handle)
    tidied.push(folder)
  }
  if (changed.length) return { kind: 'left', changed, backupPath }
  return { kind: 'finished', folders: tidied, backupPath }
}

async function backupFolders(processed: FileSystemDirectoryHandleLike, backupPath: string): Promise<string[]> {
  const dir = (await getDirectoryAt(processed, backupPath)) as DirectoryHandleWithIter | null
  const folders: string[] = []
  if (!dir?.entries) return folders
  for await (const [name, handle] of dir.entries()) {
    if (handle?.kind === 'directory' && name !== OWN_RECORDS_BACKUP) folders.push(name)
  }
  return folders.sort()
}

/**
 * The newest `_backups/combine-*` holding every folder in *folders*, whose records,
 * combined again, are exactly the project's combined records. `null` if none is.
 */
async function findBackupMatchingCombinedRecords(processed: FileSystemDirectoryHandleLike, folders: string[]): Promise<string | null> {
  const backups = (await getDirectoryAt(processed, BACKUPS_DIR).catch(() => null)) as DirectoryHandleWithIter | null
  if (!backups?.entries) return null
  const stamps: string[] = []
  for await (const [name, handle] of backups.entries()) {
    if (handle?.kind === 'directory' && name.startsWith('combine-')) stamps.push(name)
  }
  const manifestText = await (await readFileBlob(processed, 'dataset.json')).text()
  const manifest = manifestFromFile(JSON.parse(manifestText)) as { dataset_id?: unknown }
  const projectName = typeof manifest.dataset_id === 'string' ? manifest.dataset_id : ''
  if (!projectName) return null

  for (const stamp of stamps.sort().reverse()) {
    const backupPath = `${BACKUPS_DIR}/${stamp}`
    const inBackup = await backupFolders(processed, backupPath)
    if (!folders.every((folder) => inBackup.includes(folder))) continue
    try {
      const subPackages: SubPackageRecords[] = []
      const own = await getDirectoryAt(processed, `${backupPath}/${OWN_RECORDS_BACKUP}`).catch(() => null)
      for (const folder of [...(own ? [''] : []), ...inBackup]) {
        const dir = (await getDirectoryAt(processed, `${backupPath}/${folder || OWN_RECORDS_BACKUP}`)) as DirectoryHandleWithIter
        const files: Record<string, string> = {}
        for (const folderName of RECORD_FOLDERS) {
          for (const path of await listFiles(dir, folderName)) files[path] = await (await readFileBlob(dir, path)).text()
        }
        subPackages.push({ folder, manifestText: await (await readFileBlob(dir, 'dataset.json')).text(), files })
      }
      const again = combineProjectRecords({ projectName, subPackages })
      if (again.manifestText !== manifestText) continue
      let same = true
      for (const [path, text] of Object.entries(again.files)) {
        if (!(await fileExistsAt(processed, path)) || (await (await readFileBlob(processed, path)).text()) !== text) {
          same = false
          break
        }
      }
      if (same) return backupPath
    } catch (err) {
      console.log('🌀 finishInterruptedCombine: backup does not match', { backupPath, err })
    }
  }
  return null
}
