import { describe, expect, it } from 'vitest'
import { currentClusters, parseClusterChanges, serializeClusterChanges } from '../cluster-changes-package'
import { clusterChangesToAppend } from '~/features/data-flow/3.persist/cluster-changes'
import { buildMorphospeciesCatalog, parseMorphospeciesCatalog, serializeMorphospeciesCatalog } from '../morphospecies-catalog-package'
import type { DetectionEntity } from '~/models/detection.types'

describe('cluster changes record', () => {
  it('the latest change wins by time, lines without a time count as oldest', () => {
    const text = serializeClusterChanges([
      { patchID: 'a', clusterID: 4, changedAt: '2026-12-10T10:05:00.000Z' },
      { patchID: 'a', clusterID: 2, changedAt: '2026-12-10T10:00:00.000Z' },
      { patchID: 'b', clusterID: 7 },
      { patchID: 'b', clusterID: -1, changedAt: '2026-12-01T00:00:00.000Z' },
    ])
    expect(Object.fromEntries(currentClusters(parseClusterChanges(text)))).toEqual({ a: 4, b: -1 })
  })

  it('skips damaged lines and reads snake_case ones', () => {
    expect(parseClusterChanges('{"patch_id":"a","cluster_id":3}\nnot json\n{"patchID":"b"}\n')).toEqual([{ patchID: 'a', clusterID: 3 }])
  })

  it('appends a line only for detections whose cluster differs from the files', () => {
    const det = (id: string, clusterId?: number) => ({ id, clusterId }) as DetectionEntity
    const lines = clusterChangesToAppend({
      detections: [det('same', 1), det('moved', 5), det('removed', -1), det('never', -1), det('none')],
      recorded: new Map([
        ['same', 1],
        ['moved', 1],
        ['removed', 2],
      ]),
      changedAt: 'T',
      changedBy: 'AQ',
    })
    expect(lines).toEqual([
      { patchID: 'moved', clusterID: 5, changedAt: 'T', changedBy: 'AQ' },
      { patchID: 'removed', clusterID: -1, changedAt: 'T', changedBy: 'AQ' },
    ])
  })
})

describe('morphospecies list for an export', () => {
  const patches = ['p1', 'p2', 'p3', 'p4'].map((id) => ({ patch_id: id, asset_path: `01_patches/${id}.jpg` }))

  it('lists each morphospecies once, with its usual spelling, cover and link', () => {
    const catalog = buildMorphospeciesCatalog({
      determinations: [
        { patch_id: 'p3', morphospecies: 'sp. A', taxon: { scientificName: 'Geometridae', family: 'Geometridae' }, classified_at: 2 },
        { patch_id: 'p2', morphospecies: 'Sp. A ', taxon: { scientificName: 'Noctuidae' }, classified_at: 1 },
        { patch_id: 'p1', morphospecies: 'sp. A' },
        { patch_id: 'p4', morphospecies: 'sp. B' },
        { patch_id: 'p4', morphospecies: null },
      ],
      patches,
      covers: { 'sp. b': { patchId: 'p4' }, 'sp. a': { patchId: 'gone' } },
      links: { 'sp. a': 'https://inat/a' },
    })
    expect(catalog).toEqual([
      {
        name: 'sp. A',
        morphoKey: 'sp. a',
        detections: 3,
        taxon: { scientificName: 'Geometridae', family: 'Geometridae' },
        // The chosen cover is gone, so the first detection's image stands in.
        coverPatchID: 'p1',
        coverImage: '01_patches/p1.jpg',
        url: 'https://inat/a',
      },
      { name: 'sp. B', morphoKey: 'sp. b', detections: 1, coverPatchID: 'p4', coverImage: '01_patches/p4.jpg' },
    ])
    expect(parseMorphospeciesCatalog(serializeMorphospeciesCatalog(catalog))).toEqual(catalog)
  })
})
