// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { mkdtemp, mkdir, readFile, readdir, writeFile, cp } from 'node:fs/promises'
import { execFileSync } from 'node:child_process'
import path from 'node:path'
import { tmpdir } from 'node:os'
import { loadMothboxNextPackageData } from '~/features/mothbox-next/load-package-data'
import { createNodePackageDataAccess, fixturePackageRoot } from '~/features/mothbox-next/__tests__/node-fixture-access'
import { planPackageZip } from '~/features/data-flow/4.export/package-zip/plan-package-zip'
import { writePackageZip } from '~/features/data-flow/4.export/package-zip/write-package-zip'
import { mergeCollaboratorRecords, type RecordTexts } from '~/features/mothbox-next/merge-collaborator-records'
import { parseDatasetManifest } from '~/features/mothbox-next/dataset-manifest'
import { PACKAGE_CLUSTER_CHANGES_RECORD, parseClusterChanges } from '~/features/mothbox-next/cluster-changes-package'
import { PACKAGE_MORPHOSPECIES_RECORD, parseMorphospeciesCatalog } from '~/features/mothbox-next/morphospecies-catalog-package'
import { parseClassificationRecords } from '~/features/mothbox-next/parse-package-records'
import { openZip } from '../read-zip'
import { collaboratorSourceFromZip } from '../collaborator-source'
import { readTheirSide } from '../run-collaborator-import'

const root = fixturePackageRoot('04_dinacon_lightweight_substrate')
const KITE2 = 'grupoKite_2025_06_23__04_56_19_HDR0_2_Mothbot_last.pt'
const HOPE0 = 'hopeCobo_2025_06_22__04_58_06_HDR0_0_Mothbot_yolo11m_4500_imgsz1600_b1_2024-01-18.pt'

async function load(dir: string) {
  return (await loadMothboxNextPackageData({
    packageRoot: '',
    readManifestText: () => readFile(path.join(dir, 'dataset.json'), 'utf8'),
    access: createNodePackageDataAccess(dir),
  }))!
}

async function myTexts(dir: string): Promise<RecordTexts> {
  const texts: RecordTexts = {}
  for (const folder of ['02_records', '03_classifications']) {
    for (const name of await readdir(path.join(dir, folder))) {
      if (name.endsWith('.ndjson')) texts[`${folder}/${name}`] = await readFile(path.join(dir, folder, name), 'utf8')
    }
  }
  return texts
}

async function zipBytes(
  plan: ReturnType<typeof planPackageZip>,
  readWorkspace: (p: string) => Promise<File | null> = async () => null,
  compress = false,
) {
  const chunks: Uint8Array[] = []
  await writePackageZip({
    plan,
    readFile: async (rel, entry) => {
      if (entry.from === 'workspace') return readWorkspace(entry.sourcePath ?? rel)
      try {
        return new File([await readFile(path.join(root, rel))], path.basename(rel))
      } catch {
        return null
      }
    },
    writable: new WritableStream<Uint8Array>({ write: (chunk) => void chunks.push(chunk) }),
    compress,
  })
  return Buffer.concat(chunks.map((c) => Buffer.from(c)))
}

