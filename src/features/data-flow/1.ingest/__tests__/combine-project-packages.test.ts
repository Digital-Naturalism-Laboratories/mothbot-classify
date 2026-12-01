import { describe, expect, it } from 'vitest'
import {
  COMBINE_JOURNAL_FILE,
  combineProjectPackages,
  finishInterruptedCombine,
  type CombineProgress,
} from '../combine-project-packages'
import type { FileSystemDirectoryHandleLike } from '~/utils/fs-directory-handle'

const manifest = (id: string) =>
  JSON.stringify({
    format: 'mothbox-next-dataset',
    version: 4,
    datasetID: id,
    folders: { records: '02_records/', classifications: '03_classifications/', patches: '01_patches/' },
    records: { patches: '02_records/patches.ndjson' },
    classificationSources: ['03_classifications/aq.ndjson'],
  })

// Datasets/_processed/{Alaska,Madeira}: the older one-package-per-folder layout.
function folderFiles(folder: string, patchID: string): Record<string, string> {
  const night = `${folder}Cam_2026-08-11`
  return {
    [`${folder}/dataset.json`]: manifest(folder),
    [`${folder}/02_records/patches.ndjson`]:
      JSON.stringify({ patchID, assetPath: `${night}/${patchID}.jpg`, deploymentID: night, cameraDayID: `${night}__2026-08-11` }) + '\n',
    [`${folder}/02_records/patch-sources.ndjson`]:
      JSON.stringify({ patchID, originalBotDetectionPath: `${night}/a_botdetection.json`, sourcePhotoAssetPath: `${night}/a.jpg` }) + '\n',
    [`${folder}/02_records/camera-days.ndjson`]:
      JSON.stringify({ cameraDayID: `${night}__2026-08-11`, deploymentID: night, nightDate: '2026-08-11' }) + '\n',
    [`${folder}/03_classifications/aq.ndjson`]:
      JSON.stringify({ patchID, identifierID: 'aq', identifierType: 'human', label: 'Noctuidae' }) + '\n',
  }
}

const ORIGINAL = { ...folderFiles('Alaska', 'a1'), ...folderFiles('Madeira', 'm1') }

/** The project's files without its backups (whose folder names carry the time). */
function withoutBackups(files: Record<string, string>) {
  return Object.fromEntries(Object.entries(files).filter(([path]) => !path.startsWith('_backups/')))
}

async function combinedCleanly() {
  const processed = createDirectory('_processed', ORIGINAL)
  await combineProjectPackages({ processed, projectName: 'Datasets' })
  return withoutBackups(snapshot(processed))
}

describe('combineProjectPackages', () => {
  it('reports counted progress, keeps a backup, and leaves no journal', async () => {
    const processed = createDirectory('_processed', ORIGINAL)
    const progress: CombineProgress[] = []
    const result = await combineProjectPackages({ processed, projectName: 'Datasets', onProgress: (p) => progress.push(p) })

    expect(result?.folders).toEqual(['Alaska', 'Madeira'])
    const files = snapshot(processed)
    expect(files['dataset.json']).toBeDefined()
    expect(files[COMBINE_JOURNAL_FILE]).toBeUndefined()
    expect(Object.keys(files).some((p) => p.startsWith('Alaska/'))).toBe(false)
    // Every original file is in the backup, unchanged.
    for (const [path, text] of Object.entries(ORIGINAL)) expect(files[`${result!.backupPath}/${path}`]).toBe(text)

    for (const step of ['backup', 'write'] as const) {
      const counted = progress.filter((p) => p.step === step && p.total !== undefined)
      expect(counted.length).toBeGreaterThan(0)
      expect(counted.reduce((most, p) => Math.max(most, p.done ?? 0), 0)).toBe(counted[0].total)
    }
    expect([...new Set(progress.map((p) => p.step))]).toEqual(['read', 'backup', 'write', 'remove'])
  })

  it('stopped during the backup, removes the half-made backup and changes nothing else', async () => {
    const processed = createDirectory('_processed', ORIGINAL)
    const controller = new AbortController()
    const run = combineProjectPackages({
      processed,
      projectName: 'Datasets',
      signal: controller.signal,
      onProgress: (p) => {
        if (p.step === 'backup' && p.done === 2) controller.abort()
      },
    })

    await expect(run).rejects.toThrow()
    expect(snapshot(processed)).toEqual(ORIGINAL)
  })

  it('when the folders cannot be combined, removes its backup and changes nothing', async () => {
    const clash = { ...folderFiles('Alaska', 'same'), ...folderFiles('Madeira', 'same') }
    const processed = createDirectory('_processed', clash)
    await expect(combineProjectPackages({ processed, projectName: 'Datasets' })).rejects.toThrow(/in both/)
    expect(snapshot(processed)).toEqual(clash)
  })
})

