/**
 * A deployment's device name (`device_name`, the ontology's `deviceID`) from its session
 * folders, for Mothbox data whose photos' metadata doesn't name the device.
 *
 * The Mothbox firmware names each session folder `<deviceName>_<YYYY-MM-DD>` and each photo
 * `<deviceName>_<timestamp>` (Mothbox_Firmware TakePhoto.py). So a session folder named
 * exactly `<name>_<date>` whose photos also start with `<name>_` was named by the device.
 * A folder named by hand (`night_2026-08-11`, `Aquabugs_AB25_prizeViper_2026-11-07`) isn't
 * read. A deployment gets a name only when its session folders all give the same one.
 *
 * This is the one thing read from folder names besides the date (decided 2026-12-12,
 * narrowing "no guessing from names" of 2026-12-03). It is the last resort: the photos'
 * metadata comes first, and a name a person types (or clears) in Devices always wins.
 */
import type { DeploymentRecord, PatchRecord, PatchSourceRecord } from './records'

/** Where a deployment's `device_name` came from. Absent on older records (treated as the photos' metadata). */
export type DeviceNameSource = 'photo-metadata' | 'session-folder' | 'person'

const FIRMWARE_SESSION_FOLDER = /^([^_\s/\\]+)_\d{4}-\d{2}-\d{2}$/

/** The device name a session folder's name gives, if it has the firmware's form. */
export function deviceNameOfSessionFolder(folder: string): string | undefined {
  return FIRMWARE_SESSION_FOLDER.exec(folder.trim())?.[1]
}

function folderAndFile(path: string | undefined): { folder: string; file: string } | null {
  const parts = (path ?? '').replaceAll('\\', '/').split('/').filter(Boolean)
  if (parts.length < 2) return null
  return { folder: parts[parts.length - 2]!, file: parts[parts.length - 1]! }
}

/**
 * Each deployment's device name from its session folders, where they agree. The photo names
 * are taken from the detection files beside them (`<photo>_botdetection.json`).
 */
export function deviceNamesFromSessionFolders(params: {
  patches: ReadonlyArray<Pick<PatchRecord, 'patch_id' | 'deployment_id'>>
  patchSources: ReadonlyArray<Pick<PatchSourceRecord, 'patch_id' | 'original_bot_detection_path' | 'metadata_path'>>
}): Map<string, string> {
  const sourceByPatch = new Map(params.patchSources.map((source) => [source.patch_id, source]))
  // Per deployment, per session folder: the name it gives, once a photo in it confirms it.
  const confirmed = new Map<string, Map<string, string>>()
  const unconfirmed = new Map<string, Set<string>>()
  for (const patch of params.patches) {
    const deployment = patch.deployment_id
    if (!deployment) continue
    const source = sourceByPatch.get(patch.patch_id)
    const where = folderAndFile(source?.original_bot_detection_path ?? source?.metadata_path)
    if (!where) continue
    const folders = confirmed.get(deployment) ?? new Map<string, string>()
    confirmed.set(deployment, folders)
    if (folders.has(where.folder)) continue
    const name = deviceNameOfSessionFolder(where.folder)
    const pending = unconfirmed.get(deployment) ?? new Set<string>()
    unconfirmed.set(deployment, pending)
    if (name && where.file.startsWith(`${name}_`)) {
      folders.set(where.folder, name)
      pending.delete(where.folder)
    } else {
      pending.add(where.folder)
    }
  }

  const out = new Map<string, string>()
  for (const [deployment, folders] of confirmed) {
    // Every session folder must give a name, and the same one.
    if (!folders.size || unconfirmed.get(deployment)?.size) continue
    const names = new Set(folders.values())
    if (names.size === 1) out.set(deployment, [...names][0]!)
  }
  return out
}

/**
 * Deployments without a device name get the one their session folders give. A name a person
 * set or cleared (`device_name_from: 'person'`) is never replaced. Returns the records
 * (the same objects when nothing changed) and how many got a name.
 */
export function fillDeviceNamesFromSessionFolders(params: {
  deployments: readonly DeploymentRecord[]
  patches: ReadonlyArray<Pick<PatchRecord, 'patch_id' | 'deployment_id'>>
  patchSources: ReadonlyArray<Pick<PatchSourceRecord, 'patch_id' | 'original_bot_detection_path' | 'metadata_path'>>
}): { deployments: DeploymentRecord[]; filled: number } {
  const needing = params.deployments.filter((d) => !d.device_name?.trim() && d.device_name_from !== 'person')
  if (!needing.length) return { deployments: [...params.deployments], filled: 0 }
  const wanted = new Set(needing.map((d) => d.deployment_id))
  const names = deviceNamesFromSessionFolders({
    patches: params.patches.filter((p) => p.deployment_id && wanted.has(p.deployment_id)),
    patchSources: params.patchSources,
  })
  let filled = 0
  const deployments = params.deployments.map((d) => {
    const name = wanted.has(d.deployment_id) ? names.get(d.deployment_id) : undefined
    if (!name) return d
    filled++
    return { ...d, device_name: name, device_name_from: 'session-folder' as const }
  })
  return { deployments, filled }
}
