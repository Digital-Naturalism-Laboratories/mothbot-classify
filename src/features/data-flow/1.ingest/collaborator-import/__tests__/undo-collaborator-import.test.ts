// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { readFile, readdir } from 'node:fs/promises'
import path from 'node:path'
import { fixturePackageRoot } from '~/features/mothbox-next/__tests__/node-fixture-access'
import { parseDatasetManifest } from '~/features/mothbox-next/dataset-manifest'
import { parsePatchRecords } from '~/features/mothbox-next/parse-package-records'
import { mergeCollaboratorRecords, type RecordTexts } from '~/features/mothbox-next/merge-collaborator-records'
import { PACKAGE_MORPHO_LINKS_RECORD } from '~/features/mothbox-next/morpho-links-package'
import { PACKAGE_PATCH_TAGS_RECORD } from '~/features/mothbox-next/tags-package'
import { importBackupManifest, planUndo } from '../undo-collaborator-import'

const root = fixturePackageRoot('04_dinacon_lightweight_substrate')
const KITE2 = 'grupoKite_2025_06_23__04_56_19_HDR0_2_Mothbot_last.pt'
const line = (row: object) => JSON.stringify(row) + '\n'

async function fixture() {
  const texts: RecordTexts = {}
  for (const folder of ['02_records', '03_classifications']) {
    for (const name of await readdir(path.join(root, folder))) {
      if (name.endsWith('.ndjson')) texts[`${folder}/${name}`] = await readFile(path.join(root, folder, name), 'utf8')
    }
  }
  const manifest = parseDatasetManifest(JSON.parse(await readFile(path.join(root, 'dataset.json'), 'utf8')))!
  return { manifest, texts, patches: parsePatchRecords(texts['02_records/patches.ndjson']!) }
}

const mattRow = {
  patch_id: KITE2,
  classifier_id: 'matt',
  classifier_type: 'human',
  classification_type: 'taxon',
  label: 'Erebidae',
  taxon: { scientificName: 'Erebidae' },
  classified_at: 1_790_000_000_000,
  identification_id: 'matt-1',
  identifier_name: 'Matt',
}

async function mergedProject() {
  const mine = await fixture()
  const before: RecordTexts = {
    ...mine.texts,
    '03_classifications/bf.ndjson': mine.texts['03_classifications/bf.ndjson']!,
    [PACKAGE_MORPHO_LINKS_RECORD]: line({ morpho_key: 'sp. a', url: 'https://mine' }),
    [PACKAGE_PATCH_TAGS_RECORD]: line({ patchID: KITE2, tag: 'Starred', action: 'add', changedAt: '2026-12-01T00:00:00.000Z' }),
  }
  const theirs = {
    manifest: mine.manifest,
    texts: {
      ...before,
      '03_classifications/matt.ndjson': line(mattRow),
      [PACKAGE_MORPHO_LINKS_RECORD]: line({ morpho_key: 'sp. a', url: 'https://theirs' }),
      [PACKAGE_PATCH_TAGS_RECORD]:
        before[PACKAGE_PATCH_TAGS_RECORD] + line({ patchID: KITE2, tag: 'Multiple creatures', action: 'add', changedAt: '2026-12-02T00:00:00.000Z' }),
    },
  }
  const plan = mergeCollaboratorRecords({
    mine: { ...mine, texts: before },
    theirs,
    useTheirs: new Set(['morpho-link:sp. a']),
  })
  const after = { ...before }
  for (const write of plan.writes) after[write.path] = write.text
  const manifest = importBackupManifest({
    writes: plan.writes,
    existed: new Set(plan.writes.map((w) => w.path).filter((p) => p in before)),
    importedAt: '2026-12-10T00:00:00.000Z',
    from: 'matt.zip',
  })
  return { before, after, plan, manifest }
}

