// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { loadMothboxNextPackageData } from '../load-package-data'
import { createNodePackageDataAccess, fixturePackageRoot } from './node-fixture-access'
import { withAppendedIdentifications } from '../persist/apply-appended-identifications'
import { flattenClassificationFiles, resolveCurrentClassifications } from '../resolve-classifications'
import { occurrenceIdByPatchFromRecords } from '../identifications'
import type { ClassificationRecord } from '../records'

const root = fixturePackageRoot('04_dinacon_lightweight_substrate')
const HOPE0 = 'hopeCobo_2025_06_22__04_58_06_HDR0_0_Mothbot_yolo11m_4500_imgsz1600_b1_2024-01-18.pt'
const KITE2 = 'grupoKite_2025_06_23__04_56_19_HDR0_2_Mothbot_last.pt'

async function load() {
  return (await loadMothboxNextPackageData({
    packageRoot: '',
    readManifestText: () => readFile(path.join(root, 'dataset.json'), 'utf8'),
    access: createNodePackageDataAccess(root),
  }))!
}

const row = (patch_id: string, extra: Partial<ClassificationRecord>): ClassificationRecord => ({
  patch_id,
  classifier_id: 'bf',
  classifier_type: 'human',
  classification_type: 'taxon',
  label: 'Noctuidae',
  taxon: { scientificName: 'Noctuidae' },
  classified_at: 1_800_000_000_000,
  identification_id: `${patch_id}-${extra.classification_type ?? 'taxon'}`,
  ...extra,
})

const byPatch = (rows: Array<{ patch_id: string; identification_id?: string; classification_type: string }>) =>
  Object.fromEntries(rows.map((r) => [r.patch_id, `${r.classification_type}:${r.identification_id ?? ''}`]))

describe('updating the loaded project after a save, without reading it again', () => {
  it('gives the same determinations as determining everything again', async () => {
    const loaded = await load()
    const appended = [
      row(KITE2, {}),
      row(HOPE0, { classification_type: 'withdrawn', withdraws: `bf::${HOPE0}`, label: null, taxon: null }),
    ]
    const updated = withAppendedIdentifications({ loaded, path: '03_classifications/bf.ndjson', rows: appended })

    const files = updated.classificationFiles
    expect(files.find((f) => f.path.endsWith('bf.ndjson'))!.rows.slice(-2)).toEqual(appended)
    const full = resolveCurrentClassifications({
      rows: flattenClassificationFiles({ files }),
      occurrenceIdByPatch: occurrenceIdByPatchFromRecords(loaded.patches),
    })
    expect(byPatch(updated.resolvedClassifications)).toEqual(byPatch(full))
    expect(updated.resolvedClassifications.find((r) => r.patch_id === HOPE0)?.classifier_type).toBe('bot')
    expect(updated.resolvedClassifications.find((r) => r.patch_id === KITE2)?.label).toBe('Noctuidae')
    // The loaded records it was given are left as they were.
    expect(loaded.classificationFiles.find((f) => f.path.endsWith('bf.ndjson'))!.rows).toHaveLength(2)
  })

  it('adds a new person’s file', async () => {
    const loaded = await load()
    const updated = withAppendedIdentifications({ loaded, path: '03_classifications/matt.ndjson', rows: [row(KITE2, { classifier_id: 'matt' })] })
    expect(updated.classificationFiles.map((f) => f.path)).toContain('03_classifications/matt.ndjson')
  })
})
