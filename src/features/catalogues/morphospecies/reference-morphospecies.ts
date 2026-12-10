import { atom } from 'nanostores'
import { fileExistsAt, readTextFile, type FileSystemDirectoryHandleLike } from '~/utils/fs-directory-handle'
import {
  PACKAGE_MORPHOSPECIES_RECORD,
  parseMorphospeciesCatalog,
  type MorphospeciesEntry,
} from '~/features/mothbox-next/morphospecies-catalog-package'

/**
 * Morphospecies that came with a collaborator export (`02_records/morphospecies.ndjson`):
 * the sending project's names, offered in the identify dialog beside the ones used here,
 * so both people use the same name for the same moth.
 */
export const referenceMorphospeciesStore = atom<MorphospeciesEntry[]>([])

/** Reads the open project's morphospecies file, if it has one. Never fails the open. */
export async function loadReferenceMorphospecies(packageHandle: FileSystemDirectoryHandleLike): Promise<void> {
  referenceMorphospeciesStore.set([])
  try {
    if (await fileExistsAt(packageHandle, PACKAGE_MORPHOSPECIES_RECORD)) {
      referenceMorphospeciesStore.set(parseMorphospeciesCatalog(await readTextFile(packageHandle, PACKAGE_MORPHOSPECIES_RECORD)))
    }
  } catch (err) {
    console.warn('🚨 loadReferenceMorphospecies: could not read the morphospecies file', err)
  }
}
