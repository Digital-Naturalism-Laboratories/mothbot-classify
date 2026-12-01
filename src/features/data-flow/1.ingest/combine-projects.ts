/**
 * Combining a project's older per-folder records into one set, on request.
 *
 * Scanning only notes which projects could be combined (`projectsToCombineStore`);
 * the home page asks before doing it, because on a big project it can take a long
 * time. Until then the project's folders open on their own, as before.
 */
import { atom } from 'nanostores'
import { toast } from 'sonner'
import { beginActivity, type ActivityHandle } from '~/stores/app-activity'
import { activeDatasetFolderNameStore, setActiveDatasetFolderName } from '~/stores/datasets-registry'
import { resetAllEntityStores } from '~/stores/entities'
import { mothboxNextPackageStore } from '~/features/mothbox-next/active-package'
import { invalidatePackageSessionCache } from '~/features/data-flow/3.persist/package-session-cache'
import { combineProjectPackages, finishInterruptedCombine, STOPPABLE_COMBINE_STEPS } from './combine-project-packages'
import type { ProjectToCombine } from './project-folder'

export const projectsToCombineStore = atom<ProjectToCombine[]>([])
export const isCombiningProjectsStore = atom(false)

const COMBINE_TOAST_ID = 'combine-project-records'

/**
 * Combines each project in turn. Returns true when anything on disk changed (a project
 * was combined, or one failed part way through writing), so the folder is scanned again;
 * that scan also puts a part-written project back as it was.
 */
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
        const failedWhileWriting = writing
        writing = false
        if (controller.signal.aborted && !failedWhileWriting) {
          toast.info(`Stopped combining ${project.folderName}`, {
            id: COMBINE_TOAST_ID,
            duration: 10000,
            description: 'Nothing in the project was changed. Its folders still open on their own.',
          })
          break
        }
        console.log('🚨 combineProjects: failed', { project: project.folderName, err })
        // Chrome can't hold one piece of text over ~512 MB; past about 800k patches a
        // combined record file would be bigger than that.
        const tooBig = err instanceof RangeError && /string length/i.test(err.message)
        const reason = tooBig
          ? 'Its folders are too big to combine into one set of records in the browser (one record file would be over 500 MB). They keep opening on their own.'
          : err instanceof Error
            ? err.message
            : String(err)
        if (failedWhileWriting) combinedAny = true // the rescan puts the part-written files back
        toast.error(`Couldn't combine ${project.folderName}`, {
          id: COMBINE_TOAST_ID,
          duration: 15000,
          description: failedWhileWriting
            ? `${reason} It stopped part way through writing; the records are being put back from the backup.`
            : `${reason} Its records were not changed.`,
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

const INTERRUPTED_TOAST_ID = 'interrupted-combine'

/**
 * Finishes, or undoes, combines that stopped part way (see finishInterruptedCombine).
 * Returns true when anything on disk changed, so the folder should be scanned again.
 */
export async function putRightInterruptedCombines(projects: ProjectToCombine[], activity: ActivityHandle): Promise<boolean> {
  let changed = false
  for (const project of projects) {
    try {
      const outcome = await finishInterruptedCombine({
        processed: project.processed,
        onProgress: (message) => activity.update({ detail: `${project.folderName}: ${message}`, done: undefined, total: undefined }),
      })
      if (outcome.kind === 'none') continue
      changed = true
      if (outcome.kind === 'rolled-back') {
        toast.info(`${project.folderName} is back as it was before combining`, {
          id: INTERRUPTED_TOAST_ID,
          duration: 15000,
          description: 'Combining its records was cut off while writing, so the partly written files were put back. Nothing was lost; you can combine again.',
        })
      } else if (outcome.kind === 'finished') {
        toast.success(`Finished combining ${project.folderName}`, {
          id: INTERRUPTED_TOAST_ID,
          duration: 15000,
          description: `An earlier combine was cut off while tidying up. Its old per-folder records match the backup in _processed/${outcome.backupPath} and were removed.`,
        })
      } else {
        toast.warning(`${project.folderName} was only partly combined`, {
          id: INTERRUPTED_TOAST_ID,
          duration: 30000,
          description: `${outcome.changed.join(', ')} changed after the combine backed them up (_processed/${outcome.backupPath}), so they were left as they are and still open on their own. Don’t combine again until someone has compared them with the backup.`,
        })
      }
    } catch (err) {
      console.log('🚨 putRightInterruptedCombines: failed', { project: project.folderName, err })
    }
  }
  return changed
}