describe('finishInterruptedCombine', () => {
  it('cut off while writing: puts the project back as it was', async () => {
    const processed = createDirectory('_processed', ORIGINAL)
    failOn.add('02_records/patch-sources.ndjson') // the second combined file written
    await expect(combineProjectPackages({ processed, projectName: 'Datasets' })).rejects.toThrow(/browser closed/)
    failOn.clear()
    expect(snapshot(processed)[COMBINE_JOURNAL_FILE]).toContain('"writing"')

    const outcome = await finishInterruptedCombine({ processed })
    expect(outcome.kind).toBe('rolled-back')
    expect(withoutBackups(snapshot(processed))).toEqual(ORIGINAL)
  })

  it('cut off while tidying: finishes, as if it had never stopped', async () => {
    const processed = createDirectory('_processed', ORIGINAL)
    failOn.add('Madeira/02_records')
    await expect(combineProjectPackages({ processed, projectName: 'Datasets' })).rejects.toThrow(/browser closed/)
    failOn.clear()

    const outcome = await finishInterruptedCombine({ processed })
    expect(outcome.kind).toBe('finished')
    expect(withoutBackups(snapshot(processed))).toEqual(await combinedCleanly())
  })

  it('cut off while tidying by an older Classify (no journal): finishes when the backup proves it', async () => {
    const processed = createDirectory('_processed', ORIGINAL)
    failOn.add('Madeira/02_records')
    await expect(combineProjectPackages({ processed, projectName: 'Datasets' })).rejects.toThrow(/browser closed/)
    failOn.clear()
    await processed.removeEntry(COMBINE_JOURNAL_FILE)

    const outcome = await finishInterruptedCombine({ processed })
    expect(outcome.kind).toBe('finished')
    expect(withoutBackups(snapshot(processed))).toEqual(await combinedCleanly())
  })

  it('leaves a folder that changed after its backup', async () => {
    const processed = createDirectory('_processed', ORIGINAL)
    failOn.add('Madeira/02_records')
    await expect(combineProjectPackages({ processed, projectName: 'Datasets' })).rejects.toThrow(/browser closed/)
    failOn.clear()
    await processed.removeEntry(COMBINE_JOURNAL_FILE)
    // Someone identified a moth in Madeira in an older Classify meanwhile.
    const edited = ORIGINAL['Madeira/03_classifications/aq.ndjson'] + '{"patchID":"m1","identifierID":"aq","label":"Erebidae"}\n'
    setFile(processed, 'Madeira/03_classifications/aq.ndjson', edited)

    const outcome = await finishInterruptedCombine({ processed })
    expect(outcome).toMatchObject({ kind: 'left', changed: ['Madeira'] })
    expect(snapshot(processed)['Madeira/03_classifications/aq.ndjson']).toBe(edited)
  })

  it('does nothing to a project whose combined records the backups do not explain', async () => {
    const processed = createDirectory('_processed', ORIGINAL)
    failOn.add('Madeira/02_records')
    await expect(combineProjectPackages({ processed, projectName: 'Datasets' })).rejects.toThrow(/browser closed/)
    failOn.clear()
    await processed.removeEntry(COMBINE_JOURNAL_FILE)
    setFile(processed, '03_classifications/aq.ndjson', '{"patchID":"a1","label":"edited after combining"}\n')
    const before = snapshot(processed)

    await expect(finishInterruptedCombine({ processed })).resolves.toEqual({ kind: 'none' })
    expect(snapshot(processed)).toEqual(before)
  })

  it('does nothing to a project that was never combined', async () => {
    const processed = createDirectory('_processed', ORIGINAL)
    await expect(finishInterruptedCombine({ processed })).resolves.toEqual({ kind: 'none' })
    expect(snapshot(processed)).toEqual(ORIGINAL)
  })
})

