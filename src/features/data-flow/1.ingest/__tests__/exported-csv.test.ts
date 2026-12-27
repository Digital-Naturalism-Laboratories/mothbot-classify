// @vitest-environment node
// (jsdom's File has no text())
import { describe, expect, it } from 'vitest'
import { isExportedObservationsHeader, leaveOutExportedCsvs } from '../exported-csv'

const GBIF_SPECIES_LIST = 'taxonKey\tscientificName\tacceptedTaxonKey\tacceptedScientificName\tnumberOfOccurrences\ttaxonRank\ttaxonomicStatus\tkingdom\tkingdomKey\tphylum\tclass\torder\tfamily\tgenus\tspecies'
const CLASSIFY_NOW = 'taxaListDOI,taxaListExclusions,kingdom,phylum,class,order,family,genus,species,identifiedBy,identifierType,deploymentID,imageID,detectedBy,filePath,clusterID'
const CLASSIFY_BEFORE = 'species_list_doi,kingdom,phylum,class,order,family,genus,species,morphospecies,taxonID,commonName,scientificName,name,deployment,image_id,identifiedBy,detectionBy,detection_confidence,ID_confidence,mothbox,filepath'

const entry = (path: string, header: string) => ({ path, file: new File([`${header}\n1,2,3\n`], path.split('/').pop()!) })

describe('isExportedObservationsHeader', () => {
  it.each([
    ['Classify, now', CLASSIFY_NOW],
    ['Classify, before the columns were renamed', CLASSIFY_BEFORE],
    ['Antenna', 'deploymentyear,deploymentcode,timestamp,orderlabel,orderscore,detectionid,cropurl,sourceimageid'],
    ['Camtrap DP', 'observationID,deploymentID,mediaID,eventStart,observationLevel,observationType,scientificName'],
    ['iNaturalist', 'id,observed_on,time_zone,quality_grade,url,scientific_name,taxon_family_name'],
  ])('recognizes %s', (_, header) => {
    expect(isExportedObservationsHeader(header.split(','))).toBe(true)
  })

  it.each([
    ['a GBIF species list', GBIF_SPECIES_LIST.split('\t')],
    ['a GBIF occurrence download', 'gbifID,datasetKey,occurrenceID,kingdom,phylum,class,order,family,genus,species,eventDate'.split(',')],
    ['a hand-made list', ['order', 'family', 'genus', 'species', 'notes']],
    ['a Darwin Core checklist', ['taxonID', 'scientificName', 'kingdom', 'family', 'taxonRank']],
  ])('keeps %s', (_, headers) => {
    expect(isExportedObservationsHeader(headers)).toBe(false)
  })
})

describe('leaveOutExportedCsvs', () => {
  it('leaves out exports wherever they are, and keeps lists', async () => {
    const files = [entry('Tucson/usa.csv', GBIF_SPECIES_LIST), entry('Tucson/my export.csv', CLASSIFY_NOW), entry('old.csv', CLASSIFY_BEFORE)]
    expect((await leaveOutExportedCsvs(files)).map((f) => f.path)).toEqual(['Tucson/usa.csv'])
  })

  it('keeps whatever the user put in a species folder', async () => {
    const files = [entry('_processed/_specieslists/seen last year.csv', CLASSIFY_NOW)]
    expect(await leaveOutExportedCsvs(files)).toHaveLength(1)
  })

  it('reads quoted headers, and keeps files it cannot read', async () => {
    const quoted = CLASSIFY_NOW.split(',').map((name) => `"${name}"`).join(',')
    const unreadable = { path: 'x.csv', handle: { getFile: async () => { throw new Error('gone') } } }
    expect(await leaveOutExportedCsvs([entry('a.csv', quoted), unreadable])).toEqual([unreadable])
  })
})
