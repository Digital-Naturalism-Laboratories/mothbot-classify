import { useMemo } from 'react'
import { useStore } from '@nanostores/react'
import { mothboxNextPackageStore } from '~/features/mothbox-next/active-package'
import { peopleInProject } from '~/features/mothbox-next/people-in-project'
import { cn } from '~/utils/cn'
import { nameBadgeColors } from '~/utils/name-badge'

/** The people who identified in the open project, as buttons to pick your name from. Nothing when there are none. */
export function KnownNames(props: { current?: string; onPick: (name: string) => void; className?: string }) {
  const files = useStore(mothboxNextPackageStore)?.loaded?.classificationFiles
  const names = useMemo(() => peopleInProject(files), [files])
  if (!names.length) return null
  const current = (props.current ?? '').trim().toLowerCase()
  return (
    <div className={cn('flex flex-wrap items-center gap-6 text-12', props.className)}>
      <span className='text-ink-secondary'>In this project:</span>
      {names.map((name) => (
        <button
          key={name}
          type='button'
          onClick={() => props.onPick(name)}
          className={cn(
            'rounded-full border px-8 py-1',
            name.toLowerCase() === current ? 'border-blue-500 bg-blue-500/10 text-blue-700' : 'border-black/15 hover:bg-black/5',
          )}
        >
          <span className='mr-4 inline-block h-8 w-8 rounded-full align-middle' style={{ background: nameBadgeColors(name).background }} />
          {name}
        </button>
      ))}
    </div>
  )
}
