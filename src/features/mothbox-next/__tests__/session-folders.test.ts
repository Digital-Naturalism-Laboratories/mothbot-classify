import { describe, expect, it } from 'vitest'
import {
  classifySessionFolders,
  detectionFolderInProject,
  endsInDate,
  keepDetectionsInSessionFolders,
  parseSessionFolderMarks,
  readSessionFolderMarks,
  type SessionFolderMarks,
} from '../session-folders'
import { buildDinalabMothboxV1Records } from '../adapters/dinalab-mothbox-v1/build-dinalab-adapter-records'
import { detectNewNightFolders } from '../add-new-nights'
import type { DinalabAdapterIO } from '../adapters/dinalab-mothbox-v1/adapter-io'

// The same cases as Mothbot Process's tests/test_session_folders.py: the two tools must agree.

const marks = (sessions: string[] = [], notSessions: string[] = []): SessionFolderMarks => ({
  sessions: new Set(sessions),
  notSessions: new Set(notSessions),
  exists: true,
})

function kindsOf(folders: string[], withMarks?: SessionFolderMarks, projectName = 'Project') {
  return Object.fromEntries(
    [...classifySessionFolders({ folders, marks: withMarks, projectName })].map(([folder, info]) => [folder, info.kind]),
  )
}

describe('session-folder rule', () => {
  it('reads a date only at the end of a folder name', () => {
    for (const name of ['2026-08-11', 'superDorada_2026-08-11', 'night-2026-08-11', 'Aquabugs_AB25_prizeViper_2026-11-07']) {
      expect(endsInDate(name)).toBe(true)
    }
    for (const name of ['Cactus', 'CIID_FenceYard', '2026-08-11_extra', 'x2026-08-11', 'G1', '']) {
      expect(endsInDate(name)).toBe(false)
    }
  })

  it('takes the deepest dated folders, leaving out reference folders and stray photos', () => {
    const kinds = classifySessionFolders({
      folders: [
        'DesertHouse/Cactus/superDorada_2026-08-11',
        'DesertHouse/Cactus/superDorada_2026-08-12',
        'DesertHouse/Cactus/superDorada_2026-08-11/reference',
        'DesertHouse/Cactus',
      ],
    })
    expect(kinds.get('DesertHouse/Cactus/superDorada_2026-08-11')?.kind).toBe('session')
    expect(kinds.get('DesertHouse/Cactus/superDorada_2026-08-11/reference')).toEqual({
      kind: 'inside_session',
      session: 'DesertHouse/Cactus/superDorada_2026-08-11',
    })
    expect(kinds.get('DesertHouse/Cactus')?.kind).toBe('holds_sessions')
  })

  it('nested dated folders: the deepest is the session (BionicBlitz)', () => {
    expect(
      kindsOf([
        'MarburgBioBlitz_bigpole_TalkApe_2026-06-01/TalkApe_2026-06-01/2026-06-01',
        'MarburgBioBlitz_bigpole_TalkApe_2026-06-01/TalkApe_2026-06-01',
      ]),
    ).toEqual({
      'MarburgBioBlitz_bigpole_TalkApe_2026-06-01/TalkApe_2026-06-01/2026-06-01': 'session',
      'MarburgBioBlitz_bigpole_TalkApe_2026-06-01/TalkApe_2026-06-01': 'holds_sessions',
    })
  })

  it('undated folders count only when marked; a marked folder leaves its sub-folders out', () => {
    expect(kindsOf(['CIID/CIID_FenceYard'])).toEqual({ 'CIID/CIID_FenceYard': 'undated' })
    expect(kindsOf(['AMI/G1', 'AMI/G1/thumbs', 'AMI/G1/x_2026-01-01'], marks(['AMI/G1']))).toEqual({
      'AMI/G1': 'marked_session',
      'AMI/G1/thumbs': 'inside_session',
      'AMI/G1/x_2026-01-01': 'inside_session',
    })
  })

  it('marking a folder not a session gives the session back to its parent', () => {
    const folders = ['Cactus/superDorada_2026-08-11', 'Cactus/superDorada_2026-08-11/calibration_2026-08-11']
    expect(kindsOf(folders)).toEqual({
      'Cactus/superDorada_2026-08-11': 'holds_sessions',
      'Cactus/superDorada_2026-08-11/calibration_2026-08-11': 'session',
    })
    expect(kindsOf(folders, marks([], ['Cactus/superDorada_2026-08-11/calibration_2026-08-11']))).toEqual({
      'Cactus/superDorada_2026-08-11': 'session',
      'Cactus/superDorada_2026-08-11/calibration_2026-08-11': 'marked_not_session',
    })
  })

  it('a folder inside a dated folder without detections of its own is inside it', () => {
    expect(classifySessionFolders({ folders: ['Deployment_2026-06-01/G1'] }).get('Deployment_2026-06-01/G1')).toEqual({
      kind: 'inside_session',
      session: 'Deployment_2026-06-01',
    })
  })

  it('the project folder itself can be a session', () => {
    expect(kindsOf(['', 'reference'], undefined, 'superDorada_2026-08-11')).toEqual({ '': 'session', reference: 'inside_session' })
  })

  it('reads the marks file Process writes', () => {
    const parsed = parseSessionFolderMarks(
      JSON.stringify({ format: 'mothbox-session-folders', version: 1, sessionFolders: ['CIID/CIID_FenceYard', '.'], notSessionFolders: ['x/'] }),
    )
    expect([...parsed.sessions]).toEqual(['CIID/CIID_FenceYard', ''])
    expect([...parsed.notSessions]).toEqual(['x'])
    expect(parsed.exists).toBe(true)
  })

  it('finds a detection file’s folder in the project, with or without _processed', () => {
    expect(detectionFolderInProject('_processed/Cactus/superDorada_2026-08-11/a_botdetection.json')).toBe('Cactus/superDorada_2026-08-11')
    expect(detectionFolderInProject('Cactus/superDorada_2026-08-11/a_botdetection.json')).toBe('Cactus/superDorada_2026-08-11')
    expect(detectionFolderInProject('a_botdetection.json')).toBe('')
  })
})

