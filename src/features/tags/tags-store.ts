import { atom, computed } from 'nanostores'
import { toast } from 'sonner'
import { isMothboxNextPackageOpen } from '~/features/mothbox-next/active-package'
import { currentHumanIdentifierName } from '~/features/mothbox-next/human-classifier-id'
import {
  PACKAGE_PATCH_TAGS_RECORD,
  PACKAGE_TAGS_RECORD,
  cleanTagName,
  currentPatchTags,
  parsePatchTagChanges,
  parseTagRecords,
  serializeNdjsonLines,
  tagKey,
  type PatchTagChange,
} from '~/features/mothbox-next/tags-package'
import { ensureReadWritePermission, persistenceConstants } from '~/features/data-flow/3.persist/files.persistence'
import { idbGet } from '~/utils/index-db'
import { fileExistsAt, readTextFile, writeTextFile, type FileSystemDirectoryHandleLike } from '~/utils/fs-directory-handle'

/**
 * Tags people put on detections (see mothbox-next/tags-package.ts for the files).
 * Loaded from the open project's files on every open, so a cached session never
 * shows stale tags; each change is appended to the project as it is made.
 */

/** Offered in every project, in this order (the picker's 1, 2, 3). */
export const BUILT_IN_TAGS = ['Multiple creatures', 'Starred', 'Needs attention'] as const

/** The built-in tag for "a person should check this" (also put on import disagreements). */
export const NEEDS_ATTENTION_TAG = 'Needs attention'

/** The open project's own tags (`02_records/tags.ndjson`). */
export const customTagsStore = atom<string[]>([])

/** Each detection's current tags, by patch id. */
export const patchTagsStore = atom<Record<string, string[]>>({})

/** Every tag to offer: built-in, the project's own, and any other spelling in use. */
export const availableTagsStore = computed([customTagsStore, patchTagsStore], (custom, byPatch) => {
  const out: string[] = []
  const seen = new Set<string>()
  const add = (name: string) => {
    const key = tagKey(name)
    if (!key || seen.has(key)) return
    seen.add(key)
    out.push(cleanTagName(name))
  }
  for (const name of BUILT_IN_TAGS) add(name)
  for (const name of custom) add(name)
  for (const tags of Object.values(byPatch)) for (const name of tags) add(name)
  return out
})

export function isBuiltInTag(name: string): boolean {
  return BUILT_IN_TAGS.some((builtIn) => tagKey(builtIn) === tagKey(name))
}

export function patchHasTag(tags: readonly string[] | undefined, name: string): boolean {
  if (!tags?.length) return false
  const key = tagKey(name)
  return tags.some((tag) => tagKey(tag) === key)
}

/** Reads the open project's tag files into the stores. Missing files mean no tags yet. */
export async function loadTagsForOpenedPackage(packageHandle: FileSystemDirectoryHandleLike): Promise<void> {
  customTagsStore.set([])
  patchTagsStore.set({})
  try {
    if (await fileExistsAt(packageHandle, PACKAGE_TAGS_RECORD)) {
      customTagsStore.set(parseTagRecords(await readTextFile(packageHandle, PACKAGE_TAGS_RECORD)))
    }
    if (await fileExistsAt(packageHandle, PACKAGE_PATCH_TAGS_RECORD)) {
      patchTagsStore.set(currentPatchTags(parsePatchTagChanges(await readTextFile(packageHandle, PACKAGE_PATCH_TAGS_RECORD))))
    }
  } catch (err) {
    console.warn('🚨 loadTagsForOpenedPackage: could not read the tag files', err)
  }
}

/**
 * Adds or removes one tag on the given detections, and appends the change to the
 * project. Detections that already have (or lack) the tag are left as they are, so
 * the file records only real changes.
 */
