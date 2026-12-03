import { describe, expect, it } from 'vitest'
import {
  deploymentRecordDisplayName,
  isSyntheticDefaultSite,
  shouldSkipSiteLevelInProjectsTree,
  siteDisplayNameForDeployment,
} from '../hierarchy-display-labels'
import { hydratePackageEntities } from '../hydration-bridge'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { loadMothboxNextPackageData } from '../load-package-data'
import { createNodePackageDataAccess, fixturePackageRoot, walkFixtureFiles } from './node-fixture-access'

describe('hierarchy-display-labels', () => {
  // Nothing is read out of folder names (decided 2026-12-03): a deployment is named by its folder.
  it('names a deployment by its folder, exactly', () => {
    expect(
      deploymentRecordDisplayName({
        deployment_id: 'Dinacon2025_Les_BeachPalm_hopeCobo_2025-06-20',
        site_name_from_folder: 'Les_BeachPalm',
        device_id_from_folder: 'hopeCobo',
        deployment_start_from_folder: '2025-06-20',
      }),
    ).toBe('Dinacon2025_Les_BeachPalm_hopeCobo_2025-06-20')
    expect(deploymentRecordDisplayName({ deployment_id: 'greencabin_mataYegua_2026-06-03' })).toBe('greencabin_mataYegua_2026-06-03')
  })

  it('shows the folders a deeper deployment sits in first', () => {
    expect(deploymentRecordDisplayName({ deployment_id: 'frijoles_1~Aquabugs_AB25_prizeViper_2026-11-07' })).toBe(
      'frijoles_1 › Aquabugs_AB25_prizeViper_2026-11-07',
    )
  })

  it('takes a site only from the field sheet, never from the folder name', () => {
    expect(
      siteDisplayNameForDeployment({
        siteId: 'Dinacon2025/site/Les_BeachPalm',
        deployment: { deployment_id: 'Dinacon2025_Les_BeachPalm_hopeCobo_2025-06-20', site_name_from_folder: 'Les_BeachPalm' },
      }),
    ).toBe('')
    expect(
      siteDisplayNameForDeployment({
        siteId: 'x',
        deployment: { deployment_id: 'greencabin_mataYegua_2026-06-03', site_name: 'Green cabin' },
      }),
    ).toBe('Green cabin')
  })

  it('skips the site row for a single synthetic default site', () => {
    expect(
      shouldSkipSiteLevelInProjectsTree([
        { id: 'dinacon2025/site/_default', name: 'dinacon2025' },
      ]),
    ).toBe(true)
    expect(isSyntheticDefaultSite({ id: 'dinacon2025/site/_default', name: 'dinacon2025' })).toBe(true)
    expect(
      shouldSkipSiteLevelInProjectsTree([
        { id: 'dinacon2025/site/Les_BeachPalm', name: 'Les BeachPalm' },
      ]),
    ).toBe(false)
  })
})

describe('hydratePackageEntities hierarchy names', () => {
  it('assigns distinct site, deployment, and night labels from the Dinacon fixture', async () => {
    const packageRoot = fixturePackageRoot('04_dinacon_lightweight_substrate')
    const loaded = await loadMothboxNextPackageData({
      packageRoot,
      readManifestText: () => readFile(path.join(packageRoot, 'dataset.json'), 'utf8'),
      access: createNodePackageDataAccess(packageRoot),
    })
    expect(loaded).not.toBeNull()

    const indexedByAssetPath: Record<string, { path: string; name: string; size: number }> = {}
    const walked = await walkFixtureFiles(packageRoot)
    for (const f of walked) {
      if (f.path.startsWith('01_patches/')) indexedByAssetPath[f.path] = f as any
    }

    const hydrated = hydratePackageEntities({
      datasetId: loaded!.manifest.dataset_id,
      manifest: loaded!.manifest,
      patches: loaded!.patches,
      patchSources: loaded!.patchSources,
      deployments: loaded!.deployments,
      cameraDays: loaded!.cameraDays,
      resolvedClassifications: loaded!.resolvedClassifications,
      indexedByAssetPath: indexedByAssetPath as any,
    })

    const sites = Object.values(hydrated.sites)
    const deployments = Object.values(hydrated.deployments)
    const nights = Object.values(hydrated.nights)

    // No field sheet: one unnamed site, and deployments named by their folders.
    expect(sites).toHaveLength(1)
    expect(isSyntheticDefaultSite(sites[0]!)).toBe(true)
    expect(deployments.map((d) => d.name).sort()).toEqual(
      deployments.map((d) => d.id).sort(),
    )
    expect(new Set(nights.map((n) => n.name))).toEqual(new Set(['2025-06-21', '2025-06-22']))
    expect(deployments[0]?.name).not.toEqual(nights[0]?.name)
  })

  it('rebuilds Hoya hierarchy from patch sources when package deployments are date-only', () => {
    const hydrated = hydratePackageEntities({
      datasetId: 'Hoya',
      manifest: {
        format: 'mothbox-next-dataset',
        version: 3,
        dataset_id: 'Hoya',
        folders: { records: '02_records/', classifications: '03_classifications/', patches: '01_patches/' },
        records: {
          patches: '02_records/patches.ndjson',
          deployments: '02_records/deployments.ndjson',
          camera_days: '02_records/camera-days.ndjson',
          patch_sources: '02_records/patch-sources.ndjson',
        },
      },
      patches: [
        {
          patch_id: 'patch-a.pt',
          dataset_id: 'Hoya',
          asset_path: '01_patches/a.jpg',
          deployment_id: '2025-01-26',
          camera_day_id: '2025-01-26__2025-01-27',
        },
        {
          patch_id: 'patch-b.pt',
          dataset_id: 'Hoya',
          asset_path: '01_patches/b.jpg',
          deployment_id: '2025-01-27',
          camera_day_id: '2025-01-27__2025-01-28',
        },
      ],
      patchSources: [
        {
          patch_id: 'patch-a.pt',
          original_bot_detection_path:
            'Hoya_168m_doubleParina_2025-01-26/2025-01-26/night_a_botdetection.json',
        },
        {
          patch_id: 'patch-b.pt',
          original_bot_detection_path:
            'Hoya_168m_doubleParina_2025-01-26/2025-01-27/night_b_botdetection.json',
        },
      ],
      deployments: [
        { deployment_id: '2025-01-26' },
        { deployment_id: '2025-01-27' },
      ],
      cameraDays: [
        { camera_day_id: '2025-01-26__2025-01-27', deployment_id: '2025-01-26', night_date: '2025-01-27' },
        { camera_day_id: '2025-01-27__2025-01-28', deployment_id: '2025-01-27', night_date: '2025-01-28' },
      ],
      resolvedClassifications: [],
      indexedByAssetPath: {},
      legacySourceRootName: 'Hoya_168m_doubleParina_2025-01-26',
    })

    const sites = Object.values(hydrated.sites)
    const deployments = Object.values(hydrated.deployments)
    const nights = Object.values(hydrated.nights)

    expect(sites).toHaveLength(1)
    expect(deployments).toHaveLength(1)
    expect(deployments[0]?.name).toBe('Hoya_168m_doubleParina_2025-01-26')
    expect(deployments[0]?.id).toBe('Hoya_168m_doubleParina_2025-01-26')
    expect(nights.map((night) => night.name).sort()).toEqual(['2025-01-26', '2025-01-27'])
  })
})
