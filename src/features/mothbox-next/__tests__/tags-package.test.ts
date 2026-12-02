import { describe, expect, it } from 'vitest'
import {
  cleanTagName,
  currentPatchTags,
  parsePatchTagChanges,
  parseTagRecords,
  serializeNdjsonLines,
  tagKey,
} from '../tags-package'

describe('tags package files', () => {
  it('matches tag names regardless of case and spacing', () => {
    expect(cleanTagName('  Needs   attention ')).toBe('Needs attention')
    expect(tagKey('needs  Attention')).toBe(tagKey('Needs attention'))
  })

  it('reads the project tags once each, keeping the first spelling and skipping damaged lines', () => {
    const text = '{"name":"Wing damage","addedBy":"AQ"}\nnot json\n{"name":"wing  DAMAGE"}\n{"name":"Pollen"}\n{}\n'
    expect(parseTagRecords(text)).toEqual(['Wing damage', 'Pollen'])
  })

  it('replays tag changes in order: the latest line for a tag wins', () => {
    const changes = parsePatchTagChanges(
      serializeNdjsonLines([
        { patchID: 'p1', tag: 'Starred', action: 'add', changedBy: 'AQ' },
        { patchID: 'p1', tag: 'Multiple creatures', action: 'add' },
        { patchID: 'p2', tag: 'Starred', action: 'add' },
        { patchID: 'p1', tag: 'starred', action: 'remove' },
        { patchID: 'p2', tag: 'Starred', action: 'remove' },
        { patchID: 'p3', tag: 'Needs attention', action: 'add' },
        { patchID: 'p3', tag: 'needs attention', action: 'add' },
      ]),
    )
    expect(currentPatchTags(changes)).toEqual({ p1: ['Multiple creatures'], p3: ['Needs attention'] })
  })

  it('skips lines without a detection, a tag or a known action, and reads older snake_case ids', () => {
    const text = [
      '{"patchID":"p1","tag":"Starred"}',
      '{"tag":"Starred","action":"add"}',
      '{"patchID":"p1","tag":" ","action":"add"}',
      '{"patchID":"p1","tag":"Starred","action":"toggle"}',
      '{"patch_id":"p2","tag":"Starred","action":"add"}',
    ].join('\n')
    expect(parsePatchTagChanges(text)).toEqual([{ patchID: 'p2', tag: 'Starred', action: 'add' }])
  })

  it('writes nothing for no records, and one line per record otherwise', () => {
    expect(serializeNdjsonLines([])).toBe('')
    expect(serializeNdjsonLines([{ name: 'A' }, { name: 'B' }])).toBe('{"name":"A"}\n{"name":"B"}\n')
  })
})
