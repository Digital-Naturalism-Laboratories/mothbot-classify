import { PanelHeading } from '~/styles'
import { cn } from '~/utils/cn'
import { TagGlyph } from '~/features/tags/tag-icon'

/** The filter value for "any tag at all". */
export const ANY_TAG = '__any__'

export type TagsSectionProps = {
  /** Tags in use in the patches shown, with how many carry each. */
  counts: Array<{ tag: string; count: number }>
  /** Patches with at least one tag. */
  taggedCount: number
  /** The tag the grid is filtered to, `ANY_TAG`, or null for no tag filter. */
  selected: string | null
  onSelect: (tag: string | null) => void
  className?: string
}

/** Filters the grid to tagged detections. Clicking the chosen row again clears it. */
export function TagsSection(props: TagsSectionProps) {
  const { counts, taggedCount, selected, onSelect, className } = props
  const pick = (tag: string) => onSelect(selected === tag ? null : tag)
  // The chosen tag stays listed after its last detection loses it, so the filter can be cleared.
  const rows =
    selected && selected !== ANY_TAG && !counts.some((c) => c.tag === selected) ? [...counts, { tag: selected, count: 0 }] : counts

  return (
    <div className={className}>
      <PanelHeading className='mb-6'>Tags</PanelHeading>
      {taggedCount === 0 && !selected ? (
        <p className='text-12 text-neutral-500'>Select detections and press T to tag them.</p>
      ) : (
        <div className='flex flex-col gap-2'>
          <TagRow name='Any tag' count={taggedCount} selected={selected === ANY_TAG} onSelect={() => pick(ANY_TAG)} />
          {rows.map(({ tag, count }) => (
            <TagRow key={tag} name={tag} glyph count={count} selected={selected === tag} onSelect={() => pick(tag)} />
          ))}
        </div>
      )}
    </div>
  )
}

function TagRow(props: { name: string; count: number; selected: boolean; glyph?: boolean; onSelect: () => void }) {
  const { name, count, selected, glyph, onSelect } = props
  return (
    <button
      type='button'
      onClick={onSelect}
      aria-pressed={selected}
      className={cn(
        'flex items-center gap-8 rounded-[4px] px-8 py-6 text-left text-13 font-medium select-none ring-inset',
        selected ? 'bg-blue-500/10 ring-1 ring-blue-500/10 hover:bg-blue-500/20' : 'bg-background hover:bg-blue-500/5',
      )}
    >
      {glyph ? <TagGlyph name={name} size={13} className='shrink-0 text-neutral-500' /> : null}
      <span className='flex-1 truncate'>{name}</span>
      <span className='text-11 font-mono text-muted-foreground'>{count}</span>
    </button>
  )
}
