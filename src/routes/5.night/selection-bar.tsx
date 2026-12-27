import { useMemo } from 'react'
import { KeyShortcuts } from '~/components/atomic/Kbd'
import { Tooltip } from '~/components/ui-custom/tooltip'
import { Button } from '~/components/ui/button'
import { useHotkey } from '~/utils/use-hotkey'
import { cn } from '~/utils/cn'

export type SelectionBarProps = {
  selectedCount: number
  onIdentify: () => void
  onAccept: () => void
  onMarkError?: () => void
  /** Opens the tag picker for the selection. */
  onTag?: () => void
  /** How many selected detections are tagged "Needs attention"; Mark checked shows when any are. */
  needsAttentionCount?: number
  /** Removes "Needs attention" from the selection. */
  onMarkChecked?: () => void
  onUnselect: () => void
  onSelectAll: () => void
  onResetToAuto?: () => void
  onUncluster?: () => void
  onSplitCluster?: () => void
  className?: string
}

export function SelectionBar(props: SelectionBarProps) {
  const { selectedCount, onIdentify, onAccept, onMarkError, onTag, onUnselect, onSelectAll, onResetToAuto, onUncluster, onSplitCluster, className } = props
  const needsAttention = props.needsAttentionCount ?? 0

  const hasSelection = selectedCount > 0
  const label = useMemo(() => `${selectedCount} selected`, [selectedCount])

  useHotkey('d', () => { if (hasSelection) onIdentify() }, [hasSelection, onIdentify])
  useHotkey('a', () => { if (hasSelection) onAccept() }, [hasSelection, onAccept])
  useHotkey('e', () => { if (hasSelection) onMarkError?.() }, [hasSelection, onMarkError])
  useHotkey('t', () => { if (hasSelection) onTag?.() }, [hasSelection, onTag])
  useHotkey('k', () => { if (hasSelection && needsAttention) props.onMarkChecked?.() }, [hasSelection, needsAttention, props.onMarkChecked])
  useHotkey('u', () => { if (hasSelection) onUnselect() }, [hasSelection, onUnselect])
  useHotkey('shift+a', () => { onSelectAll() }, [onSelectAll])
  useHotkey('mod+a', () => { onSelectAll() }, [onSelectAll])

  if (!hasSelection) return null

  return (
    <div
      className={cn(
        'fixed bottom-16 left-1/2 z-50 -translate-x-1/2 rounded-md border bg-white/95 px-16 py-12 shadow-lg backdrop-blur supports-[backdrop-filter]:bg-white/70',
        className,
      )}
    >
      <div className='flex items-center gap-x-12'>
        <div className='text-13 text-neutral-700'>{label}</div>
        <div className='h-16 w-px bg-neutral-200' />
        <ActionButton label='Identify' keys={['D']} onClick={onIdentify} />
        <ActionButton
          label='Agree'
          keys={['A']}
          onClick={onAccept}
          tooltip='Agree with what the selected detections show (a machine’s or another person’s identification), and remove “Needs attention”'
        />
        {needsAttention && props.onMarkChecked ? (
          <ActionButton
            label={`Mark checked (${needsAttention.toLocaleString()})`}
            keys={['K']}
            onClick={props.onMarkChecked}
            tooltip='Remove “Needs attention” from the selected detections, without changing their identifications'
          />
        ) : null}
        {onMarkError ? <ActionButton label='Non-Target' keys={['E']} onClick={onMarkError} tooltip='Mark selected as Non-Target (open Identify for Error, Abiotic or your own categories)' /> : null}
        {onTag ? <ActionButton label='Tag' keys={['T']} onClick={onTag} tooltip='Tag the selected detections (Multiple creatures, Starred, Needs attention or your own)' /> : null}
        <ActionButton label='Unselect' keys={['U']} onClick={onUnselect} />
        <ActionButton label='Select All' keys={['⇧', 'A']} onClick={onSelectAll} />
        {onResetToAuto ? <ActionButton label='Reset' onClick={onResetToAuto} /> : null}
        {onUncluster ? <ActionButton label='Uncluster' onClick={onUncluster} tooltip='Remove selected from their clusters' /> : null}
        {onSplitCluster ? <ActionButton label='Split cluster' onClick={onSplitCluster} tooltip='Move selected into a new cluster' /> : null}
      </div>
    </div>
  )
}

type ActionButtonProps = { label: string; keys?: string[]; onClick: () => void; tooltip?: string }

function ActionButton(props: ActionButtonProps) {
  const { label, keys, onClick, tooltip } = props
  return (
    <Tooltip content={tooltip}>
      <Button size='sm' variant='outline' className='flex items-center gap-x-8' onClick={onClick}>
        <span>{label}</span>
        {keys && keys.length > 0 ? <KeyShortcuts keys={keys} /> : null}
      </Button>
    </Tooltip>
  )
}
