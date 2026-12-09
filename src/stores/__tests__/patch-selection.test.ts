import { beforeEach, describe, expect, it } from 'vitest'
import { patchesStore } from '../entities/5.patches'
import {
  activeNightIdsStore,
  clearPatchSelection,
  selectedPatchIdsStore,
  selectionLeafGroupIdStore,
  setSelection,
  togglePatchSelection,
} from '../ui'

// The night view at /groups/<X>, showing night Y because Y was picked in the Sessions list
// (the address still names X).
const X = 'frijoles_1~Aquabugs_AB25_prizeViper_2026-11-07__2026-11-07'
const Y = 'frijoles_1~Aquabugs_AB26_firmTakin_2026-11-07__2026-11-07'

function patch(id: string, leafGroupId: string) {
  return { id, name: id, leafGroupId, photoId: `${id}.jpg` }
}

describe('selecting patches: click, shift-click a range, keep clicking', () => {
  beforeEach(() => {
    patchesStore.set(Object.fromEntries(['y1', 'y2', 'y3', 'y4', 'y5', 'y6'].map((id) => [id, patch(id, Y)])) as never)
    activeNightIdsStore.set(new Set([Y]))
    clearPatchSelection()
  })

  it('keeps everything selected after a range when the address names another night', () => {
    togglePatchSelection({ patchId: 'y1' })
    // Shift-click: the grid passes the address's night with the range.
    setSelection({ leafGroupId: X, patchIds: ['y1', 'y2', 'y3'] })
    togglePatchSelection({ patchId: 'y5' })
    setSelection({ leafGroupId: X, patchIds: [...selectedPatchIdsStore.get(), 'y6'] })
    togglePatchSelection({ patchId: 'y4' })

    expect([...selectedPatchIdsStore.get()].sort()).toEqual(['y1', 'y2', 'y3', 'y4', 'y5', 'y6'])
    expect(selectionLeafGroupIdStore.get()).toBe(Y)
  })

  it('still starts over when a click lands in a different night', () => {
    patchesStore.set({ ...patchesStore.get(), x1: patch('x1', X) } as never)
    setSelection({ leafGroupId: Y, patchIds: ['y1', 'y2'] })
    togglePatchSelection({ patchId: 'x1' })
    expect([...selectedPatchIdsStore.get()]).toEqual(['x1'])
    expect(selectionLeafGroupIdStore.get()).toBe(X)
  })
})
