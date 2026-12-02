import { useEffect, useMemo, useRef, useState } from 'react'
import { useStore } from '@nanostores/react'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '~/components/ui/dialog'
import { Kbd } from '~/components/atomic/Kbd'
import { cn } from '~/utils/cn'
import { addCustomTag, availableTagsStore, patchHasTag, patchTagsStore, setTagOnPatches } from './tags-store'
import { TagGlyph } from './tag-icon'

export type TagDialogProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** The selected detections the tags apply to. */
  patchIds: readonly string[]
}

type TagState = 'all' | 'some' | 'none'

/**
 * Tags the selected detections. 1–9 (or a click) turns a tag on for all of them, or
 * off when all of them already have it; a new name typed at the bottom becomes a tag
 * of the project's own and is put on them. T or Esc closes.
 */
export function TagDialog(props: TagDialogProps) {
  const { open, onOpenChange, patchIds } = props
  const tags = useStore(availableTagsStore)
  const byPatch = useStore(patchTagsStore)
  const [newName, setNewName] = useState('')
  const inputRef = useRef<HTMLInputElement>(null)

  const states = useMemo(() => {
    const out: Record<string, TagState> = {}
    for (const tag of tags) {
      let count = 0
      for (const id of patchIds) if (patchHasTag(byPatch[id], tag)) count++
      out[tag] = count === 0 ? 'none' : count === patchIds.length ? 'all' : 'some'
    }
    return out
  }, [tags, byPatch, patchIds])

  function toggle(tag: string) {
    void setTagOnPatches({ patchIds, tag, on: states[tag] !== 'all' })
  }

  async function addNew() {
    const name = await addCustomTag(newName)
    setNewName('')
    if (name) await setTagOnPatches({ patchIds, tag: name, on: true })
  }

  // The night view's hotkeys (A agrees, E marks Non-Target, …) listen on the window.
  // While this is open, its own keys come first and every other key stops here, so a
  // stray letter can't change the selected detections. Typing in the name box, Esc,
  // Tab and Enter pass through as usual.
  const latest = useRef({ tags, toggle, onOpenChange })
  latest.current = { tags, toggle, onOpenChange }
  useEffect(() => {
    if (!open) return
    function onKeyDown(event: KeyboardEvent) {
      const target = event.target as HTMLElement | null
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) return
      if (['Escape', 'Tab', 'Enter', ' '].includes(event.key)) return
      const { tags: current, toggle: toggleTag, onOpenChange: setOpen } = latest.current
      const plain = !event.metaKey && !event.ctrlKey && !event.altKey
      if (plain && /^[1-9]$/.test(event.key)) {
        const tag = current.at(Number(event.key) - 1)
        if (tag) toggleTag(tag)
      } else if (plain && event.key.toLowerCase() === 'n') {
        inputRef.current?.focus()
      } else if (plain && event.key.toLowerCase() === 't') {
        setOpen(false)
      }
      event.preventDefault()
      // Immediate: the hotkeys listen on the window too, so a key sent to the window
      // itself would otherwise still reach them.
      event.stopImmediatePropagation()
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [open])

  useEffect(() => {
    if (!open) setNewName('')
  }, [open])

  const count = patchIds.length

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className='w-[380px]' onClose={() => onOpenChange(false)}>
        <DialogHeader>
          <DialogTitle>
            Tag {count.toLocaleString()} detection{count === 1 ? '' : 's'}
          </DialogTitle>
        </DialogHeader>

        <div className='mt-12 flex flex-col gap-2' role='group' aria-label='Tags'>
          {tags.map((tag, index) => {
            const state = states[tag] ?? 'none'
            return (
              <button
                key={tag}
                type='button'
                onClick={() => toggle(tag)}
                aria-pressed={state === 'all' ? true : state === 'some' ? 'mixed' : false}
                className={cn(
                  'flex items-center gap-10 rounded-md px-8 py-6 text-left text-13 hover:bg-neutral-100 dark:hover:bg-neutral-800',
                  state === 'all' && 'font-medium',
                )}
              >
                <span
                  className={cn(
                    'flex h-16 w-16 shrink-0 items-center justify-center rounded-sm border text-[11px] leading-none',
                    state === 'none' ? 'border-neutral-300' : 'border-blue-600 bg-blue-600 text-white',
                  )}
                  aria-hidden
                >
                  {state === 'all' ? '✓' : state === 'some' ? '–' : ''}
                </span>
                <TagGlyph name={tag} size={14} className='shrink-0 text-neutral-500' />
                <span className='flex-1 truncate'>{tag}</span>
                {state === 'some' ? <span className='text-11 text-neutral-500'>some</span> : null}
                {index < 9 ? <Kbd>{index + 1}</Kbd> : null}
              </button>
            )
          })}
        </div>

        <form
          className='mt-12 flex items-center gap-8 border-t border-neutral-200 pt-12 dark:border-neutral-700'
          onSubmit={(e) => {
            e.preventDefault()
            void addNew()
          }}
        >
          <input
            ref={inputRef}
            className='flex-1 rounded border px-8 py-6 text-13 outline-none ring-1 ring-inset ring-black/10 focus:ring-black/30'
            placeholder='New tag…'
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            autoComplete='off'
            aria-label='New tag name'
          />
          <Kbd>N</Kbd>
        </form>
        <p className='mt-8 text-11 text-neutral-500'>
          A tag sits beside the identification and doesn't change it. Press T or Esc to close.
        </p>
      </DialogContent>
    </Dialog>
  )
}
