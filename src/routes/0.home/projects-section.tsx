import { useStore } from '@nanostores/react'
import { Link } from '@tanstack/react-router'
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { DownloadIcon, FolderIcon } from 'lucide-react'
import { toast } from 'sonner'
import { exportScopeDarwinCSV } from '~/features/data-flow/4.export/export-orchestrator'
import { describeDarwinExportFolder } from '~/features/data-flow/4.export/darwin-csv'
import { CenteredLoader } from '~/components/atomic/CenteredLoader'
import { Loader } from '~/components/atomic/Loader'
import {
  expandDisclosurePanelId,
  ExpandDisclosurePanel,
  ExpandDisclosureTitleRow,
} from '~/components/atomic/expand-disclosure'
import { Button } from '~/components/ui/button'
import { MorphoCatalogDialog } from '~/features/catalogues/morphospecies/morpho-catalog-dialog'
import { SpeciesCatalogDialog } from '~/features/catalogues/species/species-catalog-dialog'
import { exportingNightIdsStore } from '~/features/data-flow/4.export/export.state'
import type { ProjectEntity } from '~/stores/entities/1.projects'
import type { SiteEntity } from '~/stores/entities/2.sites'
import type { DeploymentEntity } from '~/stores/entities/3.deployments'
import type { LeafGroupEntity } from '~/stores/entities/leaf-groups'
import type { DetectionEntity } from '~/stores/entities/detections'
import type { LeafGroupSummaryEntity } from '~/stores/entities/night-summaries'
import { Column } from '~/styles'
import { cn } from '~/utils/cn'
import { DATASET_PROGRESS_BAR_WIDTH_PX, InlineProgress } from './inline-progress'
import { DatasetHeaderMenu, ProjectsTreeRowContextMenu } from './item-actions'
import { activeDatasetFolderNameStore } from '~/stores/datasets-registry'
import { buildProgressIndex, type ProgressIndex } from './projects-progress'
import {
  buildLeafGroupLinkParams,
  isSingleLeafHierarchy,
  resolveHomeTreeMode,
} from '~/features/mothbox-next/hierarchy-routes'
import { deploymentFolderPath, shouldSkipSiteLevelInProjectsTree } from '~/features/mothbox-next/hierarchy-display-labels'
import { mothboxNextPackageStore } from '~/features/mothbox-next/active-package'
import { deviceEditorStore } from '~/features/devices/device-editor-store'
import { DEPLOYMENT_PATH_SEPARATOR } from '~/features/mothbox-next/adapters/dinalab-mothbox-v1/derive-dinalab-hierarchy'
import { currentDetectorRunByNightStore } from '~/features/mothbox-next/detector-runs'
import { activeHierarchyStore } from '~/features/mothbox-next/active-hierarchy'
import { ManifestHierarchyTree } from './hierarchy-tree'
import { SpeciesListControl } from '~/features/data-flow/2.identify/species-list-control'
import { DeviceFilterControl } from '~/features/devices/device-filter-control'
import { useDeploymentDeviceFeatures } from '~/features/devices/use-deployment-device-features'
import {
  deploymentIdsMatching,
  deviceViewStore,
  EMPTY_DEVICE_FILTER,
  groupDeploymentsByDeviceType,
  isDeviceFilterActive,
  UNKNOWN_DEVICE_TYPE,
} from '~/features/devices/device-filter'

const PROJECTS_TREE_DISCLOSURE_NS = 'projects-tree'
const projectsTreeDeepRowTitleClass = 'text-neutral-900'
const projectsTreeRowClass =
  'grid w-full min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-12'
const projectsTreeRowTitleClass = 'flex min-w-0 items-center'
const projectsTreeIndentDeploymentClass = 'pl-8'
/** Deployment pl-8 + expand chevron (w-28) + gap-2 — nights have no chevron; margin keeps row bg full width. */
const projectsTreeIndentNightClass = 'ml-[38px]'

type HierarchyStores = {
  sites: Record<string, SiteEntity>
  deployments: Record<string, DeploymentEntity>
  nights: Record<string, LeafGroupEntity>
}
type ListStores = Pick<HierarchyStores, 'deployments' | 'nights'>

export type ProjectsSectionProps = HierarchyStores & {
  isLoading: boolean
  projects: Record<string, ProjectEntity>
  detections: Record<string, DetectionEntity>
  nightSummaries: Record<string, LeafGroupSummaryEntity>
}

type CollapsedState = {
  sites: Record<string, boolean>
  deployments: Record<string, boolean>
}

