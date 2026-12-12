import { useMemo, useRef, useState } from 'react'
import { useStore } from '@nanostores/react'
import { toast } from 'sonner'
import { ArchiveIcon } from 'lucide-react'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '~/components/ui/dialog'
import { Button } from '~/components/ui/button'
import { Switch } from '~/components/ui/switch'
import { saveUserSession, userSessionStore } from '~/stores/ui'
import { KnownNames } from '~/components/known-names'
import { mothboxNextPackageStore, originalSourceFolderStore } from '~/features/mothbox-next/active-package'
import { leafGroupsStore } from '~/stores/entities/leaf-groups'
import { idbGet } from '~/utils/index-db'
import { ensureReadWritePermission, persistenceConstants } from '~/features/data-flow/3.persist/files.persistence'
import { getFileHandle, readFileBlob, readTextFile, type FileSystemDirectoryHandleLike } from '~/utils/fs-directory-handle'
import { PACKAGE_MORPHO_LINKS_RECORD } from '~/features/mothbox-next/morpho-links-package'
import { PACKAGE_MORPHO_COVERS_RECORD } from '~/features/mothbox-next/morpho-covers-package'
import { PACKAGE_DEVICE_TYPES_RECORD } from '~/features/mothbox-next/device-types-records'
import { PACKAGE_PATCH_TAGS_RECORD, PACKAGE_TAGS_RECORD } from '~/features/mothbox-next/tags-package'
import { PACKAGE_CLUSTER_CHANGES_RECORD } from '~/features/mothbox-next/cluster-changes-package'
import { buildMorphospeciesCatalog } from '~/features/mothbox-next/morphospecies-catalog-package'
import { morphoCoversStore } from '~/features/data-flow/3.persist/covers'
import { morphoLinksStore } from '~/features/data-flow/3.persist/links'
import { speciesListsStore } from '~/features/data-flow/2.identify/species-list.store'
import { projectSpeciesSelectionStore } from '~/stores/species/project-species-list'
import { requireDatasetsFolderHandle } from '~/features/data-flow/1.ingest/datasets-folder-handle'
import { speciesListsForExport } from './export-species-lists'
import { formatTodayYyyyMm_Dd, PACKAGE_EXPORTS_FOLDER, sanitizeForFileName } from '../export-utils'
import { planPackageZip, sessionsForExport } from './plan-package-zip'
import { writePackageZip, type PackageZipProgress } from './write-package-zip'

type Props = {
  open: boolean
  onClose: () => void
  /** Sessions ticked when the dialog opens; all when empty. */
  initialLeafGroupIds?: string[]
}

/**
 * Exports the processed side of chosen sessions as a zip for a collaborator. The unzipped
 * folder opens in Classify as a package. Renders nothing while closed.
 */
export function PackageZipDialog(props: Props) {
  if (!props.open) return null
  return <PackageZipDialogBody {...props} />
}

