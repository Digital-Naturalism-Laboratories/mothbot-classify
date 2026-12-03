import { atom } from 'nanostores'

export type LeafGroupEntity = {
  id: string
  name: string
  datasetId: string
  siteId: string
  deploymentId: string
  /** The session folder its photos are in, exactly as on disk, when known. */
  folderName?: string
}

export const leafGroupsStore = atom<Record<string, LeafGroupEntity>>({})
