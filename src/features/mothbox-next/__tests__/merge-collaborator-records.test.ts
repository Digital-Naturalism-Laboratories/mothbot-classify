// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { readFile, readdir } from 'node:fs/promises'
import path from 'node:path'
import { fixturePackageRoot } from './node-fixture-access'
import { parseDatasetManifest } from '../dataset-manifest'
import { parseClassificationRecords, parsePatchRecords } from '../parse-package-records'
import {
  DISAGREEMENT_TAG,
  PACKAGE_IMPORTS_RECORD,
  mergeCollaboratorRecords,
  renumberClashingClusters,
  type RecordTexts,
} from '../merge-collaborator-records'
import { PACKAGE_PATCH_TAGS_RECORD, currentPatchTags, parsePatchTagChanges } from '../tags-package'
import { PACKAGE_CLUSTER_CHANGES_RECORD, currentClusters, parseClusterChanges } from '../cluster-changes-package'
import { PACKAGE_MORPHO_LINKS_RECORD } from '../morpho-links-package'
import type { ClassificationRecord, PatchRecord } from '../records'

const root = fixturePackageRoot('04_dinacon_lightweight_substrate')

async function readSide(dir: string) {
  const texts: RecordTexts = {}
  for (const folder of ['02_records', '03_classifications']) {
    for (const name of await readdir(path.join(dir, folder))) {
      if (name.endsWith('.ndjson')) texts[`${folder}/${name}`] = await readFile(path.join(dir, folder, name), 'utf8')
    }
  }
  const manifest = parseDatasetManifest(JSON.parse(await readFile(path.join(dir, 'dataset.json'), 'utf8')))!
  return { manifest, texts }
}

async function fixture() {
  const mine = await readSide(root)
  const patches = parsePatchRecords(mine.texts['02_records/patches.ndjson']!)
  return { mine: { ...mine, patches }, patches }
}

/** Their copy: yours plus some files changed. */
function theirCopy(mine: Awaited<ReturnType<typeof readSide>>, changes: RecordTexts) {
  return { manifest: mine.manifest, texts: { ...mine.texts, ...changes } }
}

/** Applies a merge's writes to a side's texts (as the import would on disk). */
function applied(side: { texts: RecordTexts }, writes: Array<{ path: string; text: string }>) {
  const texts = { ...side.texts }
  for (const write of writes) texts[write.path] = write.text
  return texts
}

const line = (row: object) => JSON.stringify(row) + '\n'
const HOPE0 = 'hopeCobo_2025_06_22__04_58_06_HDR0_0_Mothbot_yolo11m_4500_imgsz1600_b1_2024-01-18.pt'
const KITE2 = 'grupoKite_2025_06_23__04_56_19_HDR0_2_Mothbot_last.pt'

function mattRow(patch_id: string, overrides: Partial<ClassificationRecord> = {}): ClassificationRecord {
  return {
    patch_id,
    classifier_id: 'matt',
    classifier_type: 'human',
    classification_type: 'taxon',
    label: 'Noctuidae',
    taxon: { scientificName: 'Noctuidae', kingdom: 'Animalia', order: 'Lepidoptera', family: 'Noctuidae', taxonRank: 'family' },
    classified_at: 1_800_000_000_000,
    identification_id: `id-${patch_id}-${overrides.label ?? 'n'}`,
    identifier_name: 'Matt',
    ...overrides,
  }
}