function PackageZipDialogBody(props: Props) {
  const { onClose } = props
  const active = useStore(mothboxNextPackageStore)
  const leafGroups = useStore(leafGroupsStore)
  const loaded = active?.loaded
  const sessions = useMemo(() => (loaded ? sessionsForExport(loaded) : []), [loaded])

  const [chosen, setChosen] = useState<Set<string>>(() => {
    const initial = (props.initialLeafGroupIds ?? []).filter((id) => sessions.some((s) => s.id === id))
    return new Set(initial.length ? initial : sessions.map((s) => s.id))
  })
  const [includeNobg, setIncludeNobg] = useState(true)
  const [includePhotos, setIncludePhotos] = useState(false)
  const [recordsOnly, setRecordsOnly] = useState(false)
  const [includeMorpho, setIncludeMorpho] = useState(true)
  const [includeSpeciesLists, setIncludeSpeciesLists] = useState(true)
  const speciesLists = useStore(speciesListsStore)
  const speciesSelection = useStore(projectSpeciesSelectionStore)
  const covers = useStore(morphoCoversStore)
  const links = useStore(morphoLinksStore)

  // The project's morphospecies (all sessions) and the lists its identifications use.
  const morphospecies = useMemo(
    () =>
      loaded
        ? buildMorphospeciesCatalog({ determinations: loaded.resolvedClassifications, patches: loaded.patches, covers, links })
        : [],
    [loaded, covers, links],
  )
  const listsToSend = useMemo(
    () =>
      loaded
        ? speciesListsForExport({
            chosenListId: speciesSelection?.[loaded.manifest.dataset_id],
            rows: loaded.classificationFiles.flatMap((file) => file.rows),
            speciesLists: speciesLists || {},
          })
        : [],
    [loaded, speciesSelection, speciesLists],
  )
  const [progress, setProgress] = useState<PackageZipProgress | null>(null)
  const abortRef = useRef<AbortController | null>(null)

  const chosenPatchCount = sessions.filter((s) => chosen.has(s.id)).reduce((sum, s) => sum + s.patchCount, 0)
  const running = progress !== null

  function toggle(id: string) {
    const next = new Set(chosen)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    setChosen(next)
  }

  async function onExport() {
    if (!active || !loaded || !chosen.size) return
    const root = (await idbGet(persistenceConstants.IDB_NAME, persistenceConstants.IDB_STORE, 'projectsRoot')) as
      | FileSystemDirectoryHandleLike
      | null
    if (!root) {
      toast.error('The project folder is not available — reopen the project and try again.')
      return
    }

    const datasetName = sanitizeForFileName(active.manifest.title || active.manifest.dataset_id || 'dataset')
    const scopeName = chosen.size === sessions.length ? 'all-sessions' : `${chosen.size}-session${chosen.size === 1 ? '' : 's'}`
    const fileName = `${datasetName}_${scopeName}${recordsOnly ? '_records' : ''}_${formatTodayYyyyMm_Dd()}.zip`

    const target = await openZipTarget({ root, fileName })
    if (!target) return

    const extraRecordTexts: Record<string, string> = {}
    for (const path of [PACKAGE_MORPHO_LINKS_RECORD, PACKAGE_MORPHO_COVERS_RECORD, PACKAGE_DEVICE_TYPES_RECORD, PACKAGE_TAGS_RECORD]) {
      try {
        extraRecordTexts[path] = await readTextFile(root, path)
      } catch {
        // optional record
      }
    }
    // One line per detection change: only the chosen sessions' lines go.
    const patchScopedRecordTexts: Record<string, string> = {}
    for (const path of [PACKAGE_PATCH_TAGS_RECORD, PACKAGE_CLUSTER_CHANGES_RECORD]) {
      try {
        patchScopedRecordTexts[path] = await readTextFile(root, path)
      } catch {
        // optional record
      }
    }
    const workspace = includeSpeciesLists && listsToSend.length ? await requireDatasetsFolderHandle({ mode: 'read' }) : null
    let manifestText: string
    try {
      manifestText = await readTextFile(root, 'dataset.json')
    } catch (err) {
      toast.error('Could not read dataset.json', { description: String(err) })
      return
    }

    const plan = planPackageZip({
      loaded,
      manifestText,
      cameraDayIds: chosen.size === sessions.length ? undefined : [...chosen],
      includeNobgPatches: includeNobg,
      includeSourcePhotos: includePhotos,
      extraRecordTexts,
      patchScopedRecordTexts,
      recordsOnly,
      morphospecies: includeMorpho ? morphospecies : [],
      speciesLists: workspace ? listsToSend.map((list) => ({ sourcePath: list.sourcePath, fileName: list.fileName })) : [],
    })

    const controller = new AbortController()
    abortRef.current = controller
    setProgress({ done: 0, total: plan.entries.length, path: '' })
    try {
      const result = await writePackageZip({
        plan,
        readFile: async (path, entry) => {
          if (entry.from === 'workspace') {
            if (!workspace || !entry.sourcePath) return null
            return readFileBlob(workspace as FileSystemDirectoryHandleLike, entry.sourcePath).catch(() => null)
          }
          try {
            return await readFileBlob(root, path)
          } catch {
            // Full-size photos of a `_processed` package stay in the original source folder.
            const source = originalSourceFolderStore.get() as FileSystemDirectoryHandleLike | null
            if (!source) return null
            try {
              return await readFileBlob(source, path)
            } catch {
              return null
            }
          }
        },
        writable: target.writable,
        onProgress: setProgress,
        signal: controller.signal,
        // A records-only zip is small and mostly text: deflate it (NDJSON shrinks 10–40×).
        compress: recordsOnly,
        report: {
          datasetID: active.manifest.dataset_id,
          ...(userSessionStore.get()?.initials?.trim() ? { exportedBy: userSessionStore.get().initials!.trim() } : {}),
          recordsOnly,
          includesNobgPatches: !recordsOnly && includeNobg,
          includesSourcePhotos: !recordsOnly && includePhotos,
          ...(workspace
            ? {
                speciesLists: listsToSend.map((list) => ({
                  file: `_specieslists/${list.fileName}`,
                  name: list.name,
                  ...(list.doi ? { doi: list.doi } : {}),
                  chosen: list.id === speciesSelection?.[loaded.manifest.dataset_id],
                })),
              }
            : {}),
        },
      })
      toast.success('Export saved', {
        description:
          `${target.label} · ${plan.sessionCount} session${plan.sessionCount === 1 ? '' : 's'}, ` +
          `${plan.patchCount.toLocaleString()} patches, ${result.fileCount.toLocaleString()} files` +
          (result.missing.length ? ` · ${result.missing.length} files weren't found (listed in export-report.json)` : ''),
        duration: 10_000,
      })
      onClose()
    } catch (err) {
      const cancelled = (err as { name?: string })?.name === 'AbortError'
      await target.writable.abort?.().catch(() => undefined)
      if (cancelled) toast.message('Export cancelled')
      else toast.error('Export failed', { description: err instanceof Error ? err.message : String(err) })
    } finally {
      abortRef.current = null
      setProgress(null)
    }
  }

  return (
    <Dialog open onOpenChange={(o) => !o && !running && onClose()}>
      <DialogContent className='max-w-[520px]'>
        <DialogHeader>
          <DialogTitle className='flex items-center gap-8'>
            <ArchiveIcon className='h-16 w-16' /> Export for a collaborator
          </DialogTitle>
        </DialogHeader>

        {!loaded ? (
          <p className='text-13 text-ink-secondary'>Open a project first.</p>
        ) : (
          <div className='space-y-12 text-13'>
            <p className='text-ink-secondary'>
              A zip of the chosen sessions’ processed data — patches, detections, identifications (with their history)
              and records. Unzipped, it opens in Classify as a project.
            </p>

            <ExportingAs disabled={running} />

            <div>
              <div className='flex items-center gap-10 mb-6'>
                <span className='font-medium'>Sessions</span>
                <span className='text-11 text-ink-secondary tabular-nums'>
                  {chosen.size}/{sessions.length} · {chosenPatchCount.toLocaleString()} patches
                </span>
                <button type='button' className='text-11 text-blue-600 hover:underline' disabled={running}
                  onClick={() => setChosen(new Set(sessions.map((s) => s.id)))}>Select all</button>
                <button type='button' className='text-11 text-blue-600 hover:underline' disabled={running}
                  onClick={() => setChosen(new Set())}>Deselect all</button>
              </div>
              <div className='space-y-4 max-h-[220px] overflow-y-auto rounded border border-black/10 p-8'>
                {sessions.map((s) => (
                  <label key={s.id} className='flex items-center gap-8 cursor-pointer select-none'>
                    <input type='checkbox' checked={chosen.has(s.id)} disabled={running}
                      onChange={() => toggle(s.id)} className='rounded accent-blue-600' />
                    <span className='flex-1 truncate'>{leafGroups[s.id]?.name ?? s.id}</span>
                    <span className='text-11 text-ink-secondary tabular-nums'>{s.patchCount.toLocaleString()}</span>
                  </label>
                ))}
              </div>
            </div>

            <label className='flex items-center gap-12 cursor-pointer'>
              <span className='flex-1'>
                Records only
                <span className='block text-11 text-ink-secondary'>
                  Identifications, tags, cluster changes and other records, compressed, without any images. Use it to send
                  your changes back; they are merged with “Import a collaborator’s changes”.
                </span>
              </span>
              <Switch checked={recordsOnly} onCheckedChange={setRecordsOnly} disabled={running} />
            </label>

            <label className={`flex items-center gap-12 cursor-pointer ${recordsOnly ? 'opacity-50' : ''}`}>
              <span className='flex-1'>
                Include transparent background-removed patches
                <span className='block text-11 text-ink-secondary'>The <code>_nobg.png</code> silhouettes, where Process made them.</span>
              </span>
              <Switch checked={includeNobg && !recordsOnly} onCheckedChange={setIncludeNobg} disabled={running || recordsOnly} />
            </label>

            <label className={`flex items-center gap-12 cursor-pointer ${recordsOnly ? 'opacity-50' : ''}`}>
              <span className='flex-1'>
                Include original full-size source images
                <span className='block text-11 text-ink-secondary'>Usually much larger; leave off unless the collaborator needs them.</span>
              </span>
              <Switch checked={includePhotos && !recordsOnly} onCheckedChange={setIncludePhotos} disabled={running || recordsOnly} />
            </label>

            <label className={`flex items-center gap-12 cursor-pointer ${morphospecies.length ? '' : 'opacity-50'}`}>
              <span className='flex-1'>
                Include the project’s morphospecies
                <span className='block text-11 text-ink-secondary'>
                  {morphospecies.length
                    ? `${morphospecies.length === 1 ? 'Its one morphospecies, with a cover image' : `All ${morphospecies.length.toLocaleString()}, from every session, with a cover image each`}${recordsOnly ? ' (no images in a records-only zip)' : ''} — so the same names are used.`
                    : 'This project has no morphospecies yet.'}
                </span>
              </span>
              <Switch checked={includeMorpho && morphospecies.length > 0} onCheckedChange={setIncludeMorpho} disabled={running || !morphospecies.length} />
            </label>

            <label className={`flex items-center gap-12 cursor-pointer ${listsToSend.length ? '' : 'opacity-50'}`}>
              <span className='flex-1'>
                Include species lists
                <span className='block text-11 text-ink-secondary truncate'>
                  {listsToSend.length
                    ? listsToSend.map((list) => list.name || list.fileName).join(', ')
                    : 'No species list is chosen or used in this project.'}
                </span>
              </span>
              <Switch checked={includeSpeciesLists && listsToSend.length > 0} onCheckedChange={setIncludeSpeciesLists} disabled={running || !listsToSend.length} />
            </label>

            {progress ? (
              <div className='space-y-4'>
                <div className='h-6 w-full rounded bg-neutral-100 overflow-hidden'>
                  <div className='h-full bg-blue-600 transition-[width]'
                    style={{ width: `${progress.total ? Math.round((progress.done / progress.total) * 100) : 0}%` }} />
                </div>
                <div className='text-11 text-ink-secondary truncate tabular-nums'>
                  {progress.done.toLocaleString()} / {progress.total.toLocaleString()} · {progress.path}
                </div>
              </div>
            ) : null}
          </div>
        )}

        <DialogFooter>
          {running ? (
            <Button variant='outline' onClick={() => abortRef.current?.abort()}>Cancel</Button>
          ) : (
            <>
              <Button variant='outline' onClick={onClose}>Close</Button>
              <Button onClick={() => void onExport()} disabled={!loaded || !chosen.size}>Export zip…</Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

/**
 * Who is exporting: the name this browser files identifications under (the person's own
 * identification file in the zip, and `exportedBy` in its export-report.json). Changeable here.
 */
function ExportingAs(props: { disabled?: boolean }) {
  const name = useStore(userSessionStore)?.initials?.trim() ?? ''
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(name)

  function save() {
    const next = draft.trim()
    if (next) void saveUserSession({ initials: next })
    setEditing(false)
  }

  return (
    <div className='flex items-center gap-8 rounded border border-black/10 px-10 py-6'>
      <span className='text-ink-secondary'>Exporting as</span>
      {editing ? (
        <form
          className='flex flex-1 flex-wrap items-center gap-6'
          onSubmit={(e) => {
            e.preventDefault()
            save()
          }}
        >
          <input
            autoFocus
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            placeholder='Your name or initials'
            aria-label='Your name'
            className='min-w-0 flex-1 rounded border border-black/15 px-6 py-2 bg-transparent'
          />
          <Button size='xsm' type='submit' disabled={!draft.trim()}>Save</Button>
          <Button size='xsm' variant='outline' type='button' onClick={() => setEditing(false)}>Cancel</Button>
          <KnownNames current={draft} onPick={setDraft} className='basis-full pt-4' />
        </form>
      ) : (
        <>
          <span className='flex-1 font-semibold'>{name || <span className='font-normal text-amber-700'>no name set</span>}</span>
          <button
            type='button'
            className='text-12 text-blue-600 hover:underline disabled:opacity-50'
            disabled={props.disabled}
            onClick={() => {
              setDraft(name)
              setEditing(true)
            }}
          >
            Change
          </button>
        </>
      )}
    </div>
  )
}

type ZipTarget = { writable: WritableStream<Uint8Array> & { abort?: () => Promise<void> }; label: string }

/**
 * Where the zip goes: a file the person picks (Chrome's save dialog), or — where that
 * isn't available — the package's own 04_exports folder.
 */
async function openZipTarget(params: { root: FileSystemDirectoryHandleLike; fileName: string }): Promise<ZipTarget | null> {
  const picker = (window as unknown as { showSaveFilePicker?: (o: unknown) => Promise<{ createWritable: () => Promise<WritableStream<Uint8Array>>; name: string }> }).showSaveFilePicker
  if (picker) {
    try {
      const handle = await picker({
        suggestedName: params.fileName,
        types: [{ description: 'Zip archive', accept: { 'application/zip': ['.zip'] } }],
      })
      return { writable: await handle.createWritable(), label: handle.name }
    } catch (err) {
      if ((err as { name?: string })?.name === 'AbortError') return null
      // fall through to the package folder
    }
  }
  if (!(await ensureReadWritePermission(params.root))) {
    toast.error('Write access is needed to save the export.')
    return null
  }
  const path = `${PACKAGE_EXPORTS_FOLDER}/${params.fileName}`
  const handle = (await getFileHandle(params.root, path, { create: true })) as unknown as {
    createWritable?: () => Promise<WritableStream<Uint8Array>>
  } | null
  if (!handle?.createWritable) {
    toast.error('Could not create the export file.')
    return null
  }
  return { writable: await handle.createWritable(), label: path }
}
