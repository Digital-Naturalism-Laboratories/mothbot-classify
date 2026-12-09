import { useState } from 'react'
import { useStore } from '@nanostores/react'
import { Button } from '~/components/ui/button'
import {
  closeOpenProjectForCombine,
  combineProjects,
  isCombiningProjectsStore,
  projectsToCombineStore,
} from '~/features/data-flow/1.ingest/combine-projects'
import { useScanDatasetsFolderMutation } from '~/features/data-flow/1.ingest/files-queries'
import { AppActivityPanel } from '~/components/app-activity-panel'

function listNames(names: string[]) {
  if (names.length <= 1) return names.join('')
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`
}

/**
 * Asks before combining a project's older per-folder records into one set. On a big
 * project this reads and backs up every record file, so it never starts by itself.
 */
export function CombineProjectsBanner() {
  const projects = useStore(projectsToCombineStore)
  const isCombining = useStore(isCombiningProjectsStore)
  const scan = useScanDatasetsFolderMutation()
  const [dismissed, setDismissed] = useState(false)

  if (isCombining) {
    return (
      <div className='mb-12 rounded-md border border-blue-200 bg-blue-50 px-12 py-10'>
        <div className='mb-8 text-13 text-neutral-700'>
          Combining records. Keep this tab open; projects can be opened again once it finishes.
        </div>
        <AppActivityPanel className='w-full' />
      </div>
    )
  }
  if (!projects.length || dismissed) return null

  async function onCombine() {
    closeOpenProjectForCombine()
    const combined = await combineProjects(projects)
    if (combined) await scan.mutateAsync()
  }

  return (
    <div className='mb-12 rounded-md border border-amber-300 bg-amber-50 px-12 py-10 text-13 text-neutral-800'>
      {projects.map((project) => (
        <p key={project.packagePath} className='text-pretty'>
          <span className='font-medium'>{project.folderName}</span> keeps separate records for{' '}
          {project.folders.length === 1 ? 'the folder' : `${project.folders.length} folders`} {listNames(project.folders)}.
        </p>
      ))}
      <p className='mt-4 text-pretty text-neutral-600'>
        Classify can combine them into one project. It backs up every record file first, and nothing is lost. On a big
        project this can take a long time; you’ll see its progress and can stop it until the writing starts. Until then,
        each folder opens on its own as before.
      </p>
      <div className='mt-8 flex gap-8'>
        <Button size='sm' onClick={() => void onCombine()}>
          Combine now
        </Button>
        <Button size='sm' variant='outline' onClick={() => setDismissed(true)}>
          Not now
        </Button>
      </div>
    </div>
  )
}
