import { useStore } from '@nanostores/react'
import { atom } from 'nanostores'
import { cn } from '~/utils/cn'
import { LabeledSliderControl } from '~/components/atomic/labeled-slider-control'

export const patchColumnsStore = atom<number>(7)

/** The most grid columns the slider offers (the grid itself allows up to 24). */
export const MAX_PATCH_COLUMNS = 14

export function setPatchColumns(value: number) {
  const clamped = Math.max(1, Math.min(MAX_PATCH_COLUMNS, Math.round(value || 1)))
  patchColumnsStore.set(clamped)
}

type PatchSizeControlProps = {
  className?: string
  compact?: boolean
}

export function PatchSizeControl(props: PatchSizeControlProps) {
  const { className, compact = false } = props
  const columns = useStore(patchColumnsStore)
  const value = `${columns} col`

  return (
    <div className={cn('space-y-6', className)}>
      {compact ? null : <h3 className='text-16 font-semibold'>Grid columns</h3>}

      <LabeledSliderControl
        label='Grid columns'
        value={value}
        sliderValue={columns}
        min={1}
        max={MAX_PATCH_COLUMNS}
        step={1}
        onChange={setPatchColumns}
      />
    </div>
  )
}
