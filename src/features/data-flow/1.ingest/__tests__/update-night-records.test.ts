import { describe, expect, it } from 'vitest'
import { updateNightRecordFiles } from '../update-night-records'
import { createDirectory, snapshot } from './memory-directory'
import { hydratePackageEntities, patchesNamedByFolders } from '~/features/mothbox-next/hydration-bridge'
import { parseNdjson } from '~/features/mothbox-next/incremental-nights'
import { packageRowLine } from '~/features/mothbox-next/file-keys'
import type { OutdatedNightRecords } from '~/features/mothbox-next/rewrite-night-records'
import type { MothboxNextDatasetManifest } from '~/features/mothbox-next/dataset-manifest'
import type { CameraDayRecord, DeploymentRecord, PatchRecord, PatchSourceRecord } from '~/features/mothbox-next/records'

// Aquabugs-like: <stream>/<deployment>/<night>, set up before 2026-11-28 (deployment =
// stream), in the camelCase file style.
const NIGHTS = [
  'frijoles_1/Aquabugs_AB25_prizeViper_2026-11-07/prizeViper_2026-11-07',
  'frijoles_1/Aquabugs_AB25_prizeViper_2026-11-07/prizeViper_2026-11-08',
  'multistream_1/Aquabugs_AB03_prizeViper_2026-11-14/prizeViper_2026-11-14',
  'multistream_1/Aquabugs_AB25_doblarQuinde_2026-11-14/doblarQuinde_2026-11-14',
]

const manifest: MothboxNextDatasetManifest = {
  format: 'mothbox-next-dataset',
  version: 4,
  dataset_id: 'Aquabugs',
  folders: { records: '02_records/', classifications: '03_classifications/', patches: '01_patches/' },
  records: {
    patches: '02_records/patches.ndjson',
    deployments: '02_records/deployments.ndjson',
    camera_days: '02_records/camera-days.ndjson',
    sessions: '02_records/sessions.ndjson',
  },
}

const camel = (rows: object[]) => rows.map((row) => packageRowLine(row, 'camel')).join('\n') + '\n'

function olderProjectFiles() {
  const patches: PatchRecord[] = []
  const patchSources: PatchSourceRecord[] = []
  for (const night of NIGHTS) {
    const stream = night.split('/')[0]
    const date = night.slice(-10)
    for (let i = 0; i < 2; i++) {
      const photo = `${night.split('/').pop()}T22-0${i}-00`
      const patchId = `${photo}_0_Mothbot_Anybug.pt`
      patches.push({
        patch_id: patchId,
        dataset_id: 'Aquabugs',
        asset_path: `${night}/${patchId}.jpg`,
        deployment_id: stream,
        camera_day_id: `${stream}__${date}`,
        session_id: `${stream}__${date}`,
        cluster_id: 7,
      } as PatchRecord)
      patchSources.push({ patch_id: patchId, original_bot_detection_path: `${night}/${photo}_botdetection.json` } as PatchSourceRecord)
    }
  }
  const cameraDays = [...new Set(patches.map((p) => p.camera_day_id!))].map((id) => ({
    camera_day_id: id,
    deployment_id: id.split('__')[0],
    night_date: id.split('__')[1],
  }))
  const deployments = [
    { deployment_id: 'frijoles_1', site_id: 'Aquabugs/site/frijoles_1', latitude: 9.1, longitude: -79.8 },
    { deployment_id: 'multistream_1', site_id: 'Aquabugs/site/multistream_1', latitude: 9.2, longitude: -79.9 },
  ]
  const sessions = cameraDays.map((night) => ({
    sessionID: night.camera_day_id,
    deploymentID: night.deployment_id,
    start: `${night.night_date}T12:00:00`,
    end: `${night.night_date}T23:59:59`,
    definedBy: 'nightly-noon-to-noon',
  }))
  const files: Record<string, string> = {
    'dataset.json': '{"format":"mothbox-next-dataset","version":4}',
    '02_records/patches.ndjson': camel(patches),
    '02_records/camera-days.ndjson': camel(cameraDays),
    '02_records/deployments.ndjson': camel(deployments),
    '02_records/sessions.ndjson': sessions.map((s) => JSON.stringify(s)).join('\n') + '\n',
    '02_records/morpho-covers.ndjson': JSON.stringify({ morphoKey: 'blue fly', leafGroupID: patches[6].camera_day_id, patchID: patches[6].patch_id }) + '\n',
    '03_classifications/hs.ndjson': JSON.stringify({ patchID: patches[0].patch_id, label: 'Ephemeroptera', identifierID: 'hs' }) + '\n',
  }
  return { files, patchSources }
}

