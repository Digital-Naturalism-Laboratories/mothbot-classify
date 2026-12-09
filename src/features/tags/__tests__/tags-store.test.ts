import { beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ packageOpen: true, files: new Map<string, string>() }))

vi.mock('~/features/mothbox-next/active-package', () => ({ isMothboxNextPackageOpen: () => state.packageOpen }))
vi.mock('~/features/mothbox-next/human-classifier-id', () => ({ currentHumanIdentifierName: () => 'AQ' }))
vi.mock('~/features/data-flow/3.persist/files.persistence', () => ({
  ensureReadWritePermission: async () => true,
  persistenceConstants: { IDB_NAME: 'test', IDB_STORE: 'test' },
}))
vi.mock('sonner', () => ({ toast: { info: vi.fn(), error: vi.fn() } }))
vi.mock('~/utils/index-db', () => ({ idbGet: async () => folder('') }))

/** A project folder kept in `state.files`, by path. */
function folder(prefix: string): unknown {
  const at = (name: string) => (prefix ? `${prefix}/${name}` : name)
  const notFound = () => Object.assign(new Error('not found'), { name: 'NotFoundError' })
  return {
    kind: 'directory',
    async getDirectoryHandle(name: string) {
      return folder(at(name))
    },
    async getFileHandle(name: string, opts?: { create?: boolean }) {
      const path = at(name)
      if (!state.files.has(path)) {
        if (!opts?.create) throw notFound()
        state.files.set(path, '')
      }
      return {
        kind: 'file',
        getFile: async () => ({ text: async () => state.files.get(path) ?? '' }),
        createWritable: async () => {
          let text = ''
          return {
            write: async (data: string) => {
              text += data
            },
            close: async () => {
              state.files.set(path, text)
            },
          }
        },
      }
    },
  }
}

import {
  addCustomTag,
  availableTagsStore,
  customTagsStore,
  loadTagsForOpenedPackage,
  patchTagsStore,
  setTagOnPatches,
} from '../tags-store'
import type { FileSystemDirectoryHandleLike } from '~/utils/fs-directory-handle'

const lines = (path: string) =>
  (state.files.get(path) ?? '')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line))

describe('tags store', () => {
  beforeEach(() => {
    state.packageOpen = true
    state.files.clear()
    customTagsStore.set([])
    patchTagsStore.set({})
  })

  it('offers the built-in tags first, then the project’s own', async () => {
    await addCustomTag('Wing damage')
    expect(availableTagsStore.get()).toEqual(['Multiple creatures', 'Starred', 'Needs attention', 'Wing damage'])
    expect(lines('02_records/tags.ndjson')).toEqual([expect.objectContaining({ name: 'Wing damage', addedBy: 'AQ' })])
  })

  it('a new name matching an existing tag reuses that tag and writes nothing', async () => {
    expect(await addCustomTag('  starred ')).toBe('Starred')
    expect(state.files.has('02_records/tags.ndjson')).toBe(false)
  })

  it('tags and untags detections, appending only real changes with who and when', async () => {
    expect(await setTagOnPatches({ patchIds: ['p1', 'p2'], tag: 'Starred', on: true })).toBe(2)
    expect(await setTagOnPatches({ patchIds: ['p1', 'p3'], tag: 'starred', on: true })).toBe(1) // p1 already starred
    expect(await setTagOnPatches({ patchIds: ['p2'], tag: 'Starred', on: false })).toBe(1)
    expect(patchTagsStore.get()).toEqual({ p1: ['Starred'], p3: ['Starred'] }) // the known spelling, not "starred"

    const log = lines('02_records/patch-tags.ndjson')
    expect(log.map((row) => [row.patchID, row.action])).toEqual([
      ['p1', 'add'],
      ['p2', 'add'],
      ['p3', 'add'],
      ['p2', 'remove'],
    ])
    expect(log.every((row) => row.changedBy === 'AQ' && typeof row.changedAt === 'string')).toBe(true)
  })

  it('reads back what it wrote when the project is opened again', async () => {
    await addCustomTag('Pollen')
    await setTagOnPatches({ patchIds: ['p1'], tag: 'Pollen', on: true })
    await setTagOnPatches({ patchIds: ['p1', 'p2'], tag: 'Needs attention', on: true })
    await setTagOnPatches({ patchIds: ['p2'], tag: 'Needs attention', on: false })

    customTagsStore.set([])
    patchTagsStore.set({})
    const { idbGet } = await import('~/utils/index-db')
    await loadTagsForOpenedPackage((await idbGet('test', 'test', 'projectsRoot')) as FileSystemDirectoryHandleLike)

    expect(customTagsStore.get()).toEqual(['Pollen'])
    expect(patchTagsStore.get()).toEqual({ p1: ['Pollen', 'Needs attention'] })
  })

  it('without an open project, changes nothing', async () => {
    state.packageOpen = false
    expect(await setTagOnPatches({ patchIds: ['p1'], tag: 'Starred', on: true })).toBe(0)
    expect(patchTagsStore.get()).toEqual({})
    expect(state.files.size).toBe(0)
  })
})
