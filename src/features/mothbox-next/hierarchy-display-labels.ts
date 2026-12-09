import { DEPLOYMENT_PATH_SEPARATOR } from './adapters/dinalab-mothbox-v1/derive-dinalab-hierarchy'
import type { DeploymentRecord } from './records'

const ISO_DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/

export const DEFAULT_SITE_SEGMENT = '_default'

export function isIsoDateOnly(value: string) {
  return ISO_DATE_ONLY.test((value ?? '').trim())
}

/**
 * A deployment's name: its folder's name exactly as on disk (decided 2026-12-03: nothing
 * is read out of folder names). A deployment deeper in the project shows the folders it
 * sits in first: `frijoles_1 › Aquabugs_AB25_prizeViper_2026-11-07`.
 */
export function deploymentRecordDisplayName(record: Pick<DeploymentRecord, 'deployment_id'>) {
  return deploymentFolderPath(record.deployment_id).join(' › ') || record.deployment_id
}

/** The folders of a deployment id, top first; the last one is the deployment's own folder. */
export function deploymentFolderPath(deploymentId: string): string[] {
  return (deploymentId ?? '').split(DEPLOYMENT_PATH_SEPARATOR).filter(Boolean)
}

/** A deployment's site, from the field sheet (`site_name`) only, or '' when none is known. */
export function siteDisplayNameForDeployment(params: { siteId: string; deployment: DeploymentRecord }) {
  return params.deployment.site_name?.trim() ?? ''
}

export function isSyntheticDefaultSite(site: { id: string; name: string }) {
  const tail = site.id.split('/').pop() ?? ''
  if (tail === 'site' || tail === DEFAULT_SITE_SEGMENT) return true
  const name = (site.name ?? '').trim()
  if (!name || name === 'site' || name === 'Site') return true
  return false
}

export function shouldSkipSiteLevelInProjectsTree(sites: SiteEntityLike[]) {
  if (sites.length !== 1) return false
  return isSyntheticDefaultSite(sites[0])
}

type SiteEntityLike = { id: string; name: string }