export function ProjectsSection(props: ProjectsSectionProps) {
  const { isLoading, projects, sites, deployments, nights, detections, nightSummaries } = props
  const hasProjects = Object.keys(projects ?? {}).length > 0
  const activeFolderName = useStore(activeDatasetFolderNameStore)
  const datasetProjectId = useMemo(() => Object.keys(projects ?? {})[0], [projects])
  // Collapsed rows are remembered per project, as Mothbot Process remembers them.
  const [collapsed, setCollapsed] = useState<CollapsedState>(() => readCollapsedState(activeFolderName))
  const collapsedFolderRef = useRef(activeFolderName)
  useEffect(() => {
    if (collapsedFolderRef.current === activeFolderName) return
    collapsedFolderRef.current = activeFolderName
    setCollapsed(readCollapsedState(activeFolderName))
  }, [activeFolderName])
  const updateCollapsed = useCallback((update: (prev: CollapsedState) => CollapsedState) => {
    setCollapsed((prev) => {
      const next = update(prev)
      saveCollapsedState(collapsedFolderRef.current, next)
      return next
    })
  }, [])
  // Counts follow each night's current detection run, which is read once the project opens.
  const currentRuns = useStore(currentDetectorRunByNightStore)
  const datasetProgress = useMemo(
    () =>
      buildProgressIndex({ nights, nightSummaries, detections }).byProject[datasetProjectId ?? ''] ?? {
        total: 0,
        identified: 0,
      },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- currentRuns: recount when the runs are known
    [nights, nightSummaries, detections, datasetProjectId, currentRuns],
  )
  const [isSpeciesOpen, setIsSpeciesOpen] = useState(false)
  const [isMorphoOpen, setIsMorphoOpen] = useState(false)

  // Devices filter (ontology: Device Type): only the deployments, and their sessions, it keeps.
  const deviceView = useStore(deviceViewStore)
  const deviceFeatures = useDeploymentDeviceFeatures()
  const deviceFilterOn = isDeviceFilterActive(deviceView.filter)
  const visible = useMemo(() => {
    if (!deviceFilterOn) return { sites, deployments, nights }
    const keep = deploymentIdsMatching({
      deploymentIds: Object.keys(deployments ?? {}),
      features: deviceFeatures,
      filter: deviceView.filter,
    })
    const keptDeployments = Object.fromEntries(Object.entries(deployments ?? {}).filter(([id]) => keep.has(id)))
    const keptSiteIds = new Set(Object.values(keptDeployments).map((d) => d.siteId))
    return {
      deployments: keptDeployments,
      sites: Object.fromEntries(Object.entries(sites ?? {}).filter(([id]) => keptSiteIds.has(id))),
      nights: Object.fromEntries(Object.entries(nights ?? {}).filter(([, n]) => keep.has(n.deploymentId))),
    }
  }, [deviceFilterOn, deviceView.filter, deviceFeatures, sites, deployments, nights])
  const nothingMatches = deviceFilterOn && !Object.keys(visible.deployments).length

  const expandAll = useCallback(() => {
    updateCollapsed(() => ({ sites: {}, deployments: {} }))
  }, [updateCollapsed])

  const collapseAll = useCallback(() => {
    const ids = collectProjectsHierarchyIds({ projects, sites, deployments })
    updateCollapsed(() => buildAllCollapsedState(ids))
  }, [projects, sites, deployments, updateCollapsed])

  const onToggleSite = useCallback((siteId: string) => {
    updateCollapsed((prev) => withToggledCollapsedNode({ prev, bucket: 'sites', id: siteId }))
  }, [updateCollapsed])

  const onToggleDeployment = useCallback((deploymentId: string) => {
    updateCollapsed((prev) => withToggledCollapsedNode({ prev, bucket: 'deployments', id: deploymentId }))
  }, [updateCollapsed])

  return (
    <Column className='gap-8'>
      <div className='flex items-start justify-between gap-12'>
        <div className='flex min-w-0 flex-1 flex-wrap items-center gap-12'>
          <h2 id='home-projects-heading' className='text-lg font-semibold text-balance'>
            {activeFolderName ?? 'Projects'}
          </h2>
          {datasetProjectId ? (
            <DatasetHeaderMenu
              projectId={datasetProjectId}
              nights={nights}
              onExpandAll={expandAll}
              onCollapseAll={collapseAll}
              menuAlign='start'
            />
          ) : null}
          {hasProjects && datasetProjectId ? (
            <>
              <Button variant='outline' size='xxsm' type='button' onClick={() => setIsSpeciesOpen(true)}>
                Species
              </Button>
              <Button variant='outline' size='xxsm' type='button' onClick={() => setIsMorphoOpen(true)}>
                Morphospecies
              </Button>
              <SpeciesListControl projectId={datasetProjectId} />
              <DeviceFilterControl />
              <SpeciesCatalogDialog
                open={isSpeciesOpen}
                onOpenChange={setIsSpeciesOpen}
                projectIdOverride={datasetProjectId}
                initialScope='all'
              />
              <MorphoCatalogDialog
                open={isMorphoOpen}
                onOpenChange={setIsMorphoOpen}
                projectIdOverride={datasetProjectId}
                initialScope='all'
              />
            </>
          ) : null}
        </div>
        {!isLoading && hasProjects ? (
          <div className='flex shrink-0 flex-col items-end'>
            <InlineProgress
              total={datasetProgress.total}
              identified={datasetProgress.identified}
              barWidthPx={DATASET_PROGRESS_BAR_WIDTH_PX}
            />
          </div>
        ) : null}
      </div>
      {!isLoading && hasProjects ? (
        <ProjectCounts deployments={visible.deployments} nights={visible.nights} patches={datasetProgress.total} />
      ) : null}
      {isLoading ? (
        <CenteredLoader>🌀 Loading</CenteredLoader>
      ) : nothingMatches ? (
        <p className='text-sm text-neutral-500 text-pretty'>
          No deployments match the devices filter.{' '}
          <button
            type='button'
            className='font-medium text-neutral-900 underline underline-offset-2'
            onClick={() => deviceViewStore.set({ ...deviceViewStore.get(), filter: EMPTY_DEVICE_FILTER })}
          >
            Show all devices
          </button>
        </p>
      ) : hasProjects ? (
        <ProjectsList
          projects={projects}
          sites={visible.sites}
          deployments={visible.deployments}
          nights={visible.nights}
          detections={detections}
          nightSummaries={nightSummaries}
          collapsed={collapsed}
          onToggleSite={onToggleSite}
          onToggleDeployment={onToggleDeployment}
        />
      ) : (
        <p className='text-sm text-neutral-500 text-pretty'>Select a project on the left, or add a new one below the list.</p>
      )}
    </Column>
  )
}