describe('merging a collaborator’s copy', () => {
  it('merges nothing from an unchanged copy', async () => {
    const { mine } = await fixture()
    const plan = mergeCollaboratorRecords({ mine, theirs: theirCopy(mine, {}) })
    expect(plan.writes).toEqual([])
    expect(plan.report.newIdentifications).toBe(0)
    expect(plan.report.datasetIdMatches).toBe(true)
  })

  it('adds their identifications to their own file, rebuilds the determinations, and flags a disagreement', async () => {
    const { mine } = await fixture()
    const theirs = theirCopy(mine, {
      '03_classifications/matt.ndjson': [mattRow(HOPE0), mattRow(KITE2), mattRow('not-in-this-project')].map(line).join(''),
      // A machine row in their copy is never taken.
      '03_classifications/_bot.ndjson': mine.texts['03_classifications/_bot.ndjson'] + line({ ...mattRow(KITE2), classifier_type: 'bot' }),
    })
    const plan = mergeCollaboratorRecords({ mine, theirs, importerName: 'AQ', sourceLabel: 'matt.zip', now: new Date('2027-01-01') })
    const written = Object.fromEntries(plan.writes.map((w) => [w.path, w.text]))

    expect(parseClassificationRecords(written['03_classifications/matt.ndjson']!).map((r) => r.patch_id)).toEqual([HOPE0, KITE2])
    expect(written['03_classifications/_bot.ndjson']).toBeUndefined()
    expect(plan.report.unknownDetections).toBe(1)
    expect(plan.report.people).toEqual([{ classifierId: 'matt', name: 'Matt', identifications: 2, detections: 2, sessions: 2 }])

    // HOPE0 had bf's "Eulepidotis folium": Matt's newer Noctuidae now shows, and the two disagree.
    const current = parseClassificationRecords(written['02_records/current-classifications.ndjson']!)
    expect(current.find((r) => r.patch_id === HOPE0)?.classifier_id).toBe('matt')
    expect(plan.report.disagreements).toHaveLength(1)
    expect(plan.report.disagreements[0]).toMatchObject({ patchIds: [HOPE0], mine: 'Eulepidotis folium', theirs: 'Noctuidae', theirsBy: 'Matt' })
    expect(currentPatchTags(parsePatchTagChanges(written[PACKAGE_PATCH_TAGS_RECORD]!))).toEqual({ [HOPE0]: [DISAGREEMENT_TAG] })
    expect(JSON.parse(written[PACKAGE_IMPORTS_RECORD]!)).toMatchObject({ from: 'matt.zip', importedBy: 'AQ', newIdentifications: 2 })

    // Existing files are only appended to: bf's file is untouched.
    expect(written['03_classifications/bf.ndjson']).toBeUndefined()

    // Importing the same copy again adds nothing.
    const again = mergeCollaboratorRecords({ mine: { ...mine, texts: applied(mine, plan.writes) }, theirs })
    expect(again.writes).toEqual([])
  })

  it('an identification that agrees is not a disagreement', async () => {
    const { mine } = await fixture()
    const bf = parseClassificationRecords(mine.texts['03_classifications/bf.ndjson']!).find((r) => r.patch_id === HOPE0)!
    const agree = { ...bf, classifier_id: 'matt', identifier_name: 'Matt', identification_id: 'agree-1', classified_at: 1_800_000_000_000 }
    const plan = mergeCollaboratorRecords({
      mine,
      theirs: theirCopy(mine, { '03_classifications/matt.ndjson': line(agree) }),
    })
    expect(plan.report.newIdentifications).toBe(1)
    expect(plan.report.disagreements).toEqual([])
    expect(plan.writes.map((w) => w.path)).not.toContain(PACKAGE_PATCH_TAGS_RECORD)
  })

  describe('settling disagreements', () => {
    const BF_HOPE0 = `bf::${HOPE0}`
    const shownFor = (plan: ReturnType<typeof mergeCollaboratorRecords>, patchId: string) =>
      parseClassificationRecords(plan.writes.find((w) => w.path === '02_records/current-classifications.ndjson')!.text).find(
        (r) => r.patch_id === patchId,
      )
    const agreesIn = (plan: ReturnType<typeof mergeCollaboratorRecords>) =>
      parseClassificationRecords(plan.writes.find((w) => w.path === '03_classifications/aq.ndjson')?.text ?? '')

    it('keep mine: theirs goes into the history; an Agree by the importer keeps the one here shown', async () => {
      const { mine } = await fixture()
      const theirs = theirCopy(mine, { '03_classifications/matt.ndjson': line(mattRow(HOPE0)) })
      const plan = mergeCollaboratorRecords({
        mine,
        theirs,
        disagreements: 'keep-mine',
        importerName: 'AQ',
        importerClassifierId: 'aq',
        now: new Date('2027-01-01'),
      })
      expect(plan.report.disagreements).toHaveLength(1)
      expect(plan.report.disagreementsSettledByAgree).toBe(1)
      expect(plan.writes.map((w) => w.path)).toContain('03_classifications/matt.ndjson')
      expect(plan.writes.map((w) => w.path)).not.toContain(PACKAGE_PATCH_TAGS_RECORD)
      const [agree] = agreesIn(plan)
      expect(agree).toMatchObject({ classifier_id: 'aq', identifier_name: 'AQ', agreed_with: BF_HOPE0, label: 'Eulepidotis folium' })
      expect(agree!.classified_at).toBeGreaterThan(1_800_000_000_000)
      expect(shownFor(plan, HOPE0)).toMatchObject({ classifier_id: 'aq', label: 'Eulepidotis folium' })

      // Importing the same copy again adds nothing.
      const after = { ...mine, texts: applied(mine, plan.writes) }
      expect(mergeCollaboratorRecords({ mine: after, theirs, disagreements: 'keep-mine', importerClassifierId: 'aq' }).writes).toEqual([])
    })

    it('keep mine adds nothing where the one here is already newer', async () => {
      const { mine } = await fixture()
      const older = mattRow(HOPE0, { classified_at: 1_700_000_000_000 })
      const plan = mergeCollaboratorRecords({
        mine,
        theirs: theirCopy(mine, { '03_classifications/matt.ndjson': line(older) }),
        disagreements: 'keep-mine',
        importerClassifierId: 'aq',
      })
      expect(plan.report.disagreements).toHaveLength(1)
      expect(plan.report.disagreementsSettledByAgree).toBe(0)
      expect(agreesIn(plan)).toEqual([])
      expect(shownFor(plan, HOPE0)?.classifier_id).toBe('bf')
    })

    it('take theirs: an Agree by the importer shows theirs where the one here is newer', async () => {
      const { mine } = await fixture()
      const older = mattRow(HOPE0, { classified_at: 1_700_000_000_000 })
      const plan = mergeCollaboratorRecords({
        mine,
        theirs: theirCopy(mine, { '03_classifications/matt.ndjson': line(older) }),
        disagreements: 'take-theirs',
        importerName: 'AQ',
        importerClassifierId: 'aq',
      })
      expect(plan.report.disagreementsSettledByAgree).toBe(1)
      expect(agreesIn(plan)[0]).toMatchObject({ agreed_with: older.identification_id, label: 'Noctuidae' })
      expect(shownFor(plan, HOPE0)).toMatchObject({ classifier_id: 'aq', label: 'Noctuidae' })
      expect(plan.writes.map((w) => w.path)).not.toContain(PACKAGE_PATCH_TAGS_RECORD)
    })

    it('take theirs adds nothing where theirs is already newer', async () => {
      const { mine } = await fixture()
      const plan = mergeCollaboratorRecords({
        mine,
        theirs: theirCopy(mine, { '03_classifications/matt.ndjson': line(mattRow(HOPE0)) }),
        disagreements: 'take-theirs',
        importerClassifierId: 'aq',
      })
      expect(plan.report.disagreementsSettledByAgree).toBe(0)
      expect(shownFor(plan, HOPE0)?.classifier_id).toBe('matt')
    })
  })

  it('reports new morphospecies, and the same name used for different moths', async () => {
    const { mine } = await fixture()
    const myMorpho = mattRow(KITE2, {
      classifier_id: 'bf',
      identifier_name: 'BF',
      identification_id: 'bf-m',
      morphospecies: 'sp. A',
      classification_type: 'morphospecies',
      taxon: { scientificName: 'Geometridae', order: 'Lepidoptera', family: 'Geometridae' },
    })
    const texts = { ...mine.texts, '03_classifications/bf.ndjson': mine.texts['03_classifications/bf.ndjson'] + line(myMorpho) }
    const theirs = theirCopy(mine, {
      ...texts,
      '03_classifications/matt.ndjson': [
        mattRow(HOPE0, { morphospecies: 'Sp. A', classification_type: 'morphospecies', label: 'a' }),
        mattRow(KITE2, { morphospecies: 'sp. B', classification_type: 'morphospecies', label: 'b' }),
      ]
        .map(line)
        .join(''),
    })
    const plan = mergeCollaboratorRecords({ mine: { ...mine, texts }, theirs })
    expect(plan.report.morphospecies.new).toEqual(['sp. B'])
    expect(plan.report.morphospecies.clashes).toEqual([{ name: 'Sp. A', mine: 'Lepidoptera › Geometridae', theirs: 'Lepidoptera › Noctuidae' }])
  })

  it('tags: the latest change wins, wherever it sits in the file', async () => {
    const { mine } = await fixture()
    const added = { patchID: KITE2, tag: 'Starred', action: 'add', changedAt: '2026-12-10T10:00:00.000Z', changedBy: 'AQ' }
    const olderRemoval = { patchID: KITE2, tag: 'Starred', action: 'remove', changedAt: '2026-12-09T10:00:00.000Z', changedBy: 'Matt' }
    const texts = { ...mine.texts, [PACKAGE_PATCH_TAGS_RECORD]: line(added) }
    const plan = mergeCollaboratorRecords({
      mine: { ...mine, texts },
      theirs: theirCopy(mine, { [PACKAGE_PATCH_TAGS_RECORD]: line(added) + line(olderRemoval) }),
    })
    expect(plan.report.tagChanges).toBe(1)
    const merged = plan.writes.find((w) => w.path === PACKAGE_PATCH_TAGS_RECORD)!.text
    expect(merged.startsWith(line(added))).toBe(true)
    expect(currentPatchTags(parsePatchTagChanges(merged))).toEqual({ [KITE2]: ['Starred'] })
  })

  it('links set differently keep yours unless you take theirs', async () => {
    const { mine } = await fixture()
    const link = (url: string, key = 'sp. a') => line({ morpho_key: key, url })
    const texts = { ...mine.texts, [PACKAGE_MORPHO_LINKS_RECORD]: link('https://mine') }
    const theirs = theirCopy(mine, { [PACKAGE_MORPHO_LINKS_RECORD]: link('https://theirs') + link('https://new', 'sp. b') })

    const keep = mergeCollaboratorRecords({ mine: { ...mine, texts }, theirs })
    expect(keep.report.conflicts).toEqual([
      { id: 'morpho-link:sp. a', kind: 'morpho-link', label: 'sp. a', mine: 'https://mine', theirs: 'https://theirs' },
    ])
    expect(keep.report.added.morphoLinks).toBe(1)
    const kept = keep.writes.find((w) => w.path === PACKAGE_MORPHO_LINKS_RECORD)!.text
    expect(kept).toContain('https://mine')
    expect(kept).toContain('https://new')

    const take = mergeCollaboratorRecords({ mine: { ...mine, texts }, theirs, useTheirs: new Set(['morpho-link:sp. a']) })
    expect(take.writes.find((w) => w.path === PACKAGE_MORPHO_LINKS_RECORD)!.text).toContain('https://theirs')
  })

  it('says when the copy is of another project', async () => {
    const { mine } = await fixture()
    const plan = mergeCollaboratorRecords({
      mine,
      theirs: { manifest: { ...mine.manifest, dataset_id: 'someone_else' }, texts: mine.texts },
    })
    expect(plan.report.datasetIdMatches).toBe(false)
    expect(plan.report.theirDatasetId).toBe('someone_else')
  })
})