describe('projects processed before the rule', () => {
  const paths = [
    'CIID/CIID_FenceYard/a_botdetection.json',
    'Cactus/superDorada_2026-08-11/b_botdetection.json',
    'Cactus/superDorada_2026-08-11/reference/c_botdetection.json',
  ]

  it('with no marks file, undated folders of detections stay sessions (Italy)', () => {
    const { kept, leftOutFolders } = keepDetectionsInSessionFolders({ paths, marks: { sessions: new Set(), notSessions: new Set(), exists: false } })
    expect(kept).toEqual(['CIID/CIID_FenceYard/a_botdetection.json', 'Cactus/superDorada_2026-08-11/b_botdetection.json'])
    expect(leftOutFolders).toEqual([{ folder: 'Cactus/superDorada_2026-08-11/reference', kind: 'inside_session' }])
  })

  it('once a marks file exists, it is followed as written', () => {
    const { kept } = keepDetectionsInSessionFolders({ paths, marks: marks() })
    expect(kept).toEqual(['Cactus/superDorada_2026-08-11/b_botdetection.json'])
  })
})

function memoryIo(files: Map<string, string>): DinalabAdapterIO {
  return {
    source: {
      exists: async (p) => files.has(p),
      readText: async (p) => {
        if (!files.has(p)) throw new Error(`missing ${p}`)
        return files.get(p)!
      },
      readBinary: async (p) => new TextEncoder().encode(files.get(p) ?? '').buffer,
      findFiles: async (predicate) => [...files.keys()].filter((p) => predicate(p.split('/').pop() ?? p)),
    },
    package: {
      readText: async (p) => {
        if (!files.has(p)) throw new Error(`missing ${p}`)
        return files.get(p)!
      },
      writeText: async (p, text) => void files.set(p, text),
      copyFromSource: async () => undefined,
    },
  }
}

