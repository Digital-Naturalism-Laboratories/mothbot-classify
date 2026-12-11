import { useEffect, useState } from 'react'
import { idbGet } from '~/utils/index-db'
import { readFileBlob, type FileSystemDirectoryHandleLike } from '~/utils/fs-directory-handle'
import { persistenceConstants } from '~/features/data-flow/3.persist/files.persistence'
import { mothboxNextPackageStore } from '~/features/mothbox-next/active-package'
import { joinPackagePath } from '~/features/mothbox-next/package-paths'

// Object URLs for cover images, by package path; kept for the page's life (a few dozen small images).
const urls = new Map<string, Promise<string | null>>()

function coverUrl(path: string): Promise<string | null> {
  const key = `${mothboxNextPackageStore.get()?.manifest.dataset_id ?? ''}\u0000${path}`
  let url = urls.get(key)
  if (!url) {
    url = (async () => {
      try {
        const root = (await idbGet(persistenceConstants.IDB_NAME, persistenceConstants.IDB_STORE, 'projectsRoot')) as
          | FileSystemDirectoryHandleLike
          | null
        if (!root) return null
        const file = await readFileBlob(root, joinPackagePath(mothboxNextPackageStore.get()?.packageRoot ?? '', path))
        return URL.createObjectURL(file)
      } catch {
        return null
      }
    })()
    urls.set(key, url)
  }
  return url
}

/**
 * The cover image of a morphospecies that came with a collaborator export (its patch is
 * in the export, though maybe not in any session sent). Renders nothing until loaded.
 */
export function ReferenceCoverThumb(props: { path?: string; className?: string }) {
  const { path } = props
  const [url, setUrl] = useState<string | null>(null)
  useEffect(() => {
    if (!path) return
    let cancelled = false
    void coverUrl(path).then((loaded) => {
      if (!cancelled) setUrl(loaded)
    })
    return () => {
      cancelled = true
    }
  }, [path])
  if (!url) return null
  return <img src={url} alt='' className={props.className ?? 'h-32 w-32 shrink-0 rounded object-cover'} loading='lazy' />
}
