import { useStore } from '@nanostores/react'
import { useEffect, useState } from 'react'
import { ChevronRightIcon, FolderIcon } from 'lucide-react'
import { DEPLOYMENT_PATH_SEPARATOR } from '~/features/mothbox-next/adapters/dinalab-mothbox-v1/derive-dinalab-hierarchy'
import { activeDatasetFolderNameStore } from '~/stores/datasets-registry'
import { leafGroupsStore, type LeafGroupEntity } from '~/stores/entities/leaf-groups'
import { deploymentsStore } from '~/stores/entities/3.deployments'
import { leafGroupSummariesStore } from '~/stores/entities/night-summaries'
import { activeHierarchyStore } from '~/features/mothbox-next/active-hierarchy'
import { activeNightIdsStore, setActiveNightIds, toggleActiveNightId } from '~/stores/ui'
import { PanelHeading } from '~/styles'
import { cn } from '~/utils/cn'

type Props = {
  className?: string
  /**
   * Patches each night shows with the chosen detection run. Without it, a night's
   * summary is used, which counts every run.
   */
  countByNight?: Record<string, number>
}

export function NightSelectorSection(props: Props) {
  const { className, countByNight } = props
  const leafGroups = useStore(leafGroupsStore)
  const deployments = useStore(deploymentsStore)
  const summaries = useStore(leafGroupSummariesStore)
  const activeNightIds = useStore(activeNightIdsStore)
  const hierarchy = useStore(activeHierarchyStore)
  // Rows someone opened or closed, remembered per project; others start open only when
  // they hold a session being shown, so a long list stays short.
  const folderName = useStore(activeDatasetFolderNameStore)
  const [toggled, setToggled] = useState<Record<string, boolean>>(() => readToggled(folderName))
  useEffect(() => setToggled(readToggled(folderName)), [folderName])

  const leafGroupIds = hierarchy?.leafGroupIds ?? []
  const nights = leafGroupIds
    .map((id) => leafGroups[id])
    .filter(Boolean)
    .sort((a, b) => a.name.localeCompare(b.name))

  if (nights.length < 2) return null

  const allSelected = nights.every((n) => activeNightIds.has(n.id))

  function toggleSelectAll() {
    if (allSelected) {
      // Deselect all but keep the first one active (at least one must be selected)
      setActiveNightIds([nights[0]!.id])
    } else {
      setActiveNightIds(nights.map((n) => n.id))
    }
  }

  // Nights of different deployments can share a date: list them under their deployment.
  const groups = new Map<string, LeafGroupEntity[]>()
  for (const night of nights) {
    const key = night.deploymentId ?? ''
    groups.set(key, [...(groups.get(key) ?? []), night])
  }
  const grouped = groups.size > 1
  const deploymentName = (id: string) =>
    Object.values(deployments ?? {}).find((d) => d.id === id || d.id.endsWith(`/${id}`))?.name ?? id

  const countOf = (night: LeafGroupEntity) =>
    countByNight ? countByNight[night.id] ?? 0 : summaries?.[night.id]?.totalDetections

  const nightRow = (night: LeafGroupEntity) => {
    const checked = activeNightIds.has(night.id)
    const count = countOf(night)
    return (
      <label key={night.id} className='flex items-center gap-8 cursor-pointer text-13 select-none'>
        <input
          type='checkbox'
          checked={checked}
          onChange={() => toggleActiveNightId(night.id)}
          className='rounded accent-blue-600 cursor-pointer'
        />
        <span className={cn('flex-1 truncate', checked ? 'text-ink-primary font-medium' : 'text-ink-secondary')}>
          {night.name}
        </span>
        {count != null && <span className='text-neutral-400 text-12 font-mono tabular-nums'>{count}</span>}
      </label>
    )
  }

  return (
    <div className={cn('mb-16', className)}>
      <div className='mb-6 flex items-center justify-between'>
        <PanelHeading>Sessions</PanelHeading>
        <button
          type='button'
          onClick={toggleSelectAll}
          className='text-12 text-blue-600 hover:text-blue-800 cursor-pointer select-none'
        >
          {allSelected ? 'Deselect all' : 'Select all'}
        </button>
      </div>
      {grouped ? (
        <div className='space-y-4'>
          {buildSessionTree(groups, deploymentName).map((branch) => (
            <SessionBranch
              key={branch.key}
              branch={branch}
              depth={0}
              activeNightIds={activeNightIds}
              countOf={countOf}
              nightRow={nightRow}
              isCollapsed={(b) => toggled[b.key] ?? !nightsUnder(b).some((n) => activeNightIds.has(n.id))}
              onToggle={(b, collapsed) => {
                const next = { ...toggled, [b.key]: !collapsed }
                setToggled(next)
                saveToggled(folderName, next)
              }}
            />
          ))}
        </div>
      ) : (
        <div className='space-y-2'>{nights.map(nightRow)}</div>
      )}
    </div>
  )
}