/** What opening the project computes (as reload-package does), from the files on disk. */
function open(files: Record<string, string>, patchSources: PatchSourceRecord[]) {
  const patches = parseNdjson<PatchRecord>(files['02_records/patches.ndjson'])
  const cameraDays = parseNdjson<CameraDayRecord>(files['02_records/camera-days.ndjson'])
  const deployments = parseNdjson<DeploymentRecord>(files['02_records/deployments.ndjson'])
  const hydrated = hydratePackageEntities({
    datasetId: 'Aquabugs',
    manifest,
    patches,
    patchSources,
    deployments,
    cameraDays,
    resolvedClassifications: [],
    indexedByAssetPath: {},
  })
  const completed = hydrated.completedHierarchyRecords
  const outdated: OutdatedNightRecords | null = completed
    ? {
        datasetId: 'Aquabugs',
        plan: {
          byPatch: new Map(completed.patches.map((p) => [p.patch_id, { deploymentId: p.deployment_id!, cameraDayId: p.camera_day_id! }])),
          deployments: completed.deployments,
          cameraDays: completed.cameraDays,
        },
        deploymentsInFiles: deployments.length,
        nightsInFiles: cameraDays.length,
        nightsShownFor: (list, nights) =>
          patchesNamedByFolders({ datasetId: 'Aquabugs', manifest, patches: list, patchSources, cameraDays: nights }),
      }
    : null
  const shownIn = Object.fromEntries(Object.values(hydrated.patches).map((p) => [p.id, p.leafGroupId]))
  return { outdated, shownIn }
}

const NOW = new Date(2026, 11, 3, 12, 0, 0)
const BACKUP = '_backups/night-records-20261203-120000'

