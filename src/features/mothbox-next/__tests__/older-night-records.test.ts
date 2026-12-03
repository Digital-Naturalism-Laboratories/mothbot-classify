import { describe, expect, it } from 'vitest'
import { completeHierarchyRecordsFromPatches } from '../adapters/dinalab-mothbox-v1/derive-dinalab-hierarchy'
import { hydratePackageEntities } from '../hydration-bridge'
import { resolveHierarchyNodes } from '../resolve-hierarchy-nodes'
import { detectNewNightFolders } from '../add-new-nights'
import type { MothboxNextDatasetManifest } from '../dataset-manifest'
import type { CameraDayRecord, DeploymentRecord, PatchRecord, PatchSourceRecord } from '../records'
import type { DinalabAdapterIO } from '../adapters/dinalab-mothbox-v1/adapter-io'

// A project laid out <stream>/<deployment>/<night>, set up before 2026-11-28, when the
// top folder (the stream) named the deployment.
const NIGHTS = [
  'frijoles_1/Aquabugs_AB25_prizeViper_2026-11-07/prizeViper_2026-11-07',
  'frijoles_1/Aquabugs_AB25_prizeViper_2026-11-07/prizeViper_2026-11-08',
  'multistream_1/Aquabugs_AB03_prizeViper_2026-11-14/prizeViper_2026-11-14',
  'multistream_1/Aquabugs_AB25_doblarQuinde_2026-11-14/doblarQuinde_2026-11-14',
  'multistream_1/Aquabugs_AB25_doblarQuinde_2026-11-14/doblarQuinde_2026-11-15',
]

function olderProject() {
  const patches: PatchRecord[] = []
  const patchSources: PatchSourceRecord[] = []
  for (const night of NIGHTS) {
    const [stream] = night.split('/')
    const date = night.slice(-10)
    for (let i = 0; i < 2; i++) {
      const patchId = `${night.split('/').pop()}T22-0${i}-00_0_Mothbot_Anybug.pt`
      patches.push({
        patch_id: patchId,
        dataset_id: 'Aquabugs',
        asset_path: `${night}/${patchId}.jpg`,
        deployment_id: stream,
        camera_day_id: `${stream}__${date}`,
      } as PatchRecord)
      patchSources.push({
        patch_id: patchId,
        original_bot_detection_path: `${night}/${patchId.replace(/_0_Mothbot.*/, '')}_botdetection.json`,
      } as PatchSourceRecord)
    }
  }
  const cameraDays: CameraDayRecord[] = [...new Set(patches.map((p) => p.camera_day_id!))].map((id) => ({
    camera_day_id: id,
    deployment_id: id.split('__')[0],
    night_date: id.split('__')[1],
  }))
  const deployments: DeploymentRecord[] = [
    { deployment_id: 'frijoles_1', site_id: 'Aquabugs/site/frijoles_1', latitude: 9.1, longitude: -79.8, device_type: 'Mothbox Pro' },
    { deployment_id: 'multistream_1', site_id: 'Aquabugs/site/multistream_1', latitude: 9.2, longitude: -79.9 },
  ]
  return { patches, patchSources, cameraDays, deployments }
}

const manifest: MothboxNextDatasetManifest = {
  format: 'mothbox-next-dataset',
  version: 2,
  dataset_id: 'Aquabugs',
  folders: { records: '02_records/', classifications: '03_classifications/', patches: '01_patches/' },
  records: {
    patches: '02_records/patches.ndjson',
    deployments: '02_records/deployments.ndjson',
    camera_days: '02_records/camera-days.ndjson',
  },
}

function hydrate(project: ReturnType<typeof olderProject>) {
  return hydratePackageEntities({
    datasetId: 'Aquabugs',
    manifest,
    patches: project.patches,
    patchSources: project.patchSources,
    deployments: project.deployments,
    cameraDays: project.cameraDays,
    resolvedClassifications: [],
    indexedByAssetPath: {},
  })
}