// --- a small writable in-memory folder ------------------------------------------

type MemoryFile = { kind: 'file'; name: string; text: string }
type MemoryDirectory = FileSystemDirectoryHandleLike & {
  kind: 'directory'
  name: string
  path: string
  children: Map<string, MemoryEntry>
  removeEntry: (name: string, opts?: { recursive?: boolean }) => Promise<void>
}
type MemoryEntry = MemoryFile | MemoryDirectory

/** Paths (inside `_processed`) whose write or removal fails, as if the browser closed. */
const failOn = new Set<string>()

function notFound() {
  return Object.assign(new Error('not found'), { name: 'NotFoundError' })
}

/** The test environment's Blob has no text()/arrayBuffer(); FileReader works. */
function blobText(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(reader.error)
    reader.readAsText(blob)
  })
}

function fileHandle(file: MemoryFile, path: string) {
  return {
    kind: 'file' as const,
    name: file.name,
    getFile: async () => ({ name: file.name, text: async () => file.text, arrayBuffer: async () => new TextEncoder().encode(file.text).buffer }) as unknown as File,
    createWritable: async () => {
      let next = ''
      return {
        write: async (data: string | Blob) => {
          next += typeof data === 'string' ? data : await blobText(data)
        },
        close: async () => {
          if (failOn.has(path)) throw new Error(`browser closed while writing ${path}`)
          file.text = next
        },
      }
    },
  }
}

function createDirectory(name: string, files: Record<string, string> = {}, path = ''): MemoryDirectory {
  const childPath = (childName: string) => (path ? `${path}/${childName}` : childName)
  const directory = {
    name,
    path,
    kind: 'directory',
    children: new Map<string, MemoryEntry>(),
    async getDirectoryHandle(childName: string, opts?: { create?: boolean }) {
      let child = directory.children.get(childName)
      if (!child && opts?.create) {
        child = createDirectory(childName, {}, childPath(childName))
        directory.children.set(childName, child)
      }
      if (child?.kind === 'directory') return child
      throw notFound()
    },
    async getFileHandle(childName: string, opts?: { create?: boolean }) {
      let child = directory.children.get(childName)
      if (!child && opts?.create) {
        child = { kind: 'file', name: childName, text: '' }
        directory.children.set(childName, child)
      }
      if (child?.kind === 'file') return fileHandle(child, childPath(childName))
      throw notFound()
    },
    async removeEntry(childName: string, opts?: { recursive?: boolean }) {
      if (failOn.has(childPath(childName))) throw new Error(`browser closed while removing ${childPath(childName)}`)
      const child = directory.children.get(childName)
      if (!child) throw notFound()
      if (child.kind === 'directory' && child.children.size && !opts?.recursive) throw new Error('not empty')
      directory.children.delete(childName)
    },
    async *entries() {
      for (const [childName, child] of directory.children) {
        yield [childName, child.kind === 'file' ? fileHandle(child, childPath(childName)) : child]
      }
    },
  } as unknown as MemoryDirectory
  for (const [filePath, text] of Object.entries(files)) setFile(directory, filePath, text)
  return directory
}

function setFile(root: MemoryDirectory, filePath: string, text: string) {
  const parts = filePath.split('/')
  let current = root
  for (const part of parts.slice(0, -1)) {
    let child = current.children.get(part)
    if (!child) {
      child = createDirectory(part, {}, current.path ? `${current.path}/${part}` : part)
      current.children.set(part, child)
    }
    current = child as MemoryDirectory
  }
  const fileName = parts[parts.length - 1]
  current.children.set(fileName, { kind: 'file', name: fileName, text })
}

/** Every file under *directory*, path → text. Empty folders are left out. */
function snapshot(directory: MemoryDirectory, prefix = ''): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [name, child] of directory.children) {
    if (child.kind === 'file') out[`${prefix}${name}`] = child.text
    else Object.assign(out, snapshot(child, `${prefix}${name}/`))
  }
  return out
}