describe('merging cluster changes', () => {
  const patches: PatchRecord[] = ['p1', 'p2', 'p3', 'p4'].map((id, i) => ({
    patch_id: id,
    dataset_id: 'd',
    asset_path: `${id}.jpg`,
    camera_day_id: 'S',
    cluster_id: i % 3,
  }))
  const at = (minute: number) => `2026-12-10T10:${String(minute).padStart(2, '0')}:00.000Z`

  it('gives their new cluster another number when yours already has it', () => {
    const mine = [{ patchID: 'p1', clusterID: 3, changedAt: at(1), changedBy: 'AQ' }]
    const incoming = [
      { patchID: 'p2', clusterID: 3, changedAt: at(2), changedBy: 'Matt' },
      { patchID: 'p3', clusterID: 3, changedAt: at(2), changedBy: 'Matt' },
      { patchID: 'p4', clusterID: 1, changedAt: at(3), changedBy: 'Matt' },
    ]
    const result = renumberClashingClusters({ incoming, mine, patches })
    expect(result.changes.map((c) => [c.patchID, c.clusterID])).toEqual([
      ['p2', 4],
      ['p3', 4],
      ['p4', 1],
    ])
    expect(result.renumbered).toEqual([{ sessionId: 'S', from: 3, to: 4, by: 'Matt' }])
  })

  it('keeps a number when no one else here uses it', () => {
    const incoming = [{ patchID: 'p2', clusterID: 7, changedAt: at(2), changedBy: 'Matt' }]
    expect(renumberClashingClusters({ incoming, mine: [], patches }).changes[0]!.clusterID).toBe(7)
  })

  it('re-importing keeps the earlier renumbering and adds nothing twice', async () => {
    const mine = (await fixture()).mine
    // A session with three detections (grupoKite's).
    const sessionId = mine.patches.find((p) => p.patch_id === KITE2)!.camera_day_id!
    const [a, b, c] = mine.patches.filter((p) => p.camera_day_id === sessionId)
    const myLine = { patchID: a!.patch_id, clusterID: 3, changedAt: at(1), changedBy: 'AQ' }
    const theirFirst = { patchID: b!.patch_id, clusterID: 3, changedAt: at(2), changedBy: 'Matt' }
    const myTexts = { ...mine.texts, [PACKAGE_CLUSTER_CHANGES_RECORD]: line(myLine) }

    const first = mergeCollaboratorRecords({
      mine: { ...mine, texts: myTexts },
      theirs: theirCopy(mine, { [PACKAGE_CLUSTER_CHANGES_RECORD]: line(theirFirst) }),
    })
    const afterFirst = applied({ texts: myTexts }, first.writes)
    expect(currentClusters(parseClusterChanges(afterFirst[PACKAGE_CLUSTER_CHANGES_RECORD]!)).get(b!.patch_id)).toBe(4)

    // Later Matt moves another detection into his cluster 3 and sends everything again.
    const theirLater = { patchID: c!.patch_id, clusterID: 3, changedAt: at(5), changedBy: 'Matt' }
    const second = mergeCollaboratorRecords({
      mine: { ...mine, texts: afterFirst },
      theirs: theirCopy(mine, { [PACKAGE_CLUSTER_CHANGES_RECORD]: line(theirFirst) + line(theirLater) }),
    })
    const changes = parseClusterChanges(second.writes.find((w) => w.path === PACKAGE_CLUSTER_CHANGES_RECORD)!.text)
    expect(changes).toHaveLength(3)
    expect(changes[2]).toMatchObject({ patchID: c!.patch_id, clusterID: 4 })
  })
})