describe('updating outdated night records', () => {
  it('rewrites the files to what Classify shows, after a checked backup', async () => {
    const { files, patchSources } = olderProjectFiles()
    const before = open(files, patchSources)
    const processed = createDirectory('_processed', files)

    const { rewrite, backupPath } = await updateNightRecordFiles({ packageDir: processed, manifest, outdated: before.outdated!, now: NOW })
    const after = snapshot(processed)

    expect(backupPath).toBe(BACKUP)
    expect(rewrite.changed).toEqual(['cameraDays', 'deployments', 'sessions', 'morphoCovers', 'patches'])
    for (const key of ['patches', 'camera-days', 'deployments', 'sessions', 'morpho-covers']) {
      expect(after[`${BACKUP}/02_records/${key}.ndjson`]).toBe(files[`02_records/${key}.ndjson`])
    }
    // Identifications and the manifest aren't touched.
    expect(after['03_classifications/hs.ndjson']).toBe(files['03_classifications/hs.ndjson'])
    expect(after['dataset.json']).toBe(files['dataset.json'])

    // Opening it again: the files now match, and every patch is in the same night.
    const reopened = open(after, patchSources)
    expect(reopened.outdated).toBeNull()
    expect(reopened.shownIn).toEqual(before.shownIn)
  })

  it('changes only the ids in each patch line', async () => {
    const { files, patchSources } = olderProjectFiles()
    const processed = createDirectory('_processed', files)
    await updateNightRecordFiles({ packageDir: processed, manifest, outdated: open(files, patchSources).outdated!, now: NOW })
    const after = snapshot(processed)

    const lines = (text: string) => text.trim().split('\n').map((line) => JSON.parse(line) as Record<string, unknown>)
    const oldRows = lines(files['02_records/patches.ndjson'])
    const newRows = lines(after['02_records/patches.ndjson'])
    expect(newRows.map((r) => Object.keys(r))).toEqual(oldRows.map((r) => Object.keys(r)))
    newRows.forEach((row, i) => {
      const { deploymentID: _d, cameraDayID: _c, sessionID: _s, ...rest } = row
      const { deploymentID: _od, cameraDayID: _oc, sessionID: _os, ...oldRest } = oldRows[i]
      expect(rest).toEqual(oldRest)
    })
    expect(newRows[6]).toMatchObject({
      deploymentID: 'multistream_1~Aquabugs_AB25_doblarQuinde_2026-11-14',
      cameraDayID: 'multistream_1~Aquabugs_AB25_doblarQuinde_2026-11-14__2026-11-14',
      sessionID: 'multistream_1~Aquabugs_AB25_doblarQuinde_2026-11-14__2026-11-14',
    })
  })

  it('splits each default session into the nights it became, and moves morphospecies covers', async () => {
    const { files, patchSources } = olderProjectFiles()
    const processed = createDirectory('_processed', files)
    await updateNightRecordFiles({ packageDir: processed, manifest, outdated: open(files, patchSources).outdated!, now: NOW })
    const after = snapshot(processed)

    const sessions = after['02_records/sessions.ndjson'].trim().split('\n').map((line) => JSON.parse(line))
    // multistream_1__2026-11-14 held two deployments' nights: it becomes two sessions, same times.
    expect(sessions.filter((s) => s.start === '2026-11-14T12:00:00').map((s) => [s.sessionID, s.deploymentID])).toEqual([
      ['multistream_1~Aquabugs_AB03_prizeViper_2026-11-14__2026-11-14', 'multistream_1~Aquabugs_AB03_prizeViper_2026-11-14'],
      ['multistream_1~Aquabugs_AB25_doblarQuinde_2026-11-14__2026-11-14', 'multistream_1~Aquabugs_AB25_doblarQuinde_2026-11-14'],
    ])
    expect(sessions).toHaveLength(4)
    expect(JSON.parse(after['02_records/morpho-covers.ndjson'])).toMatchObject({
      leafGroupID: 'multistream_1~Aquabugs_AB25_doblarQuinde_2026-11-14__2026-11-14',
    })

    const deployments = after['02_records/deployments.ndjson'].trim().split('\n').map((line) => JSON.parse(line))
    expect(deployments.map((d) => [d.deploymentID, d.latitude])).toEqual([
      // frijoles_1 held one deployment, so its coordinates are that deployment's.
      ['frijoles_1~Aquabugs_AB25_prizeViper_2026-11-07', 9.1],
      ['multistream_1~Aquabugs_AB03_prizeViper_2026-11-14', undefined],
      ['multistream_1~Aquabugs_AB25_doblarQuinde_2026-11-14', undefined],
    ])
  })

  it('writes nothing when the new files would not open the same way', async () => {
    const { files, patchSources } = olderProjectFiles()
    const outdated = open(files, patchSources).outdated!
    const processed = createDirectory('_processed', files)
    const wrong: OutdatedNightRecords = {
      ...outdated,
      nightsShownFor: (list) => list.map((patch) => ({ ...patch, camera_day_id: 'somewhere__else' })),
    }

    await expect(updateNightRecordFiles({ packageDir: processed, manifest, outdated: wrong, now: NOW })).rejects.toThrow(
      /^Nothing was changed\. Opening the project with the new files would still move 8 patches\./,
    )
    expect(snapshot(processed)).toEqual(files)
  })
})
