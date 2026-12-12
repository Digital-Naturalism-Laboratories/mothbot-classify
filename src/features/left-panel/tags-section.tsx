import { PanelHeading } from '~/styles'
import { cn } from '~/utils/cn'
import { TagGlyph } from '~/features/tags/tag-icon'
import { ANY_TAG, toggleTag } from './tag-filter'

export type TagsSectionProps = {
  /** Tags in use in the patches shown, with how many carry each. */
  counts: Array<{ tag: string; count: number }>
  /** Patches with at least one tag. */
  taggedCount: number
  /** The ticked tags (`ANY_TAG` for any tag); empty for no tag filter. */
  selected: string[]
  onSelect: (tags: string[]) => void
  className?: string
}

/**
 * Filters the grid to tagged detections: tick tags to show detections with any of them,
 * or "Any tag" for every tagged one. Untick to clear.
 */
export function TagsSection(props: TagsSectionProps) {
  const { counts, taggedCount, selected, onSelect, className } = props
  // A ticked tag stays listed after its last detection loses it, so it can be unticked.
  const rows = [...counts]
  for (const tag of selected) {
    if (tag !== ANY_TAG && !rows.some((c) => c.tag === tag)) rows.push({ tag, count: 0 })
  }

  return (
    <div className={className}>
      <PanelHeading className='mb-6'>Tags</PanelHeading>
      {taggedCount === 0 && !selected.length ? (
        <p className='text-12 text-neutral-500'>Select detections and press T to tag them.</p>
      ) : (
        <div className='flex flex-col gap-2'>
          <TagRow name='Any tag' count={taggedCount} checked={selected.includes(ANY_TAG)} onToggle={() => onSelect(toggleTag(selected, ANY_TAG))} />
          {rows.map(({ tag, count }) => (
            <TagRow key={tag} name={tag} glyph count={count} checked={selected.includes(tag)} onToggle={() => onSelect(toggleTag(selected, tag))} />
          ))}
        </div>
      )}
    </div>
  )
}

function TagRow(props: { name: string; count: number; checked: boolean; glyph?: boolean; onToggle: () => void }) {
  const { name, count, checked, glyph, onToggle } = props
  return (
    <label
      className={cn(
        'flex cursor-pointer items-center gap-8 rounded-[4px] px-8 py-6 text-left text-13 font-medium select-none ring-inset',
        checked ? 'bg-blue-500/10 ring-1 ring-blue-500/10 hover:bg-blue-500/20' : 'bg-background hover:bg-blue-500/5',
      )}
    >
      <input type='checkbox' checked={checked} onChange={onToggle} className='shrink-0 rounded accent-blue-600' />
      {glyph ? <TagGlyph name={name} size={13} className='shrink-0 text-neutral-500' /> : null}
      <span className='flex-1 truncate'>{name}</span>
      <span className='text-11 font-mono text-muted-foreground'>{count}</span>
    </label>
  )
}