type ProjectsListProps = HierarchyStores & {
  projects: Record<string, ProjectEntity>
  detections: Record<string, DetectionEntity>
  nightSummaries: Record<string, LeafGroupSummaryEntity>
  collapsed: CollapsedState
  onToggleSite: (siteId: string) => void
  onToggleDeployment: (deploymentId: string) => void
}

function ProjectsList(props: ProjectsListProps) {
  const {
    projects,
    sites,
    deployments,
    nights,
    detections,
    nightSummaries,
    collapsed,
    onToggleSite,
    onToggleDeployment,
  } = props
  const currentRuns = useStore(currentDetectorRunByNightStore)
  const progressIndex = useMemo(
    () => buildProgressIndex({ nights, nightSummaries, detections }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- currentRuns: recount when the runs are known
    [nights, nightSummaries, detections, currentRuns],
  )
  const resolvedHierarchy = useStore(activeHierarchyStore)
  const list = Object.values(projects ?? {})
  if (!list.length) return null

  return (
    <section aria-labelledby='home-projects-heading'>
      <div className='flex flex-col gap-8'>
        {list.map((project) => {
          const homeTreeMode = resolveHomeTreeMode({
            resolved: resolvedHierarchy,
            sites,
            deployments,
            projectId: project.id,
          })

          if (homeTreeMode === 'manifest') {
            return (
              <ManifestHierarchyTree
                key={project.id}
                projectId={project.id}
                nights={nights}
                progressIndex={progressIndex}
              />
            )
          }

          if (homeTreeMode === 'legacy') {
            const hasLegacyRows =
              getSitesForProject({ sites, projectId: project.id }).length > 0 ||
              getDeploymentsForProject({ deployments, projectId: project.id }).length > 0

            if (hasLegacyRows) {
              return (
                <LegacySitesDeploymentsTree
                  key={project.id}
                  projectId={project.id}
                  sites={sites}
                  deployments={deployments}
                  nights={nights}
                  progressIndex={progressIndex}
                  collapsed={collapsed}
                  onToggleSite={onToggleSite}
                  onToggleDeployment={onToggleDeployment}
                />
              )
            }

            if (resolvedHierarchy?.leafGroupIds.length) {
              return (
                <ManifestHierarchyTree
                  key={project.id}
                  projectId={project.id}
                  nights={nights}
                  progressIndex={progressIndex}
                />
              )
            }
          }

          if (resolvedHierarchy?.leafGroupIds.length) {
            return (
              <ManifestHierarchyTree
                key={project.id}
                projectId={project.id}
                nights={nights}
                progressIndex={progressIndex}
              />
            )
          }

          return (
            <ProjectsTreeEmptyState key={project.id} projectName={project.name ?? project.id} />
          )
        })}
      </div>
    </section>
  )
}

function ProjectsTreeEmptyState(props: { projectName: string }) {
  const { projectName } = props

  return (
    <div className='shadow-border rounded-xl bg-white p-8 text-sm text-neutral-600'>
      No sessions or hierarchy data for {projectName} yet. Open a project folder or wait for ingest to finish.
    </div>
  )
}

/** Site → deployment → night tree for legacy ingest and Dinalab packages with hydrated entity stores. */
type LegacySitesDeploymentsTreeProps = HierarchyStores & {
  projectId: string
  progressIndex: ProgressIndex
  collapsed: CollapsedState
  onToggleSite: (siteId: string) => void
  onToggleDeployment: (deploymentId: string) => void
}

function LegacySitesDeploymentsTree(props: LegacySitesDeploymentsTreeProps) {
  const { projectId, sites, deployments, nights, progressIndex, collapsed, onToggleSite, onToggleDeployment } = props
  const sitesForProject = useMemo(() => getSitesForProject({ sites, projectId }), [sites, projectId])
  const deploymentsForProject = useMemo(
    () => getDeploymentsForProject({ deployments, projectId }),
    [deployments, projectId],
  )

  const { groupByDeviceType } = useStore(deviceViewStore)

  if (!sitesForProject.length && !deploymentsForProject.length) return null

  // The project's folders as they are on disk, like Mothbot Process's tree, with its
  // deployments and sessions marked. (Grouping by device type is a view someone chose.)
  if (deploymentsForProject.length && !groupByDeviceType) {
    return (
      <div className='shadow-border rounded-xl bg-white p-8'>
        <DeploymentFolderTree
          projectId={projectId}
          deployments={deploymentsForProject}
          nights={nights}
          progressIndex={progressIndex}
          collapsed={collapsed}
          onToggleFolder={onToggleSite}
          onToggleDeployment={onToggleDeployment}
        />
      </div>
    )
  }

  const skipSiteLevel = shouldSkipSiteLevelInProjectsTree(sitesForProject)

  if (!sitesForProject.length) {
    return (
      <div className='shadow-border rounded-xl bg-white p-8'>
        <DeploymentsList
          projectId={projectId}
          siteId=''
          deployments={deployments}
          nights={nights}
          progressIndex={progressIndex}
          collapsed={collapsed}
          onToggleDeployment={onToggleDeployment}
          isTopLevel
          deploymentFilter='project'
        />
      </div>
    )
  }

  return (
    <div className='shadow-border rounded-xl bg-white p-8'>
      {skipSiteLevel ? (
        <DeploymentsList
          projectId={projectId}
          siteId={sitesForProject[0]?.id ?? ''}
          deployments={deployments}
          nights={nights}
          progressIndex={progressIndex}
          collapsed={collapsed}
          onToggleDeployment={onToggleDeployment}
          isTopLevel
          deploymentFilter='project'
        />
      ) : (
        <SitesList
          projectId={projectId}
          sites={sites}
          deployments={deployments}
          nights={nights}
          progressIndex={progressIndex}
          collapsed={collapsed}
          onToggleSite={onToggleSite}
          onToggleDeployment={onToggleDeployment}
        />
      )}
    </div>
  )
}

type DeploymentFolderNode = {
  path: string
  name: string
  folders: DeploymentFolderNode[]
  deployments: DeploymentEntity[]
}

/** Folders of a project, from its deployments' paths (`DesertHouse~Cactus` sits in `DesertHouse`). */
function buildDeploymentFolderTree(deployments: DeploymentEntity[]): DeploymentFolderNode {
  const root: DeploymentFolderNode = { path: '', name: '', folders: [], deployments: [] }
  for (const deployment of deployments) {
    const segments = deployment.id.split(DEPLOYMENT_PATH_SEPARATOR).filter(Boolean)
    let node = root
    for (const segment of segments.slice(0, -1)) {
      const path = node.path ? `${node.path}${DEPLOYMENT_PATH_SEPARATOR}${segment}` : segment
      let child = node.folders.find((folder) => folder.path === path)
      if (!child) {
        child = { path, name: segment, folders: [], deployments: [] }
        node.folders.push(child)
      }
      node = child
    }
    node.deployments.push(deployment)
  }
  const sort = (node: DeploymentFolderNode) => {
    node.folders.sort((a, b) => a.name.localeCompare(b.name))
    node.deployments.sort((a, b) => a.id.localeCompare(b.id))
    node.folders.forEach(sort)
  }
  sort(root)
  return root
}

function deploymentsUnder(node: DeploymentFolderNode): DeploymentEntity[] {
  const out = [...node.deployments]
  for (const folder of node.folders) for (const dep of deploymentsUnder(folder)) out.push(dep)
  return out
}

type DeploymentFolderTreeProps = Pick<HierarchyStores, 'nights'> & {
  projectId: string
  deployments: DeploymentEntity[]
  progressIndex: ProgressIndex
  collapsed: CollapsedState
  onToggleFolder: (folderKey: string) => void
  onToggleDeployment: (deploymentId: string) => void
}

function DeploymentFolderTree(props: DeploymentFolderTreeProps) {
  const root = useMemo(() => buildDeploymentFolderTree(props.deployments), [props.deployments])
  const deviceFeatures = useDeploymentDeviceFeatures()
  const deviceNames = useDeploymentDeviceNames()
  return (
    <div className='flex w-full flex-col gap-1'>
      <DeploymentFolderChildren {...props} node={root} depth={0} deviceFeatures={deviceFeatures} deviceNames={deviceNames} />
    </div>
  )
}

function DeploymentFolderChildren(
  props: DeploymentFolderTreeProps & {
    node: DeploymentFolderNode
    depth: number
    deviceFeatures: ReturnType<typeof useDeploymentDeviceFeatures>
    deviceNames: DeviceNames
  },
) {
  const { node, depth, projectId, nights, progressIndex, collapsed, onToggleFolder, onToggleDeployment, deviceFeatures, deviceNames } = props
  return (
    <>
      {node.folders.map((folder) => {
        // Folder rows share the sites' collapse state, under their own key.
        const key = `folder:${folder.path}`
        const expanded = !collapsed.sites[key]
        const panelId = projectsTreePanelId({ segment: 'site', entityId: key })
        const totals = deploymentsUnder(folder).reduce(
          (sum, dep) => {
            const prog = progressIndex.byDeployment[dep.id]
            return { total: sum.total + (prog?.total ?? 0), identified: sum.identified + (prog?.identified ?? 0) }
          },
          { total: 0, identified: 0 },
        )
        return (
          <div key={folder.path} className='w-full' style={{ paddingLeft: depth ? 16 : 0 }}>
            <div className={projectsTreeRowClass}>
              <div className={projectsTreeRowTitleClass}>
                <div className='min-w-0'>
                  <ProjectsTreeExpandTitle
                    hasBranch
                    expanded={expanded}
                    panelId={panelId}
                    onToggle={() => onToggleFolder(key)}
                    expandAriaLabel={`Expand folder ${folder.name}`}
                    collapseAriaLabel={`Collapse folder ${folder.name}`}
                    titleClassName={projectsTreeDeepRowTitleClass}
                  >
                    <span className='flex min-w-0 items-center gap-6'>
                      <FolderIcon className='h-14 w-14 shrink-0 text-neutral-400' aria-hidden />
                      <span className='truncate'>{folder.name}</span>
                    </span>
                  </ProjectsTreeExpandTitle>
                </div>
              </div>
              <InlineProgress total={totals.total} identified={totals.identified} activity={totals} />
            </div>
            <ExpandDisclosurePanel id={panelId} hidden={!expanded} className='w-full'>
              <DeploymentFolderChildren {...props} node={folder} depth={depth + 1} />
            </ExpandDisclosurePanel>
          </div>
        )
      })}
      {node.deployments.map((deployment) => (
        <div key={deployment.id} className='w-full' style={{ paddingLeft: depth ? 16 : 0 }}>
          <DeploymentItem
            projectId={projectId}
            deployment={deployment}
            nameOverride={deploymentFolderPath(deployment.id).pop() || undefined}
            showDeploymentTag
            deviceType={knownDeviceType(deviceFeatures.get(deployment.id))}
            deviceName={deviceNameOf(deviceNames, deployment.id)}
            nights={nights}
            progressIndex={progressIndex}
            collapsed={collapsed}
            onToggleDeployment={onToggleDeployment}
            isTopLevel={depth === 0}
          />
        </div>
      ))}
    </>
  )
}

type SitesListProps = HierarchyStores & {
  projectId: string
  progressIndex: ProgressIndex
  collapsed: CollapsedState
  onToggleSite: (siteId: string) => void
  onToggleDeployment: (deploymentId: string) => void
}

function SitesList(props: SitesListProps) {
  const { projectId, sites, deployments, nights, progressIndex, collapsed, onToggleSite, onToggleDeployment } = props
  const list = getSitesForProject({ sites, projectId })
  if (!list.length) return null

  return (
    <div className='flex w-full flex-col gap-1'>
      {list.map((site) => (
        <SiteItem
          key={site.id}
          site={site}
          projectId={projectId}
          deployments={deployments}
          nights={nights}
          progressIndex={progressIndex}
          collapsed={collapsed}
          onToggleSite={onToggleSite}
          onToggleDeployment={onToggleDeployment}
        />
      ))}
    </div>
  )
}

type SiteItemProps = ListStores & {
  site: SiteEntity
  projectId: string
  progressIndex: ProgressIndex
  collapsed: CollapsedState
  onToggleSite: (siteId: string) => void
  onToggleDeployment: (deploymentId: string) => void
}

function SiteItem(props: SiteItemProps) {
  const { site, projectId, deployments, nights, progressIndex, collapsed, onToggleSite, onToggleDeployment } = props
  const prog = progressIndex.bySite[site.id] ?? { total: 0, identified: 0 }
  const depsForSite = useMemo(() => getDeploymentsForSite({ deployments, siteId: site.id }), [deployments, site.id])
  const hasDeployments = depsForSite.length > 0
  const isSiteExpanded = !collapsed.sites[site.id]
  const sitePanelId = useMemo(() => projectsTreePanelId({ segment: 'site', entityId: site.id }), [site.id])

  return (
    <div className='group/site w-full'>
      <ProjectsTreeRowContextMenu scope='site' id={site.id} nights={nights}>
        <div className={projectsTreeRowClass}>
          <div className={projectsTreeRowTitleClass}>
            <div className='min-w-0'>
              <ProjectsTreeExpandTitle
                hasBranch={hasDeployments}
                expanded={isSiteExpanded}
                panelId={sitePanelId}
                onToggle={() => onToggleSite(site.id)}
                expandAriaLabel={`Expand deployments for ${site.name}`}
                collapseAriaLabel={`Collapse deployments for ${site.name}`}
                titleClassName={projectsTreeDeepRowTitleClass}
              >
                {site.name}
              </ProjectsTreeExpandTitle>
            </div>
          </div>
          <InlineProgress total={prog.total} identified={prog.identified} activity={prog} />
        </div>
      </ProjectsTreeRowContextMenu>
      {hasDeployments ? (
        <ExpandDisclosurePanel id={sitePanelId} hidden={!isSiteExpanded} className='w-full'>
          <DeploymentsList
            projectId={projectId}
            siteId={site.id}
            deployments={deployments}
            nights={nights}
            progressIndex={progressIndex}
            collapsed={collapsed}
            onToggleDeployment={onToggleDeployment}
          />
        </ExpandDisclosurePanel>
      ) : null}
    </div>
  )
}

type DeploymentsListProps = ListStores & {
  projectId: string
  siteId: string
  progressIndex: ProgressIndex
  collapsed: CollapsedState
  onToggleDeployment: (deploymentId: string) => void
  isTopLevel?: boolean
  deploymentFilter?: 'site' | 'project'
}

function DeploymentsList(props: DeploymentsListProps) {
  const {
    projectId,
    siteId,
    deployments,
    nights,
    progressIndex,
    collapsed,
    onToggleDeployment,
    isTopLevel = false,
    deploymentFilter = 'site',
  } = props
  const list = useMemo(() => {
    if (deploymentFilter === 'project') return getDeploymentsForProject({ deployments, projectId })
    return getDeploymentsForSite({ deployments, siteId })
  }, [deploymentFilter, deployments, projectId, siteId])
  const { groupByDeviceType } = useStore(deviceViewStore)
  const deviceFeatures = useDeploymentDeviceFeatures()
  const deviceNames = useDeploymentDeviceNames()
  const groups = useMemo(
    () => (groupByDeviceType && deviceFeatures.size ? groupDeploymentsByDeviceType(list, deviceFeatures) : null),
    [groupByDeviceType, deviceFeatures, list],
  )
  if (!list.length) return null

  const item = (dep: DeploymentEntity) => (
    <DeploymentItem
      key={dep.id}
      projectId={projectId}
      deployment={dep}
      deviceType={groups ? undefined : knownDeviceType(deviceFeatures.get(dep.id))}
      hasDeviceType={!!knownDeviceType(deviceFeatures.get(dep.id))}
      deviceName={deviceNameOf(deviceNames, dep.id)}
      nights={nights}
      progressIndex={progressIndex}
      collapsed={collapsed}
      onToggleDeployment={onToggleDeployment}
      isTopLevel={isTopLevel}
    />
  )

  if (groups) {
    return (
      <div className='flex w-full flex-col gap-4'>
        {groups.map((group) => (
          <div key={group.deviceTypeID} className='flex w-full flex-col gap-1'>
            <div className={cn('pt-4 text-12 font-medium text-neutral-500', !isTopLevel && projectsTreeIndentDeploymentClass)}>
              {group.deviceType} <span className='font-normal text-neutral-400'>· {group.items.length}</span>
            </div>
            {group.items.map(item)}
          </div>
        ))}
      </div>
    )
  }

  return <div className='flex w-full flex-col gap-1'>{list.map(item)}</div>
}

type DeploymentItemProps = Pick<HierarchyStores, 'nights'> & {
  projectId: string
  deployment: DeploymentEntity
  /** The deployment's device type name, shown after its name. */
  deviceType?: string
  /** Shown instead of the deployment's name (its own folder, inside a folder tree). */
  nameOverride?: string
  /** Marks the row as a deployment (in the folder tree, beside plain folders). */
  showDeploymentTag?: boolean
  /** Its device (deviceID): a name, null when none is set (a notice shows), undefined when not known here. */
  deviceName?: string | null
  /** It has a device type, even when `deviceType` isn't shown (rows grouped under their type). */
  hasDeviceType?: boolean
  progressIndex: ProgressIndex
  collapsed: CollapsedState
  onToggleDeployment: (deploymentId: string) => void
  isTopLevel?: boolean
}

function DeploymentItem(props: DeploymentItemProps) {
  const { projectId, deployment, deviceType, hasDeviceType, nameOverride, showDeploymentTag, deviceName, nights, progressIndex, collapsed, onToggleDeployment, isTopLevel = false } = props
  const prog = progressIndex.byDeployment[deployment.id] ?? { total: 0, identified: 0 }
  const nightsForDep = useMemo(() => getNightsForDeployment({ nights, deploymentId: deployment.id }), [nights, deployment.id])
  const hasNights = nightsForDep.length > 0
  const isDeploymentExpanded = !collapsed.deployments[deployment.id]
  const deploymentPanelId = useMemo(
    () => projectsTreePanelId({ segment: 'deployment', entityId: deployment.id }),
    [deployment.id],
  )

  return (
    <div className='group/deployment w-full'>
      <ProjectsTreeRowContextMenu scope='deployment' id={deployment.id} nights={nights}>
        <div className={projectsTreeRowClass}>
          <div
            className={cn(projectsTreeRowTitleClass, !isTopLevel && projectsTreeIndentDeploymentClass)}
          >
            <div className='min-w-0'>
              <ProjectsTreeExpandTitle
                hasBranch={hasNights}
                expanded={isDeploymentExpanded}
                panelId={deploymentPanelId}
                onToggle={() => onToggleDeployment(deployment.id)}
                expandAriaLabel={`Expand sessions for ${deployment.name}`}
                collapseAriaLabel={`Collapse sessions for ${deployment.name}`}
                titleClassName={projectsTreeDeepRowTitleClass}
              >
                {nameOverride ?? deployment.name}
              </ProjectsTreeExpandTitle>
            </div>
            <DeploymentDetails
              showDeploymentTag={showDeploymentTag}
              deviceName={deviceName}
              deviceType={deviceType}
              hasDeviceType={hasDeviceType}
            />
          </div>
          <InlineProgress total={prog.total} identified={prog.identified} activity={prog} />
        </div>
      </ProjectsTreeRowContextMenu>

      {hasNights ? (
        <ExpandDisclosurePanel id={deploymentPanelId} hidden={!isDeploymentExpanded} className='w-full'>
          <NightsList projectId={projectId} deploymentId={deployment.id} nights={nights} progressIndex={progressIndex} />
        </ExpandDisclosurePanel>
      ) : null}
    </div>
  )
}

type NightsListProps = Pick<HierarchyStores, 'nights'> & {
  projectId: string
  deploymentId: string
  progressIndex: ProgressIndex
}

function NightsList(props: NightsListProps) {
  const { projectId, deploymentId, nights, progressIndex } = props
  const folderName = useStore(activeDatasetFolderNameStore)
  const resolvedHierarchy = useStore(activeHierarchyStore)
  const singleLeafDataset = isSingleLeafHierarchy(resolvedHierarchy)
  const list = getNightsForDeployment({ nights, deploymentId })
  const exportingNightIds = useStore(exportingNightIdsStore)
  if (!list.length) return null

  return (
    <div className='flex w-full flex-col gap-1'>
      {list.map((night) => {
        const prog = progressIndex.byLeafGroup[night.id] ?? { total: 0, identified: 0 }
        const isExporting = exportingNightIds.has(night.id)
        const link = buildLeafGroupLinkParams({
          folderName,
          projectId,
          deploymentId,
          night,
          singleLeafDataset,
        })
        return (
          <ProjectsTreeRowContextMenu key={night.id} scope='night' id={night.id} nights={nights}>
            <Link
              to={link.to}
              params={link.params}
              aria-label={`Open session ${sessionLabel(night)}`}
              className={cn(
                'group/night block h-32 w-full cursor-pointer rounded-md bg-stone-50 hover:bg-blue-100',
                'transition-[background-color] duration-150 ease-out',
              )}
            >
              <div className={cn(projectsTreeRowClass, 'h-full')}>
                <div className={cn(projectsTreeRowTitleClass, 'h-full gap-8', projectsTreeIndentNightClass)}>
                  <span className='min-w-0 truncate text-13 leading-none text-blue-700'>{sessionLabel(night)}</span>
                  {isExporting ? (
                    <div className='flex shrink-0 items-center gap-4 text-13 text-neutral-500'>
                      <Loader size={14} />
                      <span>exporting</span>
                    </div>
                  ) : (
                    <button
                      type='button'
                      aria-label='Export Darwin Core CSV'
                      className='shrink-0 opacity-0 group-hover/night:opacity-100 transition-opacity flex items-center gap-4 rounded px-6 py-2 text-12 text-neutral-500 hover:text-neutral-800 hover:bg-black/5'
                      onClick={(e) => {
                        e.preventDefault()
                        e.stopPropagation()
                        const p = exportScopeDarwinCSV({ scope: 'night', id: night.id, nights })
                        toast.promise(p, {
                      loading: '💾 Exporting DwC…',
                      success: () => ({ message: '✅ DwC exported', description: `Saved in ${describeDarwinExportFolder({ leafGroupId: night.id })}` }),
                      error: '🚨 Failed to export DwC',
                    })
                      }}
                    >
                      <DownloadIcon className='h-12 w-12' />
                      Export DwC
                    </button>
                  )}
                </div>
                <InlineProgress total={prog.total} identified={prog.identified} activity={prog} />
              </div>
            </Link>
          </ProjectsTreeRowContextMenu>
        )
      })}
    </div>
  )
}

type DeviceNames = Map<string, string | null> | null

/** Each deployment's device (deviceID) from the open project's records; null when none is open. */
function useDeploymentDeviceNames(): DeviceNames {
  const deployments = useStore(mothboxNextPackageStore)?.loaded?.deployments
  return useMemo(
    () => (deployments ? new Map(deployments.map((d) => [d.deployment_id, d.device_name?.trim() || null])) : null),
    [deployments],
  )
}

function deviceNameOf(names: DeviceNames, deploymentId: string): string | null | undefined {
  if (!names) return undefined
  return names.get(deploymentId) ?? null
}

/**
 * Beside a deployment's name: a "deployment" tag, its device (which one, e.g. SnappySloth)
 * and its device type. When the device isn't named (the photos' metadata didn't say and
 * nobody typed it), a notice opens the Devices dialog. It says "device name not set" when
 * the type is known, so it doesn't read as contradicting the type shown beside it.
 */
function DeploymentDetails(props: {
  showDeploymentTag?: boolean
  deviceName?: string | null
  /** The type's name, to show (left out when the rows are grouped under their type). */
  deviceType?: string
  /** The deployment has a device type, shown or not. */
  hasDeviceType?: boolean
}) {
  const { showDeploymentTag, deviceName, deviceType } = props
  const hasDeviceType = props.hasDeviceType ?? !!deviceType
  return (
    <div className='ml-8 flex shrink-0 items-center gap-6 text-12'>
      {showDeploymentTag ? (
        <span className='rounded bg-neutral-100 px-6 py-1 text-11 text-neutral-500'>deployment</span>
      ) : null}
      {deviceName ? <span className='text-neutral-500'>{deviceName}</span> : null}
      {deviceType ? <span className='text-neutral-400'>{deviceType}</span> : null}
      {deviceName === null ? (
        <button
          type='button'
          title={
            hasDeviceType
              ? 'The device type is set, but not which device this was (its name, e.g. SnappySloth): the photos’ metadata didn’t say. Set it in Devices › Deployments.'
              : 'Neither which device this was (its name, e.g. SnappySloth) nor its device type is set: the photos’ metadata didn’t say. Set them in Devices › Deployments.'
          }
          className='rounded bg-amber-50 px-6 py-1 text-11 text-amber-800 ring-1 ring-amber-200 hover:bg-amber-100'
          onClick={() => deviceEditorStore.set('deployments')}
        >
          {hasDeviceType ? 'device name not set' : 'no device set'}
        </button>
      ) : null}
    </div>
  )
}

/** A session's row label: its folder's name as on disk, with the date when the name doesn't end in it. */
function sessionLabel(night: LeafGroupEntity): string {
  const folder = night.folderName
  if (!folder) return night.name
  return folder.endsWith(night.name) ? folder : `${folder} · ${night.name}`
}

/** "45 deployments · 90 sessions · 65,953 patches", to check a project's structure at a glance. */
function ProjectCounts(props: { deployments: Record<string, DeploymentEntity>; nights: Record<string, LeafGroupEntity>; patches: number }) {
  const deploymentCount = Object.keys(props.deployments ?? {}).length
  const sessionCount = Object.keys(props.nights ?? {}).length
  const plural = (n: number, word: string) => `${n.toLocaleString()} ${word}${n === 1 ? '' : 's'}`
  const parts = [
    deploymentCount ? plural(deploymentCount, 'deployment') : '',
    sessionCount ? plural(sessionCount, 'session') : '',
    plural(props.patches, 'patch').replace(/patchs$/, 'patches'),
  ].filter(Boolean)
  return <p className='-mt-4 text-12 text-neutral-500 tabular-nums'>{parts.join(' · ')}</p>
}

const COLLAPSED_STORAGE_PREFIX = 'mothbot-classify:projects-tree-collapsed:'

function readCollapsedState(folderName: string | null | undefined): CollapsedState {
  const empty: CollapsedState = { sites: {}, deployments: {} }
  if (!folderName) return empty
  try {
    const value = JSON.parse(localStorage.getItem(COLLAPSED_STORAGE_PREFIX + folderName) ?? 'null') as Partial<CollapsedState> | null
    return value && typeof value === 'object' ? { sites: value.sites ?? {}, deployments: value.deployments ?? {} } : empty
  } catch {
    return empty
  }
}

function saveCollapsedState(folderName: string | null | undefined, state: CollapsedState) {
  if (!folderName) return
  const only = (map: Record<string, boolean>) => Object.fromEntries(Object.entries(map).filter(([, v]) => v))
  try {
    localStorage.setItem(COLLAPSED_STORAGE_PREFIX + folderName, JSON.stringify({ sites: only(state.sites), deployments: only(state.deployments) }))
  } catch {
    // Storage may be unavailable (private window); the tree just isn't remembered.
  }
}

/** A deployment's device type name, or undefined when it isn't set (nothing is shown then). */
function knownDeviceType(features: { deviceTypeID: string; deviceType: string } | undefined) {
  return features && features.deviceTypeID !== UNKNOWN_DEVICE_TYPE ? features.deviceType : undefined
}

function getSitesForProject(params: { sites: Record<string, SiteEntity>; projectId: string }) {
  const { sites, projectId } = params
  const list = Object.values(sites ?? {}).filter((s) => s.projectId === projectId)
  return list
}

function getDeploymentsForSite(params: { deployments: Record<string, DeploymentEntity>; siteId: string }) {
  const { deployments, siteId } = params
  const list = Object.values(deployments ?? {}).filter((d) => d.siteId === siteId)
  return list
}

function getDeploymentsForProject(params: { deployments: Record<string, DeploymentEntity>; projectId: string }) {
  const { deployments, projectId } = params
  const list = Object.values(deployments ?? {}).filter((d) => d.projectId === projectId)
  return list.sort((a, b) => a.name.localeCompare(b.name))
}

function getNightsForDeployment(params: { nights: Record<string, LeafGroupEntity>; deploymentId: string }) {
  const { nights, deploymentId } = params
  const list = Object.values(nights ?? {}).filter((n) => n.deploymentId === deploymentId)
  return list
}

function collectProjectsHierarchyIds(params: {
  projects: Record<string, ProjectEntity>
  sites: Record<string, SiteEntity>
  deployments: Record<string, DeploymentEntity>
}) {
  const { projects, sites, deployments } = params
  const siteIds: string[] = []
  const deploymentIds: string[] = []
  // Folder rows of the folder tree (`folder:<path>`, kept with the sites).
  for (const deployment of Object.values(deployments ?? {})) {
    const folders = deploymentFolderPath(deployment.id).slice(0, -1)
    for (let i = 1; i <= folders.length; i++) {
      const key = `folder:${folders.slice(0, i).join(DEPLOYMENT_PATH_SEPARATOR)}`
      if (!siteIds.includes(key)) siteIds.push(key)
    }
  }
  for (const pid of Object.keys(projects ?? {})) {
    for (const site of Object.values(sites ?? {}).filter((s) => s.projectId === pid)) {
      siteIds.push(site.id)
      for (const dep of Object.values(deployments ?? {}).filter((d) => d.siteId === site.id)) {
        deploymentIds.push(dep.id)
      }
    }
  }
  return { siteIds, deploymentIds }
}

function buildAllCollapsedState(ids: ReturnType<typeof collectProjectsHierarchyIds>): CollapsedState {
  const collapsed: CollapsedState = { sites: {}, deployments: {} }
  for (const id of ids.siteIds) collapsed.sites[id] = true
  for (const id of ids.deploymentIds) collapsed.deployments[id] = true
  return collapsed
}

function withToggledCollapsedNode(params: {
  prev: CollapsedState
  bucket: keyof CollapsedState
  id: string
}): CollapsedState {
  const { prev, bucket, id } = params
  const map = prev[bucket]
  return { ...prev, [bucket]: { ...map, [id]: !map[id] } }
}

function projectsTreePanelId(params: { segment: 'site' | 'deployment'; entityId: string }) {
  const { segment, entityId } = params
  return expandDisclosurePanelId({
    namespace: PROJECTS_TREE_DISCLOSURE_NS,
    segment,
    entityId,
  })
}

type ProjectsTreeExpandTitleProps = {
  hasBranch: boolean
  expanded: boolean
  panelId: string
  onToggle: () => void
  expandAriaLabel: string
  collapseAriaLabel: string
  titleClassName?: string
  children: ReactNode
}

function ProjectsTreeExpandTitle(props: ProjectsTreeExpandTitleProps) {
  const {
    hasBranch,
    expanded,
    panelId,
    onToggle,
    expandAriaLabel,
    collapseAriaLabel,
    titleClassName,
    children,
  } = props

  if (hasBranch) {
    return (
      <ExpandDisclosureTitleRow
        collapsible
        expanded={expanded}
        panelId={panelId}
        onToggle={onToggle}
        expandAriaLabel={expandAriaLabel}
        collapseAriaLabel={collapseAriaLabel}
        titleClassName={titleClassName}
      >
        {children}
      </ExpandDisclosureTitleRow>
    )
  }

  return (
    <ExpandDisclosureTitleRow collapsible={false} titleClassName={titleClassName}>
      {children}
    </ExpandDisclosureTitleRow>
  )
}