const shape = (patch: string) => ({ label: 'creature', patch_path: patch, points: [[1, 1], [9, 1], [9, 9], [1, 9]], shape_type: 'rotation' })

function detection(files: Map<string, string>, folder: string, photo: string) {
  files.set(`${folder}/${photo}_botdetection.json`, JSON.stringify({ shapes: [shape(`${photo}_0_m.pt.jpg`)] }))
  files.set(`${folder}/${photo}_0_m.pt.jpg`, '')
}

// A project's _processed, opened as the setup source (Process's layout).
function projectFiles() {
  const files = new Map<string, string>()
  detection(files, 'Cactus/superDorada_2026-08-11', 'dev_2026_08_11__22_00_00')
  detection(files, 'Cactus/superDorada_2026-08-11/reference', 'dev_2026_08_11__12_00_00')
  detection(files, 'Cactus', 'dev_2026_08_10__12_00_00')
  detection(files, 'AMI/G1', 'dev_2025_06_01__23_00_00')
  return files
}

describe('setup and new sessions follow the rule', () => {
  it('setup makes patches only from session folders, and reports the rest', async () => {
    const files = projectFiles()
    files.set('session-folders.json', JSON.stringify({ format: 'mothbox-session-folders', version: 1, sessionFolders: [], notSessionFolders: [] }))
    const built = await buildDinalabMothboxV1Records({
      datasetId: 'Tucson',
      io: memoryIo(files),
      retainPatchesInSource: true,
      packageRelativeSourcePrefix: '',
      packageSourceLayout: 'in_place',
    })
    expect(built.patches.map((p) => p.deployment_id)).toEqual(['Cactus'])
    expect(built.patches.map((p) => p.camera_day_id)).toEqual(['Cactus__2026-08-11'])
    expect(built.leftOutFolders).toEqual([
      { folder: 'AMI/G1', kind: 'undated', detectionFiles: 1 },
      { folder: 'Cactus', kind: 'holds_sessions', detectionFiles: 1 },
      { folder: 'Cactus/superDorada_2026-08-11/reference', kind: 'inside_session', detectionFiles: 1 },
    ])
  })

  it('a folder marked by hand is set up, with its parent as the deployment', async () => {
    const files = projectFiles()
    files.set('session-folders.json', JSON.stringify({ format: 'mothbox-session-folders', version: 1, sessionFolders: ['AMI/G1'], notSessionFolders: [] }))
    const built = await buildDinalabMothboxV1Records({
      datasetId: 'Tucson',
      io: memoryIo(files),
      retainPatchesInSource: true,
      packageRelativeSourcePrefix: '',
      packageSourceLayout: 'in_place',
    })
    expect(built.patches.map((p) => p.deployment_id).sort()).toEqual(['AMI', 'Cactus'])
  })

  it('only session folders are offered as new sessions', async () => {
    const files = projectFiles()
    files.set('session-folders.json', JSON.stringify({ format: 'mothbox-session-folders', version: 1, sessionFolders: [], notSessionFolders: [] }))
    files.set('02_records/patches.ndjson', '')
    const detection = await detectNewNightFolders(memoryIo(files))
    expect(detection.newNightFolders).toEqual(['Cactus/superDorada_2026-08-11'])
  })

  it('reads the marks from the project folder or from its _processed', async () => {
    const inProcessed = new Map([['_processed/session-folders.json', JSON.stringify({ sessionFolders: ['A/B'] })]])
    expect([...(await readSessionFolderMarks(memoryIo(inProcessed).source)).sessions]).toEqual(['A/B'])
    const none = await readSessionFolderMarks(memoryIo(new Map()).source)
    expect(none.exists).toBe(false)
  })
})
