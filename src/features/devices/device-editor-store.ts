import { atom } from 'nanostores'

export type DeviceEditorTab = 'types' | 'power' | 'deployments'

/** Which tab of the Devices dialog is open, or null when it's closed. */
export const deviceEditorStore = atom<DeviceEditorTab | null>(null)