describe('sending changes back and importing them', () => {
  it('a records-only export of one session, edited and zipped, merges back', async () => {
    const loaded = await load(root)
    const manifestText = await readFile(path.join(root, 'dataset.json'), 'utf8')
    const kiteSession = loaded.patches.find((p) => p.patch_id === KITE2)!.camera_day_id!
    const clusterLines =
      JSON.stringify({ patchID: KITE2, clusterID: 2, changedAt: '2026-12-10T10:00:00.000Z', changedBy: 'AQ' }) +
      '\n' +
      JSON.stringify({ patchID: HOPE0, clusterID: 5, changedAt: '2026-12-10T10:00:00.000Z', changedBy: 'AQ' }) +
      '\n'

    const plan = planPackageZip({
      loaded,
      manifestText,
      cameraDayIds: [kiteSession],
      recordsOnly: true,
      patchScopedRecordTexts: { [PACKAGE_CLUSTER_CHANGES_RECORD]: clusterLines },
      morphospecies: [{ name: 'sp. A', morphoKey: 'sp. a', detections: 3, coverImage: '01_patches/x.jpg' }],
      speciesLists: [{ sourcePath: 'Species/panama.csv', fileName: 'panama.csv' }],
    })
    // Records only: no images or detection files (and no morphospecies cover images).
    expect(plan.entries.filter((e) => e.kind === 'file' && e.role !== 'species-list')).toEqual([])
    expect(plan.entries.filter((e) => e.kind === 'file' && e.role === 'species-list').map((e) => e.path)).toEqual([
      '_specieslists/panama.csv',
      '_specieslists/panama.gbif.json',
    ])
    expect(plan.speciesListCount).toBe(1)

    // What Matt did: identified a detection.
    plan.entries.push({
      kind: 'text',
      path: '03_classifications/matt.ndjson',
      text:
        JSON.stringify({
          patch_id: KITE2,
          classifier_id: 'matt',
          classifier_type: 'human',
          classification_type: 'taxon',
          label: 'Erebidae',
          taxon: { scientificName: 'Erebidae', order: 'Lepidoptera', family: 'Erebidae' },
          classified_at: 1_800_000_000_000,
          identification_id: 'matt-1',
          identifier_name: 'Matt',
        }) + '\n',
    })
    const bytes = await zipBytes(
      plan,
      async (p) => (p.endsWith('.csv') ? new File(['taxonID,scientificName\n1,X\n'], 'panama.csv') : null),
      true,
    )
    // Records only is compressed; Python checks the archive independently.
    const zipDir = await mkdtemp(path.join(tmpdir(), 'records-zip-'))
    await writeFile(path.join(zipDir, 'r.zip'), bytes)
    execFileSync('python3', ['-c', 'import sys, zipfile; z = zipfile.ZipFile(sys.argv[1]); assert z.testzip() is None; assert any(i.compress_type == 8 for i in z.infolist())', path.join(zipDir, 'r.zip')])

    const source = await collaboratorSourceFromZip(new File([bytes], 'matt.zip'))
    const theirs = await readTheirSide(source)
    expect(theirs.speciesListPaths).toEqual(['_specieslists/panama.csv'])
    expect(parseClusterChanges(theirs.texts[PACKAGE_CLUSTER_CHANGES_RECORD]!).map((c) => c.patchID)).toEqual([KITE2])
    // The merge doesn't read the morphospecies list, but it travelled.
    expect(theirs.texts[PACKAGE_MORPHOSPECIES_RECORD]).toBeUndefined()
    expect(parseMorphospeciesCatalog((await source.readText(PACKAGE_MORPHOSPECIES_RECORD))!).map((m) => m.name)).toEqual(['sp. A'])
    expect(theirs.exportedAt).toMatch(/^\d{4}-/)

    const mine = { manifest: loaded.manifest, texts: await myTexts(root), patches: loaded.patches }
    const merged = mergeCollaboratorRecords({ mine, theirs })
    expect(merged.report.newIdentifications).toBe(1)
    expect(merged.report.people[0]).toMatchObject({ name: 'Matt', detections: 1 })
    const mattFile = merged.writes.find((w) => w.path === '03_classifications/matt.ndjson')!
    expect(parseClassificationRecords(mattFile.text).map((r) => r.identification_id)).toEqual(['matt-1'])
    // Its cluster change is new to this copy of the fixture, so it comes in too.
    expect(merged.report.clusterChanges).toBe(1)
  })

  it('reads a zip made by Finder: compressed, inside a folder, with __MACOSX entries', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'finder-zip-'))
    const project = path.join(dir, 'MyProject_from_Matt')
    await mkdir(project)
    await cp(root, path.join(project, '_processed'), { recursive: true })
    await mkdir(path.join(dir, '__MACOSX', 'MyProject_from_Matt', '_processed'), { recursive: true })
    await writeFile(path.join(dir, '__MACOSX', 'MyProject_from_Matt', '_processed', '._dataset.json'), 'junk')
    const zipPath = path.join(dir, 'back.zip')
    execFileSync('python3', [
      '-c',
      'import sys, os, zipfile\n' +
        'z = zipfile.ZipFile(sys.argv[1], "w", zipfile.ZIP_DEFLATED)\n' +
        'for base, dirs, files in os.walk(sys.argv[2]):\n' +
        '  for f in files:\n' +
        '    full = os.path.join(base, f)\n' +
        '    rel = os.path.relpath(full, sys.argv[2])\n' +
        '    if rel != "back.zip": z.write(full, rel)\n' +
        'z.close()',
      zipPath,
      dir,
    ])

    const zip = await openZip(new File([await readFile(zipPath)], 'back.zip'))
    expect(zip.entries.some((e) => e.method === 8)).toBe(true)

    const source = await collaboratorSourceFromZip(new File([await readFile(zipPath)], 'back.zip'))
    const manifest = parseDatasetManifest(JSON.parse((await source.readText('dataset.json'))!))
    expect(manifest?.dataset_id).toBe('dinacon2025_lightweight_substrate')
    expect((await source.listFiles('03_classifications')).sort()).toEqual(['03_classifications/_bot.ndjson', '03_classifications/bf.ndjson'])
    expect(await source.readText('03_classifications/bf.ndjson')).toBe(await readFile(path.join(root, '03_classifications/bf.ndjson'), 'utf8'))
  })

  it('refuses a file that is not a zip, and a zip without a project', async () => {
    await expect(collaboratorSourceFromZip(new File(['hello, not a zip at all, just some text'], 'x.zip'))).rejects.toThrow(/not a zip/)
    const dir = await mkdtemp(path.join(tmpdir(), 'nozip-'))
    const zipPath = path.join(dir, 'other.zip')
    execFileSync('python3', ['-c', 'import sys, zipfile; z = zipfile.ZipFile(sys.argv[1], "w"); z.writestr("notes.txt", "hi"); z.close()', zipPath])
    await expect(collaboratorSourceFromZip(new File([await readFile(zipPath)], 'other.zip'))).rejects.toThrow(/no dataset.json/)
  })
})

describe('compressed records-only zips', () => {
  it('are much smaller than stored ones, and read back the same', async () => {
    const loaded = await load(root)
    const manifestText = await readFile(path.join(root, 'dataset.json'), 'utf8')
    // A big records file, as real projects have.
    const plan = planPackageZip({ loaded, manifestText, recordsOnly: true })
    const big = Array.from({ length: 20_000 }, (_, i) => JSON.stringify({ patchID: `p${i}`, tag: 'Starred', action: 'add' })).join('\n') + '\n'
    plan.entries.push({ kind: 'text', path: '02_records/big.ndjson', text: big })
    const stored = await zipBytes(plan)
    const compressed = await zipBytes(plan, undefined, true)
    expect(compressed.length).toBeLessThan(stored.length / 5)
    const source = await collaboratorSourceFromZip(new File([compressed], 'c.zip'))
    expect(await source.readText('02_records/big.ndjson')).toBe(big)
    expect(await source.readText('dataset.json')).toBe(manifestText)
  })
})
