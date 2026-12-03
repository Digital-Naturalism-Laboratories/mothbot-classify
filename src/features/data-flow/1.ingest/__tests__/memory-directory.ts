/** A small writable in-memory folder for tests of code that reads and writes project files. */
import type { FileSystemDirectoryHandleLike } from '~/utils/fs-directory-handle'

type MemoryFile = { kind: 'file'; name: string; text: string }
export type MemoryDirectory = FileSystemDirectoryHandleLike & {
  kind: 'directory'
  name: string
  path: string
  children: Map<string, MemoryEntry>
  removeEntry: (name: string, opts?: { recursive?: boolean }) => Promise<void>
}
type MemoryEntry = MemoryFile | MemoryDirectory

/** Paths (inside `_processed`) whose write or removal fails, as if the browser closed. */
export const failOn = new Set<string>()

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

export function createDirectory(name: string, files: Record<string, string> = {}, path = ''): MemoryDirectory {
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

export function setFile(root: MemoryDirectory, filePath: string, text: string) {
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
export function snapshot(directory: MemoryDirectory, prefix = ''): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [name, child] of directory.children) {
    if (child.kind === 'file') out[`${prefix}${name}`] = child.text
    else Object.assign(out, snapshot(child, `${prefix}${name}/`))
  }
  return out
}