describe('night records from an older build', () => {
  it('shows every patch in its own night instead of the first one', () => {
    const hydrated = hydrate(olderProject())

    const perNight: Record<string, number> = {}
    for (const patch of Object.values(hydrated.patches)) perNight[patch.leafGroupId] = (perNight[patch.leafGroupId] ?? 0) + 1
    expect(perNight).toEqual({
      'frijoles_1~Aquabugs_AB25_prizeViper_2026-11-07__2026-11-07': 2,
      'frijoles_1~Aquabugs_AB25_prizeViper_2026-11-07__2026-11-08': 2,
      'multistream_1~Aquabugs_AB03_prizeViper_2026-11-14__2026-11-14': 2,
      'multistream_1~Aquabugs_AB25_doblarQuinde_2026-11-14__2026-11-14': 2,
      'multistream_1~Aquabugs_AB25_doblarQuinde_2026-11-14__2026-11-15': 2,
    })
    // The stream-named records no patch is in any more are gone.
    expect(Object.keys(hydrated.nights).sort()).toEqual(Object.keys(perNight).sort())
    expect(Object.keys(hydrated.deployments).sort()).toEqual([
      'frijoles_1~Aquabugs_AB25_prizeViper_2026-11-07',
      'multistream_1~Aquabugs_AB03_prizeViper_2026-11-14',
      'multistream_1~Aquabugs_AB25_doblarQuinde_2026-11-14',
    ])
  })

  it('gives each night its session folder’s name, as on disk', () => {
    const hydrated = hydrate(olderProject())
    expect(hydrated.nights['multistream_1~Aquabugs_AB25_doblarQuinde_2026-11-14__2026-11-15']?.folderName).toBe(
      'doblarQuinde_2026-11-15',
    )
  })

  it('gives the sessions list the same nights', () => {
    const hydrated = hydrate(olderProject())
    const records = hydrated.completedHierarchyRecords!
    const resolved = resolveHierarchyNodes({ manifest, deployments: records.deployments, cameraDays: records.cameraDays })
    expect([...resolved.leafGroupIds].sort()).toEqual(Object.keys(hydrated.nights).sort())
  })

  it('carries field-sheet details over only from a deployment that became exactly one', () => {
    const project = olderProject()
    const hydrated = hydrate(project)
    const byId = new Map(hydrated.completedHierarchyRecords!.deployments.map((d) => [d.deployment_id, d]))

    // frijoles_1 held one deployment: its coordinates are that deployment's.
    expect(byId.get('frijoles_1~Aquabugs_AB25_prizeViper_2026-11-07')).toMatchObject({
      latitude: 9.1,
      longitude: -79.8,
      device_type: 'Mothbox Pro',
    })
    // multistream_1 held two: whose coordinates it had is unknown, so neither gets them.
    expect(byId.get('multistream_1~Aquabugs_AB03_prizeViper_2026-11-14')?.latitude).toBeUndefined()
    expect(byId.get('multistream_1~Aquabugs_AB25_doblarQuinde_2026-11-14')?.latitude).toBeUndefined()
  })

  it('leaves records that already cover every patch as they are', () => {
    const records = {
      deployments: [{ deployment_id: 'Cactus' }],
      cameraDays: [{ camera_day_id: 'Cactus__2026-08-11', deployment_id: 'Cactus' }],
    }
    const out = completeHierarchyRecordsFromPatches({
      datasetId: 'Tucson',
      ...records,
      patches: [{ patch_id: 'a', camera_day_id: 'Cactus__2026-08-11', deployment_id: 'Cactus' } as PatchRecord],
    })
    expect(out.uncoveredPatches).toBe(0)
    expect(out.deployments).toBe(records.deployments)
    expect(out.cameraDays).toBe(records.cameraDays)
  })
})

describe('new sessions on disk', () => {
  function memoryIo(files: Map<string, string>): DinalabAdapterIO {
    return {
      source: {
        exists: async (p) => files.has(p),
        readText: async (p) => files.get(p) ?? '',
        readBinary: async (p) => new TextEncoder().encode(files.get(p) ?? '').buffer,
        findFiles: async (predicate) => [...files.keys()].filter((p) => predicate(p.split('/').pop() ?? p)),
      },
      package: {
        readText: async (p) => files.get(p) ?? '',
        writeText: async (p, text) => void files.set(p, text),
        copyFromSource: async () => undefined,
      },
    }
  }

  it('doesn’t offer a night whose photos had no detections', async () => {
    const dep = 'juangrande_1/Aquabugs_AB06_chubbyChipe_2026-10-05'
    const files = new Map<string, string>([
      ['02_records/patches.ndjson', JSON.stringify({ patch_id: 'a', asset_path: `${dep}/chubbyChipe_2026-10-05/a.jpg` }) + '\n'],
      [`${dep}/chubbyChipe_2026-10-05/a_botdetection.json`, JSON.stringify({ shapes: [{ patch_path: 'a.jpg' }] })],
      // No insects that night: detection files with no shapes, so no patches.
      [`${dep}/chubbyChipe_2026-10-06/b_botdetection.json`, JSON.stringify({ shapes: [] })],
      [`${dep}/chubbyChipe_2026-10-06/c_botdetection.json`, JSON.stringify({ shapes: [] })],
      // A night Process added since setup.
      [`${dep}/chubbyChipe_2026-10-07/d_botdetection.json`, JSON.stringify({ shapes: [] })],
      [`${dep}/chubbyChipe_2026-10-07/e_botdetection.json`, JSON.stringify({ shapes: [{ patch_path: 'e.jpg' }] })],
    ])

    const detection = await detectNewNightFolders(memoryIo(files))
    expect(detection.newNightFolders).toEqual([`${dep}/chubbyChipe_2026-10-07`])
  })
})
