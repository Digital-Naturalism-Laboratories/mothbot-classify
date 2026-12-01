import { useEffect, useState } from 'react'
import { useStore } from '@nanostores/react'
import { Loader } from '~/components/atomic/Loader'
import { Progress } from '~/components/ui/progress'
import { appActivitiesStore, formatElapsed, type AppActivity } from '~/stores/app-activity'
import { cn } from '~/utils/cn'

/** Re-renders every second so elapsed times tick while something is running. */
function useNow(active: boolean) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!active) return
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [active])
  return now
}

function countText(activity: AppActivity) {
  if (activity.total === undefined) return null
  return `${(activity.done ?? 0).toLocaleString()} / ${activity.total.toLocaleString()}`
}

function StopButton({ activity }: { activity: AppActivity }) {
  if (!activity.onStop) return null
  return (
    <button
      className='shrink-0 rounded border border-red-300 px-6 py-2 text-11 font-medium text-red-600 hover:bg-red-50'
      onClick={() => activity.onStop?.()}
    >
      Stop
    </button>
  )
}

/** Everything Classify is busy with, with step, count and time spent. For the loading screen. */
export function AppActivityPanel({ className }: { className?: string }) {
  const activities = useStore(appActivitiesStore)
  const now = useNow(activities.length > 0)
  if (!activities.length) return null
  return (
    <div className={cn('flex w-[420px] max-w-full flex-col gap-12', className)} aria-live='polite'>
      {activities.map((activity) => {
        const count = countText(activity)
        const percent = activity.total ? Math.min(100, ((activity.done ?? 0) / activity.total) * 100) : undefined
        return (
          <div key={activity.id} className='rounded-md border bg-white px-12 py-10 text-left'>
            <div className='flex items-center gap-8'>
              <span className='min-w-0 flex-1 truncate text-13 font-medium text-neutral-800'>{activity.label}</span>
              <span className='shrink-0 font-mono text-11 text-neutral-500'>{formatElapsed(now - activity.startedAt)}</span>
              <StopButton activity={activity} />
            </div>
            {activity.detail ? <div className='mt-4 truncate text-12 text-neutral-600'>{activity.detail}</div> : null}
            {percent !== undefined ? (
              <div className='mt-6 flex items-center gap-8'>
                <Progress value={percent} className='h-4 flex-1' />
                <span className='shrink-0 font-mono text-11 text-neutral-500'>{count}</span>
              </div>
            ) : null}
            {activity.stopHint && !activity.onStop ? <div className='mt-4 text-11 text-neutral-500'>{activity.stopHint}</div> : null}
          </div>
        )
      })}
    </div>
  )
}

/** One line for the nav: the newest activity, its step and count. */
export function AppActivityLine() {
  const activities = useStore(appActivitiesStore)
  const now = useNow(activities.length > 0)
  const activity = activities[activities.length - 1]
  if (!activity) return null
  const count = countText(activity)
  const text = [activity.label, activity.detail, count].filter(Boolean).join(' · ')
  return (
    <div className='flex min-w-0 items-center gap-8 text-12 text-neutral-600' aria-live='polite' aria-busy title={text}>
      <Loader size={14} className='inline-block shrink-0' />
      <span className='truncate whitespace-nowrap'>{text}</span>
      <span className='shrink-0 font-mono text-11 text-neutral-400'>{formatElapsed(now - activity.startedAt)}</span>
      <StopButton activity={activity} />
    </div>
  )
}
