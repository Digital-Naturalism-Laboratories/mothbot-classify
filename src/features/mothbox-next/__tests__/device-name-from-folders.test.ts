import { describe, expect, it } from 'vitest'
import {
  deviceNameOfSessionFolder,
  deviceNamesFromSessionFolders,
  fillDeviceNamesFromSessionFolders,
} from '../device-name-from-folders'
import { mergeDeploymentRecord } from '../merge-collaborator-records'
import type { DeploymentRecord } from '../records'

/** Patches with their detection files, as `<deployment>: <folder>/<photo>` pairs. */
function project(spec: Record<string, string[]>) {
  const patches: Array<{ patch_id: string; deployment_id: string }> = []
  const patchSources: Array<{ patch_id: string; original_bot_detection_path: string }> = []
  for (const [deployment, files] of Object.entries(spec)) {
    files.forEach((file, i) => {
      const id = `${deployment}-${i}`
      patches.push({ patch_id: id, deployment_id: deployment })
      patchSources.push({ patch_id: id, original_bot_detection_path: `DesertHouse/${deployment}/${file}_botdetection.json` })
    })
  }
  return { patches, patchSources }
}

describe('device names from session folders', () => {
  it('reads the firmware’s <deviceName>_<date> folders only', () => {
    expect(deviceNameOfSessionFolder('superDorada_2026-08-11')).toBe('superDorada')
    expect(deviceNameOfSessionFolder('Aquabugs_AB25_prizeViper_2026-11-07')).toBeUndefined()
    expect(deviceNameOfSessionFolder('2026-08-11')).toBeUndefined()
    expect(deviceNameOfSessionFolder('night-2026-08-11')).toBeUndefined()
  })

  it('names a deployment when its session folders and photos agree', () => {
    const names = deviceNamesFromSessionFolders(
      project({
        Cactus: ['superDorada_2026-08-11/superDorada_2026-08-11T22-00-00-07-00', 'superDorada_2026-08-12/superDorada_2026-08-12T01-00-00-07-00'],
        // A hand-named folder: its photos don't start with "night_".
        Ditch: ['night_2026-08-11/hopeCobo_2026-08-11T22-00-00-07-00'],
        // Two devices' folders in one deployment: no single name.
        Mixed: ['aaBb_2026-08-11/aaBb_2026-08-11T22-00-00', 'ccDd_2026-08-12/ccDd_2026-08-12T22-00-00'],
        // One folder isn't the firmware's: not all folders say.
        Partly: ['grupoKite_2026-08-11/grupoKite_2026-08-11T22-00-00', 'extra/grupoKite_2026-08-12T22-00-00'],
      }),
    )
    expect(Object.fromEntries(names)).toEqual({ Cactus: 'superDorada' })
  })

  it('fills only deployments with no name, and never one a person set or cleared', () => {
    const { patches, patchSources } = project({
      A: ['superDorada_2026-08-11/superDorada_x'],
      B: ['hopeCobo_2026-08-11/hopeCobo_x'],
      C: ['grupoKite_2026-08-11/grupoKite_x'],
    })
    const deployments: DeploymentRecord[] = [
      { deployment_id: 'A' },
      { deployment_id: 'B', device_name: 'SnappySloth', device_name_from: 'photo-metadata' },
      { deployment_id: 'C', device_name_from: 'person' },
    ]
    const result = fillDeviceNamesFromSessionFolders({ deployments, patches, patchSources })
    expect(result.filled).toBe(1)
    expect(result.deployments).toEqual([
      { deployment_id: 'A', device_name: 'superDorada', device_name_from: 'session-folder' },
      deployments[1],
      deployments[2],
    ])
  })
})

describe('merging a deployment’s details', () => {
  const base: DeploymentRecord = { deployment_id: 'Cactus', device_type_id: 'mothbox-pro' }

  it('a name a person typed beats one read from the folders, either way round', () => {
    const folder = { ...base, device_name: 'superDorada', device_name_from: 'session-folder' as const }
    const typed = { ...base, device_name: 'SuperDorada2', device_name_from: 'person' as const }
    expect(mergeDeploymentRecord(folder, typed)).toEqual({ record: typed, conflicting: [] })
    expect(mergeDeploymentRecord(typed, folder)).toEqual({ record: typed, conflicting: [] })
    // Cleared by a person: stays cleared.
    const cleared = { ...base, device_name_from: 'person' as const }
    expect(mergeDeploymentRecord(folder, cleared).record).toEqual(cleared)
  })

  it('fills in what you hadn’t set, and lists what you both set differently', () => {
    const mine = { ...base, site_name: 'Desert', latitude: 32.1 }
    const theirs = { ...base, site_name: 'Desert house', latitude: 32.1, facing_direction: 'N', device_name: 'superDorada', device_name_from: 'session-folder' as const }
    const merged = mergeDeploymentRecord(mine, theirs)
    expect(merged.record).toEqual({ ...mine, facing_direction: 'N', device_name: 'superDorada', device_name_from: 'session-folder' })
    expect(merged.conflicting).toEqual(['site_name'])
  })

  it('two people naming it differently is a conflict', () => {
    const a = { ...base, device_name: 'One', device_name_from: 'person' as const }
    const b = { ...base, device_name: 'Two', device_name_from: 'person' as const }
    expect(mergeDeploymentRecord(a, b)).toEqual({ record: a, conflicting: ['device_name'] })
  })
})
