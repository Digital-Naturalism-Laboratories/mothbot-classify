import type { FileSystemDirectoryHandleLike } from '~/utils/fs-directory-handle'
import { openZip } from './read-zip'

/**
 * A collaborator's copy of a project, as sent back: a zip (Classify's export, or one they
 * made of the folder) or a folder. Paths are relative to the copy's package folder (the
 * one holding `dataset.json`), wherever that is inside what was picked.
 */
export type CollaboratorSource = {
  /** What was picked, for messages and the import log. */
  label: string
  /** Files directly in `folder` (package-relative, e.g. `02_records`), as package-relative paths. */
  listFiles: (folder: string) => Promise<string[]>
  readText: (path: string) => Promise<string | null>
  readFile: (path: string) => Promise<File | null>
}

const IGNORED = /(^|\/)(__MACOSX|\.DS_Store)(\/|$)/

/** The package folder inside a zip: where its shallowest `dataset.json` is. */
function packagePrefixOf(names: string[]): string | null {
  let best: string | null = null
  for (const name of names) {
    if (IGNORED.test(name)) continue
    if (name !== 'dataset.json' && !name.endsWith('/dataset.json')) continue
    const prefix = name.slice(0, name.length - 'dataset.json'.length)
    if (best === null || prefix.split('/').length < best.split('/').length) best = prefix
  }
  return best
}

export async function collaboratorSourceFromZip(file: File): Promise<CollaboratorSource> {
  const zip = await openZip(file)
  const prefix = packagePrefixOf(zip.entries.map((entry) => entry.name))
  if (prefix === null) throw new Error(`${file.name} has no dataset.json, so it isn't a Classify project.`)
  const names = zip.entries.map((entry) => entry.name).filter((name) => name.startsWith(prefix) && !IGNORED.test(name))
  const inPackage = names.map((name) => name.slice(prefix.length))
  const decoder = new TextDecoder('utf-8')

  return {
    label: file.name,
    listFiles: async (folder) => {
      const dir = folder.replace(/^\/+|\/+$/g, '')
      return inPackage.filter((path) => {
        const slash = path.lastIndexOf('/')
        return (slash < 0 ? '' : path.slice(0, slash)) === dir
      })
    },
    readText: async (path) => {
      const bytes = await zip.read(prefix + path)
      return bytes ? decoder.decode(bytes) : null
    },
    readFile: async (path) => {
      const bytes = await zip.read(prefix + path)
      return bytes ? new File([bytes as BlobPart], path.split('/').pop() ?? path) : null
    },
  }
}

type DirHandle = FileSystemDirectoryHandleLike

async function childDirectory(dir: DirHandle, name: string): Promise<DirHandle | null> {
  try {
    return (await dir.getDirectoryHandle?.(name, { create: false })) ?? null
  } catch {
    return null
  }
}

async function hasFile(dir: DirHandle, name: string): Promise<boolean> {
  try {
    return !!(await dir.getFileHandle?.(name, { create: false }))
  } catch {
    return false
  }
}

/**
 * The package folder in what was picked: the folder itself, its `_processed`, or one
 * folder down (an unzipped export, or a project folder inside it).
 */
async function findPackageFolder(picked: DirHandle): Promise<DirHandle | null> {
  if (await hasFile(picked, 'dataset.json')) return picked
  const processed = await childDirectory(picked, '_processed')
  if (processed && (await hasFile(processed, 'dataset.json'))) return processed
  if (!picked.entries) return null
  for await (const [name, handle] of picked.entries()) {
    if (handle?.kind !== 'directory' || name.startsWith('.') || name === '__MACOSX') continue
    const child = handle as DirHandle
    if (await hasFile(child, 'dataset.json')) return child
    const childProcessed = await childDirectory(child, '_processed')
    if (childProcessed && (await hasFile(childProcessed, 'dataset.json'))) return childProcessed
  }
  return null
}

async function directoryAt(root: DirHandle, path: string): Promise<DirHandle | null> {
  let dir: DirHandle | null = root
  for (const part of path.split('/').filter(Boolean)) {
    dir = dir ? await childDirectory(dir, part) : null
  }
  return dir
}

async function fileAt(root: DirHandle, path: string): Promise<File | null> {
  const parts = path.split('/').filter(Boolean)
  const name = parts.pop()
  if (!name) return null
  const dir = await directoryAt(root, parts.join('/'))
  try {
    const handle = await dir?.getFileHandle?.(name, { create: false })
    return (await handle?.getFile?.()) ?? null
  } catch {
    return null
  }
}

export async function collaboratorSourceFromDirectory(picked: DirHandle): Promise<CollaboratorSource> {
  const root = await findPackageFolder(picked)
  const label = picked.name ?? 'folder'
  if (!root) throw new Error(`${label} has no dataset.json, so it isn't a Classify project.`)
  return {
    label,
    listFiles: async (folder) => {
      const dir = await directoryAt(root, folder)
      if (!dir?.entries) return []
      const out: string[] = []
      const base = folder.replace(/^\/+|\/+$/g, '')
      for await (const [name, handle] of dir.entries()) {
        if (handle?.kind === 'file' && !name.startsWith('.')) out.push(base ? `${base}/${name}` : name)
      }
      return out.sort()
    },
    readText: async (path) => (await fileAt(root, path))?.text() ?? null,
    readFile: (path) => fileAt(root, path),
  }
}
