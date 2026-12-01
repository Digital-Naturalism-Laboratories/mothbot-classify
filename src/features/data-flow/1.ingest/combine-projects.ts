/**
 * Combining a project's older per-folder records into one set, on request.
 *
 * Scanning only notes which projects could be combined (`projectsToCombineStore`);
 * the home page asks before doing it, because on a big project it can take a long
 * time. Until then the project's folders open on their own, as before.
 */
import { atom } from 'nanostores'
import { toast } from 'sonner'
import { beginActivity } from '~/stores/app-activity'
import { activeDatasetFolderNameStore, setActiveDatasetFolderName } from '~/stores/datasets-registry'
import { resetAllEntityStores } from '~/stores/entities'
import { mothboxNextPackageStore } from '~/features/mothbox-next/active-package'
import { invalidatePackageSessionCache } from '~/features/data-flow/3.persist/package-session-cache'
import { combineProjectPackages, STOPPABLE_COMBINE_STEPS } from './combine-project-packages'
import type { ProjectToCombine } from './project-folder'

export const projectsToCombineStore = atom<ProjectToCombine[]>([])
export const isCombiningProjectsStore = atom(false)

const COMBINE_TOAST_ID = 'combine-project-records'

/** Combines each project in turn. Returns true when at least one was combined. */
export async function combineProjects(projects: ProjectToCombine[]): Promise<boolean> {
  if (isCombiningProjectsStore.get()) return false
  isCombiningProjectsStore.set(true)
  const controller = new AbortController()
  const stop = () => {
    controller.abort()
    activity.update({ stopping: true, detail: 'Stopping after the current file…', onStop: null })
  }
  const activity = beginActivity({ label: 'Combining project records', onStop: stop })
  // Closing the tab mid-write would leave the records half combined.
  let writing = false
  const warnBeforeLeaving = (event: BeforeUnloadEvent) => {
    if (!writing) return
    event.preventDefault()
    event.returnValue = ''
  }
  window.addEventListener('beforeunload', warnBeforeLeaving)

  let combinedAny = false
  try {
    for (const project of projects) {
      if (controller.signal.aborted) break
      activity.update({ label: `Combining ${project.folderName} into one project`, detail: undefined, done: undefined, total: undefined })
      try {
        const result = await combineProjectPackages({
          processed: project.processed,
          projectName: project.folderName,
          signal: controller.signal,
          onProgress: ({ step, message, done, total }) => {
            writing = !STOPPABLE_COMBINE_STEPS.has(step)
            activity.update({
              detail: message,
              done,
              total,
              ...(writing
                ? { onStop: null, stopHint: 'Writing the combined records — this part finishes before anything can stop.' }
                : controller.signal.aborted
                  ? {}
                  : { onStop: stop, stopHint: undefined }),
            })
          },
        })
        writing = false
        if (result) {
          combinedAny = true
          toast.success(`${project.folderName} now has one set of project records`, {
            id: COMBINE_TOAST_ID,
            duration: 10000,
            description: `Combined ${result.folders.join(', ')} (${result.patches.toLocaleString()} patches). Every identification was kept; the old files are in _processed/${result.backupPath}.`,
          })
        }
      } catch (err) {
        writing = false
        if (controller.signal.aborted) {
          toast.info(`Stopped combining ${project.folderName}`, {
            id: COMBINE_TOAST_ID,
            duration: 10000,
            description: 'Nothing in the project was changed. Its folders still open on their own.',
          })
          break
        }
        console.log('🚨 combineProjects: failed', { project: project.folderName, err })
        toast.error(`Couldn't combine ${project.folderName}`, {
          id: COMBINE_TOAST_ID,
          duration: 15000,
          description: `${err instanceof Error ? err.message : String(err)} Its records were not changed.`,
        })
      }
    }
  } finally {
    window.removeEventListener('beforeunload', warnBeforeLeaving)
    activity.end()
    isCombiningProjectsStore.set(false)
  }
  return combinedAny
}

/**
 * Closes the open project before combining: edits saved into a folder's own records
 * after the combine read them would be left behind in the backup.
 */
export function closeOpenProjectForCombine() {
  const active = activeDatasetFolderNameStore.get()
  if (!active) return
  setActiveDatasetFolderName(null)
  if (mothboxNextPackageStore.get()) {
    resetAllEntityStores()
    void invalidatePackageSessionCache(active)
  }
}