export async function setTagOnPatches(params: { patchIds: readonly string[]; tag: string; on: boolean }): Promise<number> {
  // A known tag keeps its own spelling, whatever case it was asked for in.
  const asked = cleanTagName(params.tag)
  const tag = availableTagsStore.get().find((known) => tagKey(known) === tagKey(asked)) ?? asked
  if (!tag || !params.patchIds.length) return 0
  if (!isMothboxNextPackageOpen()) {
    toast.info('Open a project to tag detections', { description: 'Tags are saved in the project, beside its identifications.' })
    return 0
  }

  const current = patchTagsStore.get()
  const next = { ...current }
  const changedAt = new Date().toISOString()
  const changedBy = currentHumanIdentifierName()
  const changes: PatchTagChange[] = []
  for (const patchID of params.patchIds) {
    const tags = current[patchID] ?? []
    const has = patchHasTag(tags, tag)
    if (has === params.on) continue
    const updated = params.on ? [...tags, tag] : tags.filter((t) => tagKey(t) !== tagKey(tag))
    if (updated.length) next[patchID] = updated
    else delete next[patchID]
    changes.push({ patchID, tag, action: params.on ? 'add' : 'remove', changedAt, ...(changedBy ? { changedBy } : {}) })
  }
  if (!changes.length) return 0

  patchTagsStore.set(next)
  await appendToPackage(PACKAGE_PATCH_TAGS_RECORD, serializeNdjsonLines(changes))
  return changes.length
}

/**
 * A person checked these detections (identified them, agreed, or pressed Mark checked), so
 * "Needs attention" comes off. Does nothing (and says nothing) when none of them has it or no
 * project is open; otherwise a toast says how many were cleared. Returns that number.
 */
export async function clearNeedsAttention(patchIds: readonly string[]): Promise<number> {
  if (!patchIds.length || !isMothboxNextPackageOpen()) return 0
  const tagged = patchTagsStore.get()
  const flagged = patchIds.filter((id) => patchHasTag(tagged[id], NEEDS_ATTENTION_TAG))
  if (!flagged.length) return 0
  const cleared = await setTagOnPatches({ patchIds: flagged, tag: NEEDS_ATTENTION_TAG, on: false })
  if (cleared) {
    toast.success(`Checked: “${NEEDS_ATTENTION_TAG}” removed from ${cleared.toLocaleString()} detection${cleared === 1 ? '' : 's'}`)
  }
  return cleared
}

/** Adds a tag of the project's own; returns its name as offered (an existing spelling wins). */
export async function addCustomTag(name: string): Promise<string | null> {
  const tag = cleanTagName(name)
  if (!tag) return null
  const existing = availableTagsStore.get().find((known) => tagKey(known) === tagKey(tag))
  if (existing) return existing
  customTagsStore.set([...customTagsStore.get(), tag])
  if (isMothboxNextPackageOpen()) {
    const addedBy = currentHumanIdentifierName()
    await appendToPackage(
      PACKAGE_TAGS_RECORD,
      serializeNdjsonLines([{ name: tag, addedAt: new Date().toISOString(), ...(addedBy ? { addedBy } : {}) }]),
    )
  }
  return tag
}

// One write at a time: each append reads the file, so two at once would lose one.
let writeQueue: Promise<void> = Promise.resolve()
let warnedWriteFailed = false

function appendToPackage(path: string, lines: string): Promise<void> {
  writeQueue = writeQueue.then(() => appendNow(path, lines)).catch(() => undefined)
  return writeQueue
}

async function appendNow(path: string, lines: string) {
  try {
    const root = (await idbGet(persistenceConstants.IDB_NAME, persistenceConstants.IDB_STORE, 'projectsRoot')) as
      | FileSystemDirectoryHandleLike
      | null
    if (!root || !(await ensureReadWritePermission(root))) throw new Error('No write access to the project folder.')
    const existing = (await fileExistsAt(root, path)) ? await readTextFile(root, path) : ''
    const prefix = existing && !existing.endsWith('\n') ? `${existing}\n` : existing
    await writeTextFile(root, path, prefix + lines)
  } catch (err) {
    console.warn('🚨 tags: could not save to the project', { path, err })
    if (!warnedWriteFailed) {
      warnedWriteFailed = true
      toast.error('Tags could not be saved to the project', {
        description: 'They show for now but will be gone when the project is opened again. Check that Classify can write to the folder.',
      })
    }
  }
}
