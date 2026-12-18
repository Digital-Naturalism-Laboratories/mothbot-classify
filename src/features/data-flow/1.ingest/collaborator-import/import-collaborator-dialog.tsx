import { useEffect, useState } from 'react'
import { useStore } from '@nanostores/react'
import { toast } from 'sonner'
import { MergeIcon } from 'lucide-react'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '~/components/ui/dialog'
import { Button } from '~/components/ui/button'
import { Switch } from '~/components/ui/switch'
import { mothboxNextPackageStore } from '~/features/mothbox-next/active-package'
import { currentHumanIdentifierName } from '~/features/mothbox-next/human-classifier-id'
import {
  DISAGREEMENT_TAG,
  type DisagreementChoice,
  type MergeConflict,
  type MergeReport,
} from '~/features/mothbox-next/merge-collaborator-records'
import { leafGroupsStore } from '~/stores/entities/leaf-groups'
import { activeDatasetFolderNameStore } from '~/stores/datasets-registry'
import { idbGet } from '~/utils/index-db'
import type { FileSystemDirectoryHandleLike } from '~/utils/fs-directory-handle'
import { ensureReadWritePermission, persistenceConstants } from '~/features/data-flow/3.persist/files.persistence'
import { requireDatasetsFolderHandle } from '../datasets-folder-handle'
import { openDatasetByFolderName } from '../open-dataset-by-folder'
import { collaboratorSourceFromDirectory, collaboratorSourceFromZip, type CollaboratorSource } from './collaborator-source'
import { applyCollaboratorImport, prepareCollaboratorImport, type PreparedImport } from './run-collaborator-import'
import { findLastImport, undoLastCollaboratorImport, type ImportBackupManifest } from './undo-collaborator-import'

type Props = { open: boolean; onClose: () => void }

/** "1 tag change", "3 tag changes". */
const count = (n: number, one: string, many: string) => `${n.toLocaleString()} ${n === 1 ? one : many}`

/**
 * Merges a collaborator's copy of the open project (the zip or folder they send back)
 * into it: shows what would change, then writes it with a backup. Renders nothing while closed.
 */
export function ImportCollaboratorDialog(props: Props) {
  if (!props.open) return null
  return <ImportCollaboratorDialogBody {...props} />
}

type Stage =
  | { kind: 'pick' }
  | { kind: 'reading'; label: string }
  | { kind: 'preview'; prepared: PreparedImport }
  | { kind: 'merging' }
  | { kind: 'error'; message: string }

async function projectRoot(): Promise<FileSystemDirectoryHandleLike | null> {
  const root = (await idbGet(persistenceConstants.IDB_NAME, persistenceConstants.IDB_STORE, 'projectsRoot')) as
    | FileSystemDirectoryHandleLike
    | null
  if (!root) return null
  return (await ensureReadWritePermission(root)) ? root : null
}

const MERGED_TOAST_ID = 'collaborator-import-merged'

/** Takes the last import back out and reopens the project; says what happened in a toast. */
async function undoLastImport(): Promise<boolean> {
  toast.dismiss(MERGED_TOAST_ID)
  const root = await projectRoot()
  if (!root) {
    toast.error('Write access to the project folder is needed to undo the import.')
    return false
  }
  const result = await undoLastCollaboratorImport(root)
  if (!result.ok) {
    toast.error('Could not undo the import', { description: result.message, duration: Infinity })
    return false
  }
  const folderName = activeDatasetFolderNameStore.get()
  if (folderName) await openDatasetByFolderName({ folderName, showSuccessToast: false })
  toast.success('Import undone', {
    description: `Everything merged${result.from ? ` from ${result.from}` : ''} was taken back out; changes made since are kept.`,
    duration: 8000,
  })
  return true
}