describe('undoing an import', () => {
  it('takes out exactly what the import added, keeping what was added since', async () => {
    const { before, after, manifest } = await mergedProject()
    // Since the import, you tagged another detection.
    const later = line({ patchID: KITE2, tag: 'Starred', action: 'remove', changedAt: '2026-12-11T00:00:00.000Z' })
    const now = { ...after, [PACKAGE_PATCH_TAGS_RECORD]: after[PACKAGE_PATCH_TAGS_RECORD] + later }
    const current = Object.fromEntries(manifest.files.map((f) => [f.path, now[f.path] ?? null]))
    const undo = planUndo({ manifest, current, backup: { [PACKAGE_MORPHO_LINKS_RECORD]: before[PACKAGE_MORPHO_LINKS_RECORD]! } })
    expect(undo.ok).toBe(true)
    if (!undo.ok) return
    const result = Object.fromEntries(undo.writes.map((w) => [w.path, w.text]))
    expect(result[PACKAGE_PATCH_TAGS_RECORD]).toBe(before[PACKAGE_PATCH_TAGS_RECORD] + later)
    expect(result[PACKAGE_MORPHO_LINKS_RECORD]).toBe(before[PACKAGE_MORPHO_LINKS_RECORD])
    // Files the import made are removed.
    expect(result['03_classifications/matt.ndjson']).toBeNull()
    expect(result['02_records/imports.ndjson']).toBeNull()
    expect(undo.rebuildDeterminations).toBe(true)
  })

  it('keeps a file the import made when lines were added to it since', async () => {
    const { after, manifest } = await mergedProject()
    const own = line({ ...mattRow, identification_id: 'matt-2', classified_at: 1_790_000_100_000 })
    const now = { ...after, '03_classifications/matt.ndjson': after['03_classifications/matt.ndjson'] + own }
    const current = Object.fromEntries(manifest.files.map((f) => [f.path, now[f.path] ?? null]))
    const undo = planUndo({ manifest, current, backup: { [PACKAGE_MORPHO_LINKS_RECORD]: 'x' } })
    expect(undo.ok && undo.writes.find((w) => w.path === '03_classifications/matt.ndjson')?.text).toBe(own)
  })

  it('refuses, naming the files, when a rewritten record changed since', async () => {
    const { after, manifest } = await mergedProject()
    const now = { ...after, [PACKAGE_MORPHO_LINKS_RECORD]: line({ morpho_key: 'sp. a', url: 'https://edited-later' }) }
    const current = Object.fromEntries(manifest.files.map((f) => [f.path, now[f.path] ?? null]))
    expect(planUndo({ manifest, current, backup: {} })).toEqual({ ok: false, changed: [PACKAGE_MORPHO_LINKS_RECORD] })
  })

  it('refuses when merged lines were edited rather than added to', async () => {
    const { after, manifest } = await mergedProject()
    const now = { ...after, '03_classifications/matt.ndjson': '' }
    const current = Object.fromEntries(manifest.files.map((f) => [f.path, now[f.path] ?? null]))
    const undo = planUndo({ manifest, current, backup: { [PACKAGE_MORPHO_LINKS_RECORD]: 'x' } })
    expect(undo).toEqual({ ok: false, changed: ['03_classifications/matt.ndjson'] })
  })
})

import { findSentSpeciesList, sentSpeciesLists } from '../select-sent-species-list'
import type { SpeciesList } from '~/features/data-flow/2.identify/species-list.store'

describe('the species list sent with an export', () => {
  const list = (id: string, extra: Partial<SpeciesList> = {}) =>
    ({ id, fileName: id, name: id, doi: '', sourcePath: `x/${id}`, recordCount: 0, records: [], ...extra }) as SpeciesList

  it('reads the lists from export-report.json, and finds the loaded one by DOI, else by file name', () => {
    const sent = sentSpeciesLists({
      speciesLists: [
        { file: '_specieslists/panama.csv', doi: 'https://doi.org/10.15468/dl.abc123', chosen: true },
        { file: '_specieslists/other.csv' },
        { nofile: true },
      ],
    })
    expect(sent.map((s) => s.file)).toEqual(['_specieslists/panama.csv', '_specieslists/other.csv'])
    // Matt already had the same GBIF download under another name: the DOI finds it.
    expect(findSentSpeciesList(sent[0]!, { 'mine.csv': list('mine.csv', { doi: 'https://doi.org/10.15468/dl.abc123' }) })).toBe('mine.csv')
    expect(findSentSpeciesList(sent[1]!, { 'other.csv': list('other.csv') })).toBe('other.csv')
    expect(findSentSpeciesList(sent[1]!, {})).toBeUndefined()
    expect(sentSpeciesLists({})).toEqual([])
  })
})
