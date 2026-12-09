import { atom } from 'nanostores'

/**
 * Long-running work Classify is doing right now (scanning the projects folder,
 * combining records, …), so the loading screen and nav can say what is happening
 * instead of a bare spinner. Each step reports what it is on and, when it knows,
 * how far through it is.
 */
export type AppActivity = {
  id: string
  /** What is being done, e.g. "Combining Datasets into one project". */
  label: string
  /** The current step, e.g. "Reading Alaska records". */
  detail?: string
  done?: number
  total?: number
  startedAt: number
  /** Present while the work can be stopped safely. */
  onStop?: () => void
  /** Why Stop isn't offered right now (e.g. mid-write). */
  stopHint?: string
  stopping?: boolean
}

export type ActivityUpdate = Partial<Pick<AppActivity, 'label' | 'detail' | 'done' | 'total' | 'stopHint' | 'stopping'>> & {
  /** `null` removes the Stop button. */
  onStop?: (() => void) | null
}

export type ActivityHandle = {
  update: (update: ActivityUpdate) => void
  end: () => void
}

export const appActivitiesStore = atom<AppActivity[]>([])

let nextId = 0

export function beginActivity(params: { label: string; detail?: string; onStop?: () => void }): ActivityHandle {
  const id = `activity-${++nextId}`
  appActivitiesStore.set([...appActivitiesStore.get(), { id, startedAt: Date.now(), ...params }])
  return {
    update: (update) => {
      appActivitiesStore.set(
        appActivitiesStore.get().map((activity) => {
          if (activity.id !== id) return activity
          const { onStop, ...rest } = update
          const next: AppActivity = { ...activity, ...rest }
          if (onStop === null) delete next.onStop
          else if (onStop) next.onStop = onStop
          return next
        }),
      )
    },
    end: () => appActivitiesStore.set(appActivitiesStore.get().filter((activity) => activity.id !== id)),
  }
}

/** Runs *work* as a named activity that ends however the work finishes. */
export async function withActivity<T>(label: string, work: (activity: ActivityHandle) => Promise<T>): Promise<T> {
  const activity = beginActivity({ label })
  try {
    return await work(activity)
  } finally {
    activity.end()
  }
}

export function formatElapsed(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000))
  if (seconds < 60) return `${seconds}s`
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes}m ${String(seconds % 60).padStart(2, '0')}s`
  return `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, '0')}m`
}