function ImportCollaboratorDialogBody(props: Props) {
  const { onClose } = props
  const active = useStore(mothboxNextPackageStore)
  const [stage, setStage] = useState<Stage>({ kind: 'pick' })
  const [useTheirs, setUseTheirs] = useState<Set<string>>(new Set())
  const [disagreements, setDisagreements] = useState<DisagreementChoice>('tag')
  const [addSpeciesLists, setAddSpeciesLists] = useState(true)
  const [lastImport, setLastImport] = useState<ImportBackupManifest | null>(null)
  const [undoing, setUndoing] = useState(false)
  const busy = stage.kind === 'reading' || stage.kind === 'merging' || undoing

  // The last import, if it can be undone (offered on the first screen).
  useEffect(() => {
    let cancelled = false
    void (async () => {
      const root = await projectRoot()
      const last = root ? await findLastImport(root) : null
      if (!cancelled) setLastImport(last?.manifest ?? null)
    })()
    return () => {
      cancelled = true
    }
  }, [])

  async function onUndo() {
    setUndoing(true)
    const done = await undoLastImport()
    setUndoing(false)
    if (done) onClose()
  }

  async function prepare(source: CollaboratorSource, choices: Set<string>, choice: DisagreementChoice, theirs?: PreparedImport['theirs']) {
    const root = await projectRoot()
    if (!root) throw new Error('Classify needs access to the project folder. Open the project again and allow access.')
    const workspace = await requireDatasetsFolderHandle({ mode: 'read', notifyOnDenied: false })
    return prepareCollaboratorImport({ root, source, useTheirs: choices, disagreements: choice, workspace, theirs })
  }

  async function start(load: () => Promise<CollaboratorSource | null>) {
    try {
      const source = await load()
      if (!source) return
      setStage({ kind: 'reading', label: source.label })
      const prepared = await prepare(source, new Set(), disagreements)
      setUseTheirs(new Set())
      setStage({ kind: 'preview', prepared })
    } catch (err) {
      if ((err as { name?: string })?.name === 'AbortError') return
      setStage({ kind: 'error', message: err instanceof Error ? err.message : String(err) })
    }
  }

  async function replan(nextChoices: Set<string>, nextChoice: DisagreementChoice) {
    if (stage.kind !== 'preview') return
    const { source, theirs } = stage.prepared
    try {
      const prepared = await prepare(source, nextChoices, nextChoice, theirs)
      setStage({ kind: 'preview', prepared })
    } catch (err) {
      setStage({ kind: 'error', message: err instanceof Error ? err.message : String(err) })
    }
  }

  function toggleConflict(id: string) {
    const next = new Set(useTheirs)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    setUseTheirs(next)
    void replan(next, disagreements)
  }

  function chooseDisagreements(choice: DisagreementChoice) {
    setDisagreements(choice)
    void replan(useTheirs, choice)
  }

  async function onMerge() {
    if (stage.kind !== 'preview') return
    const { source, theirs } = stage.prepared
    setStage({ kind: 'merging' })
    try {
      const root = await projectRoot()
      if (!root) throw new Error('Write access to the project folder is needed.')
      const wantLists = addSpeciesLists && stage.prepared.speciesListsToAdd.length > 0
      const workspace = wantLists ? await requireDatasetsFolderHandle({ mode: 'readwrite' }) : null
      // Merged again from the files as they are now, so nothing saved since the preview is lost.
      const prepared = await prepareCollaboratorImport({ root, source, theirs, useTheirs, disagreements, workspace })
      const applied = await applyCollaboratorImport({ root, prepared, workspace, addSpeciesLists: wantLists })
      const report = prepared.plan.report
      const folderName = activeDatasetFolderNameStore.get()
      if (applied.written.length && folderName) await openDatasetByFolderName({ folderName, showSuccessToast: false })
      toast.success(applied.written.length || applied.speciesListsAdded.length ? 'Collaborator’s changes merged' : 'Nothing new to merge', {
        id: MERGED_TOAST_ID,
        description: [
          report.newIdentifications ? count(report.newIdentifications, 'identification', 'identifications') : '',
          report.disagreementTagsAdded ? `${count(report.disagreementTagsAdded, 'disagreement', 'disagreements')} tagged` : '',
          report.disagreementsSettledByAgree
            ? `${count(report.disagreementsSettledByAgree, 'disagreement', 'disagreements')} settled (${report.disagreementChoice === 'keep-mine' ? 'kept yours' : 'took theirs'})`
            : '',
          report.tagChanges ? count(report.tagChanges, 'tag change', 'tag changes') : '',
          report.clusterChanges ? count(report.clusterChanges, 'cluster change', 'cluster changes') : '',
          applied.speciesListsAdded.length ? `species lists: ${applied.speciesListsAdded.join(', ')}` : '',
          applied.backupFolder ? `backup in ${applied.backupFolder}/` : '',
        ]
          .filter(Boolean)
          .join(' · '),
        duration: 15_000,
        ...(applied.written.length ? { action: { label: 'Undo', onClick: () => void undoLastImport() } } : {}),
      })
      onClose()
    } catch (err) {
      setStage({ kind: 'error', message: err instanceof Error ? err.message : String(err) })
    }
  }

  return (
    <Dialog open onOpenChange={(o) => !o && !busy && onClose()}>
      <DialogContent className='max-w-[620px]'>
        <DialogHeader>
          <DialogTitle className='flex items-center gap-8'>
            <MergeIcon className='h-16 w-16' /> Import a collaborator’s changes
          </DialogTitle>
        </DialogHeader>

        {!active?.loaded ? (
          <p className='text-13 text-ink-secondary'>Open the project first.</p>
        ) : stage.kind === 'pick' ? (
          <div className='space-y-12 text-13'>
            <p className='text-ink-secondary'>
              Pick the zip (or unzipped folder) your collaborator sent back — an export of this project they worked on. Their
              identifications, tags, cluster changes and other edits are added to yours; nothing of yours is replaced. Only
              its records are read, so a zip with images is fine. You’ll see what changes before anything is written.
            </p>
            <div className='flex gap-8'>
              <Button onClick={() => void start(pickZip)} disabled={undoing}>Choose zip…</Button>
              <Button variant='outline' onClick={() => void start(pickFolder)} disabled={undoing}>Choose folder…</Button>
            </div>
            {lastImport ? (
              <div className='flex items-center gap-12 rounded border border-black/10 p-8 text-12'>
                <span className='flex-1 text-ink-secondary'>
                  Last import: {lastImport.from ?? 'a collaborator’s copy'}, {new Date(lastImport.importedAt).toLocaleString()}.
                  Undo takes out what it added; changes made since stay.
                </span>
                <Button variant='outline' size='xsm' onClick={() => void onUndo()} disabled={undoing}>
                  {undoing ? 'Undoing…' : 'Undo it'}
                </Button>
              </div>
            ) : null}
          </div>
        ) : stage.kind === 'reading' ? (
          <p className='text-13 text-ink-secondary'>Reading {stage.label}…</p>
        ) : stage.kind === 'merging' ? (
          <p className='text-13 text-ink-secondary'>Backing up and merging…</p>
        ) : stage.kind === 'error' ? (
          <div className='space-y-12 text-13'>
            <p className='text-red-700'>{stage.message}</p>
            <Button variant='outline' onClick={() => setStage({ kind: 'pick' })}>Choose another</Button>
          </div>
        ) : (
          <Preview
            prepared={stage.prepared}
            useTheirs={useTheirs}
            onToggleConflict={toggleConflict}
            disagreements={disagreements}
            onDisagreements={chooseDisagreements}
            addSpeciesLists={addSpeciesLists}
            onAddSpeciesLists={setAddSpeciesLists}
          />
        )}

        <DialogFooter>
          <Button variant='outline' onClick={onClose} disabled={busy}>
            {stage.kind === 'preview' ? 'Cancel' : 'Close'}
          </Button>
          {stage.kind === 'preview' ? (
            <Button
              onClick={() => void onMerge()}
              disabled={
                !stage.prepared.plan.report.datasetIdMatches ||
                (!stage.prepared.plan.writes.length && !(addSpeciesLists && stage.prepared.speciesListsToAdd.length))
              }
            >
              Merge
            </Button>
          ) : null}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function Preview(props: {
  prepared: PreparedImport
  useTheirs: Set<string>
  onToggleConflict: (id: string) => void
  disagreements: DisagreementChoice
  onDisagreements: (choice: DisagreementChoice) => void
  addSpeciesLists: boolean
  onAddSpeciesLists: (on: boolean) => void
}) {
  const { prepared, useTheirs } = props
  const report = prepared.plan.report
  const leafGroups = useStore(leafGroupsStore)
  const sessionName = (id?: string) => (id ? leafGroups[id]?.name ?? id : '')

  if (!report.datasetIdMatches) {
    return (
      <p className='text-13 text-red-700'>
        {prepared.source.label} is a copy of “{report.theirDatasetId}”, not of this project (“
        {mothboxNextPackageStore.get()?.manifest.dataset_id}”). Open that project to import it, or pick another file.
      </p>
    )
  }

  const nothing = !prepared.plan.writes.length && !prepared.speciesListsToAdd.length
  return (
    <div className='space-y-12 text-13 max-h-[60vh] overflow-y-auto pr-4'>
      <p className='text-ink-secondary'>
        From <span className='font-medium text-ink-primary'>{prepared.source.label}</span>
        {prepared.theirs.exportedBy || prepared.theirs.exportedAt ? ', exported' : ''}
        {prepared.theirs.exportedBy ? (
          <>
            {' by '}
            <span className='font-medium text-ink-primary'>{prepared.theirs.exportedBy}</span>
          </>
        ) : null}
        {prepared.theirs.exportedAt ? ` on ${new Date(prepared.theirs.exportedAt).toLocaleString()}` : ''}.
      </p>

      {nothing ? <p>Nothing new: everything in this copy is already in your project.</p> : null}

      {report.people.length ? (
        <Section title={count(report.newIdentifications, 'new identification', 'new identifications')}>
          {report.people.map((person) => (
            <div key={person.classifierId}>
              {person.name || person.classifierId}: {person.identifications.toLocaleString()} on{' '}
              {count(person.detections, 'detection', 'detections')} in {count(person.sessions, 'session', 'sessions')}
            </div>
          ))}
          <div className='text-11 text-ink-secondary'>
            Each detection shows its latest identification; earlier ones stay in its history.
          </div>
        </Section>
      ) : null}

      {report.disagreements.length ? (
        <Section
          title={`${count(report.disagreements.length, 'disagrees', 'disagree')} with an identification already here`}
        >
          {report.disagreements.slice(0, 6).map((d, i) => (
            <div key={i} className='truncate'>
              {sessionName(d.sessionId)}: {d.mineBy ? `${d.mineBy} ` : ''}“{d.mine}” → {d.theirsBy ? `${d.theirsBy} ` : ''}“
              {d.theirs}”
            </div>
          ))}
          {report.disagreements.length > 6 ? (
            <div className='text-11 text-ink-secondary'>and {report.disagreements.length - 6} more</div>
          ) : null}
          <DisagreementChoices
            value={props.disagreements}
            onChange={props.onDisagreements}
            settled={report.disagreementsSettledByAgree}
            total={report.disagreements.length}
          />
        </Section>
      ) : null}

      {report.morphospecies.new.length || report.morphospecies.clashes.length ? (
        <Section title='Morphospecies'>
          {report.morphospecies.new.length ? (
            <div>
              New: {report.morphospecies.new.slice(0, 12).join(', ')}
              {report.morphospecies.new.length > 12 ? ` and ${report.morphospecies.new.length - 12} more` : ''}
            </div>
          ) : null}
          {report.morphospecies.clashes.map((clash) => (
            <div key={clash.name} className='text-amber-700'>
              “{clash.name}” is {clash.mine} here but {clash.theirs} in theirs — the same name may mean different moths.
            </div>
          ))}
        </Section>
      ) : null}

      <OtherChanges report={report} sessionName={sessionName} />

      {report.conflicts.length ? (
        <Section title={`${count(report.conflicts.length, 'thing', 'things')} set differently by each of you — yours is kept unless you tick`}>
          {report.conflicts.map((conflict) => (
            <ConflictRow key={conflict.id} conflict={conflict} useTheirs={useTheirs.has(conflict.id)} onToggle={props.onToggleConflict} />
          ))}
        </Section>
      ) : null}

      {prepared.speciesListsToAdd.length ? (
        <Section title='Species lists'>
          <label className='flex items-center gap-12 cursor-pointer'>
            <span className='flex-1'>
              Add {prepared.speciesListsToAdd.map((list) => list.fileName).join(', ')} to this computer’s species lists
              <span className='block text-11 text-ink-secondary'>Copied into _processed/_specieslists/ in your projects folder.</span>
            </span>
            <Switch checked={props.addSpeciesLists} onCheckedChange={props.onAddSpeciesLists} />
          </label>
        </Section>
      ) : null}

      <Warnings report={report} />

      {prepared.plan.writes.length ? (
        <p className='text-11 text-ink-secondary'>
          {count(prepared.plan.writes.length, 'record file', 'record files')} will change. Each is copied to
          _backups/ first, and the project reopens when the merge is done.
        </p>
      ) : null}
    </div>
  )
}

/** Which identification shows where theirs and the one here disagree. Every one stays in the history. */
function DisagreementChoices(props: {
  value: DisagreementChoice
  onChange: (choice: DisagreementChoice) => void
  settled: number
  total: number
}) {
  const me = currentHumanIdentifierName() || 'you'
  const options: Array<{ value: DisagreementChoice; title: string; detail: string }> = [
    {
      value: 'tag',
      title: `Show the newer one, and tag them “${DISAGREEMENT_TAG}”`,
      detail: 'So you can find them and decide one by one.',
    },
    {
      value: 'keep-mine',
      title: 'Keep the identifications already here (reject theirs)',
      detail: `Theirs go into each detection’s history; where theirs is newer, an Agree by ${me} keeps the one here shown.`,
    },
    {
      value: 'take-theirs',
      title: 'Use their identifications (accept theirs)',
      detail: `The ones here stay in the history; where the one here is newer, an Agree by ${me} shows theirs.`,
    },
  ]
  return (
    <fieldset className='space-y-4 pt-6'>
      {options.map((option) => (
        <label key={option.value} className='flex items-start gap-8 cursor-pointer'>
          <input
            type='radio'
            name='disagreements'
            className='mt-3 accent-blue-600'
            checked={props.value === option.value}
            onChange={() => props.onChange(option.value)}
          />
          <span className='min-w-0 flex-1'>
            {option.title}
            <span className='block text-11 text-ink-secondary'>{option.detail}</span>
          </span>
        </label>
      ))}
      {props.value !== 'tag' ? (
        <div className='text-11 text-ink-secondary'>
          {!props.settled
            ? 'They already show the one you chose; nothing extra is added.'
            : props.settled === props.total
              ? `${count(props.settled, 'detection gets', 'detections get')} an Agree.`
              : `${count(props.settled, 'detection gets', 'detections get')} an Agree; the rest already show the one you chose.`}
        </div>
      ) : null}
    </fieldset>
  )
}

function OtherChanges(props: { report: MergeReport; sessionName: (id?: string) => string }) {
  const { report } = props
  const lines = [
    report.tagChanges ? count(report.tagChanges, 'tag change', 'tag changes') : '',
    report.newTags.length ? `new tags: ${report.newTags.join(', ')}` : '',
    report.clusterChanges ? count(report.clusterChanges, 'cluster change', 'cluster changes') : '',
    report.newNonTargetCategories.length ? `new Non-Target categories: ${report.newNonTargetCategories.join(', ')}` : '',
    report.added.morphoLinks ? count(report.added.morphoLinks, 'iNaturalist link', 'iNaturalist links') : '',
    report.added.morphoCovers ? count(report.added.morphoCovers, 'morphospecies cover', 'morphospecies covers') : '',
    report.added.deviceTypes ? count(report.added.deviceTypes, 'device type', 'device types') : '',
    report.added.powerSources ? count(report.added.powerSources, 'power setup', 'power setups') : '',
    report.added.deploymentDetails
      ? `${count(report.added.deploymentDetails, 'deployment', 'deployments')} with details from theirs (a device name, or fields you hadn’t set)`
      : '',
  ].filter(Boolean)
  if (!lines.length && !report.renumberedClusters.length) return null
  return (
    <Section title='Also'>
      {lines.map((line) => (
        <div key={line}>{line}</div>
      ))}
      {report.renumberedClusters.map((r, i) => (
        <div key={i} className='text-11 text-ink-secondary'>
          {props.sessionName(r.sessionId)}: {r.by ? `${r.by}’s ` : 'their '}cluster {r.from} becomes {r.to} (you have a
          cluster {r.from} of your own)
        </div>
      ))}
    </Section>
  )
}

function Warnings(props: { report: MergeReport }) {
  const { report } = props
  const warnings = [
    report.unknownDetections
      ? `${count(report.unknownDetections, 'detection in their copy isn’t', 'detections in their copy aren’t')} in this project; changes to them are skipped.`
      : '',
    report.futureDated
      ? `${count(report.futureDated, 'identification is', 'identifications are')} dated in the future — their computer’s clock may be wrong, which would make them count as the latest.`
      : '',
    report.unnamed
      ? `${count(report.unnamed, 'identification has', 'identifications have')} no name (filed under “user”): whoever made them never typed one.`
      : '',
  ].filter(Boolean)
  if (!warnings.length) return null
  return (
    <div className='space-y-4 text-11 text-amber-700'>
      {warnings.map((warning) => (
        <div key={warning}>{warning}</div>
      ))}
    </div>
  )
}

function ConflictRow(props: { conflict: MergeConflict; useTheirs: boolean; onToggle: (id: string) => void }) {
  const { conflict } = props
  const kind = {
    'morpho-link': 'iNaturalist link',
    'morpho-cover': 'Morphospecies cover',
    deployment: 'Deployment',
    'device-type': 'Device type',
    'power-source': 'Power setup',
  }[conflict.kind]
  return (
    <label className='flex items-start gap-8 cursor-pointer'>
      <input type='checkbox' className='mt-3 rounded accent-blue-600' checked={props.useTheirs} onChange={() => props.onToggle(conflict.id)} />
      <span className='min-w-0 flex-1'>
        <span className='font-medium'>
          {kind} {conflict.label}
        </span>
        <span className='block text-11 text-ink-secondary break-words'>Yours: {conflict.mine}</span>
        <span className='block text-11 text-ink-secondary break-words'>Theirs: {conflict.theirs}</span>
      </span>
    </label>
  )
}

function Section(props: { title: string; children: React.ReactNode }) {
  return (
    <div className='space-y-4'>
      <div className='font-medium'>{props.title}</div>
      <div className='space-y-2 pl-8'>{props.children}</div>
    </div>
  )
}

async function pickZip(): Promise<CollaboratorSource | null> {
  const picker = (window as unknown as {
    showOpenFilePicker?: (o: unknown) => Promise<Array<{ getFile: () => Promise<File> }>>
  }).showOpenFilePicker
  let file: File | null = null
  if (picker) {
    const [handle] = await picker({ types: [{ description: 'Zip archive', accept: { 'application/zip': ['.zip'] } }] })
    file = (await handle?.getFile()) ?? null
  } else {
    file = await new Promise<File | null>((resolve) => {
      const input = document.createElement('input')
      input.type = 'file'
      input.accept = '.zip,application/zip'
      input.addEventListener('change', () => resolve(input.files?.[0] ?? null), { once: true })
      input.addEventListener('cancel', () => resolve(null), { once: true })
      input.click()
    })
  }
  return file ? collaboratorSourceFromZip(file) : null
}

async function pickFolder(): Promise<CollaboratorSource | null> {
  const picker = (window as unknown as { showDirectoryPicker?: (o: unknown) => Promise<FileSystemDirectoryHandleLike> })
    .showDirectoryPicker
  if (!picker) throw new Error('This browser can’t open folders; pick the zip instead.')
  const handle = await picker({ mode: 'read' })
  return collaboratorSourceFromDirectory(handle)
}
