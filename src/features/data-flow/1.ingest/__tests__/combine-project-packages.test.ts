import { describe, expect, it } from 'vitest'
import { combineProjectPackages, type CombineProgress } from '../combine-project-packages'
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

describe('combineProjectPackages', () => {
  it('reports counted progress for every step and combines the folders', async () => {
    const processed = createDirectory('_processed', ORIGINAL)
    const progress: CombineProgress[] = []
    const result = await combineProjectPackages({ processed, projectName: 'Datasets', onProgress: (p) => progress.push(p) })

    expect(result?.folders).toEqual(['Alaska', 'Madeira'])
    expect(paths(processed)).toContain('dataset.json')
    expect(paths(processed).some((p) => p.startsWith('Alaska/02_records'))).toBe(false)

    // Each counted step reaches its total, in order.
    for (const step of ['read', 'backup', 'write'] as const) {
      const counted = progress.filter((p) => p.step === step && p.total !== undefined)
      expect(counted.length).toBeGreaterThan(0)
      expect(counted[counted.length - 1].done).toBe(counted[0].total)
    }
    expect([...new Set(progress.map((p) => p.step))]).toEqual(['read', 'backup', 'write', 'remove'])
  })

  it('stopped while reading, changes nothing', async () => {
    const processed = createDirectory('_processed', ORIGINAL)
    const controller = new AbortController()
    let reads = 0
    const run = combineProjectPackages({
      processed,
      projectName: 'Datasets',
      signal: controller.signal,
      onProgress: (p) => {
        if (p.step === 'read' && p.done !== undefined && ++reads === 3) controller.abort()
      },
    })

    await expect(run).rejects.toThrow()
    expect(snapshot(processed)).toEqual(ORIGINAL)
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
    expect(paths(processed).some((p) => p.startsWith('_backups/combine-'))).toBe(false)
  })
})

// --- a small writable in-memory folder ------------------------------------------

type MemoryFile = { kind: 'file'; name: string; text: string }
type MemoryDirectory = FileSystemDirectoryHandleLike & { kind: 'directory'; name: string; children: Map<string, MemoryEntry> }
type MemoryEntry = MemoryFile | MemoryDirectory

function notFound() {
  return Object.assign(new Error('not found'), { name: 'NotFoundError' })
}

function fileHandle(file: MemoryFile) {
  return {
    kind: 'file' as const,
    name: file.name,
    getFile: async () => ({ name: file.name, text: async () => file.text }) as unknown as File,
    createWritable: async () => {
      let next = ''
      return {
        write: async (data: string) => {
          next += data
        },
        close: async () => {
          file.text = next
        },
      }
    },
  }
}

function createDirectory(name: string, files: Record<string, string> = {}): MemoryDirectory {
  const directory = {
    name,
    kind: 'directory',
    children: new Map<string, MemoryEntry>(),
    async getDirectoryHandle(childName: string, opts?: { create?: boolean }) {
      let child = directory.children.get(childName)
      if (!child && opts?.create) {
        child = createDirectory(childName)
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
      if (child?.kind === 'file') return fileHandle(child)
      throw notFound()
    },
    async removeEntry(childName: string, opts?: { recursive?: boolean }) {
      const child = directory.children.get(childName)
      if (!child) throw notFound()
      if (child.kind === 'directory' && child.children.size && !opts?.recursive) throw new Error('not empty')
      directory.children.delete(childName)
    },
    async *entries() {
      for (const [childName, child] of directory.children) yield [childName, child.kind === 'file' ? fileHandle(child) : child]
    },
    async *values() {
      for (const child of directory.children.values()) yield child.kind === 'file' ? fileHandle(child) : child
    },
  } as unknown as MemoryDirectory
  for (const [path, text] of Object.entries(files)) {
    const parts = path.split('/')
    let current = directory
    for (const part of parts.slice(0, -1)) {
      let child = current.children.get(part)
      if (!child) {
        child = createDirectory(part)
        current.children.set(part, child)
      }
      current = child as MemoryDirectory
    }
    const fileName = parts[parts.length - 1]
    current.children.set(fileName, { kind: 'file', name: fileName, text })
  }
  return directory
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

function paths(directory: MemoryDirectory) {
  return Object.keys(snapshot(directory))
}