/** A folder (as on disk) or a deployment in the Sessions list; deployments hold the sessions. */
type Branch = { key: string; name: string; isDeployment: boolean; children: Branch[]; nights: LeafGroupEntity[] }

/** Folders › deployments › sessions, from the deployments' paths (`frijoles_1~Aquabugs_AB25_…`). */
function buildSessionTree(groups: Map<string, LeafGroupEntity[]>, deploymentName: (id: string) => string): Branch[] {
  const root: Branch = { key: '', name: '', isDeployment: false, children: [], nights: [] }
  for (const [deploymentId, list] of groups) {
    const segments = deploymentId.split(DEPLOYMENT_PATH_SEPARATOR).filter(Boolean)
    let node = root
    for (let i = 0; i < segments.length - 1; i++) {
      const key = `folder:${segments.slice(0, i + 1).join(DEPLOYMENT_PATH_SEPARATOR)}`
      let child = node.children.find((c) => c.key === key)
      if (!child) {
        child = { key, name: segments[i]!, isDeployment: false, children: [], nights: [] }
        node.children.push(child)
      }
      node = child
    }
    const name = segments.length > 1 ? segments[segments.length - 1]! : deploymentName(deploymentId)
    node.children.push({ key: `deployment:${deploymentId}`, name, isDeployment: true, children: [], nights: list })
  }
  const sort = (branch: Branch) => {
    branch.children.sort((a, b) => a.name.localeCompare(b.name))
    branch.children.forEach(sort)
  }
  sort(root)
  return root.children
}

function nightsUnder(branch: Branch): LeafGroupEntity[] {
  return [...branch.nights, ...branch.children.flatMap(nightsUnder)]
}

function SessionBranch(props: {
  branch: Branch
  depth: number
  activeNightIds: Set<string>
  countOf: (night: LeafGroupEntity) => number | undefined
  nightRow: (night: LeafGroupEntity) => React.ReactNode
  isCollapsed: (branch: Branch) => boolean
  onToggle: (branch: Branch, collapsed: boolean) => void
}) {
  const { branch, depth, activeNightIds, countOf, nightRow, isCollapsed, onToggle } = props
  const collapsed = isCollapsed(branch)
  const nights = nightsUnder(branch)
  const total = nights.reduce((sum, night) => sum + (countOf(night) ?? 0), 0)
  const shown = nights.filter((night) => activeNightIds.has(night.id)).length
  return (
    <div>
      <button
        type='button'
        onClick={() => onToggle(branch, collapsed)}
        aria-expanded={!collapsed}
        title={branch.name}
        className='flex w-full items-center gap-4 rounded text-left text-12 text-neutral-500 hover:text-neutral-900'
        style={{ paddingLeft: depth * 12 }}
      >
        <ChevronRightIcon className={cn('h-12 w-12 shrink-0 transition-transform', !collapsed && 'rotate-90')} aria-hidden />
        {branch.isDeployment ? null : <FolderIcon className='h-12 w-12 shrink-0 text-neutral-400' aria-hidden />}
        <span className={cn('min-w-0 flex-1 truncate', branch.isDeployment && 'font-medium')}>{branch.name}</span>
        {collapsed && shown ? <span className='shrink-0 text-11 text-blue-600'>{shown} shown</span> : null}
        <span className='shrink-0 font-mono text-12 tabular-nums text-neutral-400'>{total}</span>
      </button>
      {collapsed ? null : (
        <div className='mt-2 space-y-2'>
          {branch.children.map((child) => (
            <SessionBranch key={child.key} {...props} branch={child} depth={depth + 1} />
          ))}
          {branch.nights.length ? (
            <div className='space-y-2' style={{ paddingLeft: depth * 12 + 16 }}>
              {branch.nights.map((night) => nightRow(night))}
            </div>
          ) : null}
        </div>
      )}
    </div>
  )
}

const TOGGLED_STORAGE_PREFIX = 'mothbot-classify:sessions-list-toggled:'

/** Rows opened (false) or closed (true) by hand in this project's Sessions list. */
function readToggled(folderName: string | null | undefined): Record<string, boolean> {
  if (!folderName) return {}
  try {
    const value = JSON.parse(localStorage.getItem(TOGGLED_STORAGE_PREFIX + folderName) ?? 'null')
    return value && typeof value === 'object' ? (value as Record<string, boolean>) : {}
  } catch {
    return {}
  }
}

function saveToggled(folderName: string | null | undefined, toggled: Record<string, boolean>) {
  if (!folderName) return
  try {
    localStorage.setItem(TOGGLED_STORAGE_PREFIX + folderName, JSON.stringify(toggled))
  } catch {
    // Storage may be unavailable (private window); the list just isn't remembered.
  }
}
