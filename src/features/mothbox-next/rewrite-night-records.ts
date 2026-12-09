/**
 * Rewrites a project's record files so their deployments and nights are the ones
 * Classify shows, named by the folders (see `completeHierarchyRecordsFromPatches`).
 *
 * Projects set up before 2026-11-28 named a `stream/deployment/night` layout's
 * deployments after the top folder. Since 2026-12-03 Classify shows them by their
 * folders when the project opens, but the files still say otherwise, and the zip
 * export copies the files.
 *
 * Line by line: in patches only the deployment, night and default-session ids change;
 * every other field, and every line that doesn't change, stays as it was.
 * Identifications are keyed by patch and aren't read or written.
 */
import { atom } from 'nanostores'
import { packageRowLine, snakeToCamel, type FileKeyStyle } from './file-keys'
import type { CameraDayRecord, DeploymentRecord, PatchRecord } from './records'

export type NightRecordsPlan = {
  /** The deployment and night each patch is shown under. */
  byPatch: ReadonlyMap<string, { deploymentId: string; cameraDayId: string }>
  deployments: readonly DeploymentRecord[]
  cameraDays: readonly CameraDayRecord[]
}

/** A project whose record files name its deployments and nights differently from its folders. */
export type OutdatedNightRecords = {
  datasetId: string
  plan: NightRecordsPlan
  deploymentsInFiles: number
  nightsInFiles: number
  /** Reads patches the way opening the project does, to check that a rewrite holds. */
  nightsShownFor: (patches: PatchRecord[], cameraDays: CameraDayRecord[]) => PatchRecord[]
}

/** Set each time a project opens: its outdated night records, or null when they match. */
export const outdatedNightRecordsStore = atom<OutdatedNightRecords | null>(null)

export type NightRecordTexts = {
  patches: string
  cameraDays: string
  deployments: string
  /** `02_records/sessions.ndjson` (always camelCase), when the project has one. */
  sessions?: string
  /** `02_records/morpho-covers.ndjson`, when the project has one. */
  morphoCovers?: string
}

export type NightRecordsRewrite = {
  texts: NightRecordTexts
  /** Files whose text changed, in the order to write them (patches last). */
  changed: Array<keyof NightRecordTexts>
  patchesMoved: number
  deploymentsAfter: number
  nightsAfter: number
  /** Older deployment records left out because no patch is in them any more. */
  droppedDeploymentIds: string[]
}

type Row = Record<string, unknown>

function readField(row: Row, snakeKey: string): unknown {
  if (snakeKey in row) return row[snakeKey]
  const camel = snakeToCamel(snakeKey)
  return camel in row ? row[camel] : undefined
}

/** Sets a field under the name the line already uses, else in the file's style. */
function writeField(row: Row, snakeKey: string, value: unknown, style: FileKeyStyle) {
  const camel = snakeToCamel(snakeKey)
  if (snakeKey in row) row[snakeKey] = value
  else if (camel in row) row[camel] = value
  else row[style === 'camel' ? camel : snakeKey] = value
}

/**
 * Applies *edit* to each JSON line: `true` re-serializes the line, `false` keeps it as
 * it was, `'drop'` removes it, a string array replaces it. Unreadable lines are kept.
 */
function editLines(text: string, edit: (row: Row) => boolean | 'drop' | string[]): string {
  const out: string[] = []
  for (const line of text.split('\n')) {
    const trimmed = line.trim()
    if (!trimmed) {
      out.push(line)
      continue
    }
    let row: Row
    try {
      row = JSON.parse(trimmed) as Row
    } catch {
      out.push(line)
      continue
    }
    const result = edit(row)
    if (result === 'drop') continue
    if (Array.isArray(result)) out.push(...result)
    else out.push(result ? JSON.stringify(row) : line)
  }
  return out.join('\n')
}

/** Appends lines, keeping the text's final newline. */
function appendLines(text: string, lines: string[]): string {
  if (!lines.length) return text
  const base = text && !text.endsWith('\n') ? `${text}\n` : text
  return `${base}${lines.join('\n')}\n`
}

function ids(text: string, snakeKey: string): string[] {
  const out: string[] = []
  editLines(text, (row) => {
    const value = readField(row, snakeKey)
    if (typeof value === 'string') out.push(value)
    return false
  })
  return out
}

export function rewriteNightRecordFiles(params: {
  texts: NightRecordTexts
  plan: NightRecordsPlan
  style: FileKeyStyle
}): NightRecordsRewrite {
  const { texts, plan, style } = params
  const nightIds = new Set(plan.cameraDays.map((night) => night.camera_day_id))
  const deploymentIds = new Set(plan.deployments.map((deployment) => deployment.deployment_id))
  const deploymentOfNight = new Map(plan.cameraDays.map((night) => [night.camera_day_id, night.deployment_id]))

  // Patches. A default session is named after its night (setup's noon-to-noon
  // session): it follows the night. A session Process wrote keeps its id.
  let patchesMoved = 0
  const defaultSessionMoves = new Map<string, Set<string>>()
  const otherSessionDeployments = new Map<string, Set<string>>()
  const patches = editLines(texts.patches, (row) => {
    const patchId = readField(row, 'patch_id')
    const next = typeof patchId === 'string' ? plan.byPatch.get(patchId) : undefined
    if (!next) return false
    const oldNight = readField(row, 'camera_day_id')
    const oldDeployment = readField(row, 'deployment_id')
    const session = readField(row, 'session_id')
    let changed = false
    if (oldNight !== next.cameraDayId || oldDeployment !== next.deploymentId) {
      writeField(row, 'deployment_id', next.deploymentId, style)
      writeField(row, 'camera_day_id', next.cameraDayId, style)
      patchesMoved++
      changed = true
    }
    if (typeof session === 'string' && session) {
      if (session === oldNight) {
        if (session !== next.cameraDayId) {
          writeField(row, 'session_id', next.cameraDayId, style)
          changed = true
        }
        defaultSessionMoves.set(session, (defaultSessionMoves.get(session) ?? new Set()).add(next.cameraDayId))
      } else {
        otherSessionDeployments.set(session, (otherSessionDeployments.get(session) ?? new Set()).add(next.deploymentId))
      }
    }
    return changed
  })

  // Nights and deployments: lines still in use stay as they were; the rest go; new ones are added.
  const keptNights = new Set<string>()
  const cameraDaysKept = editLines(texts.cameraDays, (row) => {
    const id = readField(row, 'camera_day_id')
    if (typeof id !== 'string' || !nightIds.has(id) || keptNights.has(id)) return 'drop'
    keptNights.add(id)
    return false
  })
  const cameraDays = appendLines(
    cameraDaysKept,
    plan.cameraDays.filter((night) => !keptNights.has(night.camera_day_id)).map((night) => packageRowLine(night, style)),
  )

  const keptDeployments = new Set<string>()
  const droppedDeploymentIds: string[] = []
  const deploymentsKept = editLines(texts.deployments, (row) => {
    const id = readField(row, 'deployment_id')
    if (typeof id === 'string' && deploymentIds.has(id) && !keptDeployments.has(id)) {
      keptDeployments.add(id)
      return false
    }
    if (typeof id === 'string') droppedDeploymentIds.push(id)
    return 'drop'
  })
  const deployments = appendLines(
    deploymentsKept,
    plan.deployments
      .filter((deployment) => !keptDeployments.has(deployment.deployment_id))
      .map((deployment) => packageRowLine(deployment, style)),
  )

  const out: NightRecordTexts = { patches, cameraDays, deployments }

  if (texts.sessions !== undefined) {
    const written = new Set<string>()
    out.sessions = editLines(texts.sessions, (row) => {
      const id = row.sessionID
      if (typeof id !== 'string') return false
      const moves = defaultSessionMoves.get(id)
      if (moves && !(moves.size === 1 && moves.has(id))) {
        // One session per night it became, with the same times (they're that date's).
        const lines: string[] = []
        for (const night of [...moves].sort()) {
          if (written.has(night)) continue
          written.add(night)
          lines.push(JSON.stringify({ ...row, sessionID: night, deploymentID: deploymentOfNight.get(night) ?? row.deploymentID }))
        }
        return lines
      }
      written.add(id)
      const deployments = otherSessionDeployments.get(id)
      if (deployments?.size === 1) {
        const deployment = [...deployments][0]
        if (row.deploymentID !== deployment) {
          row.deploymentID = deployment
          return true
        }
      }
      return false
    })
  }

  if (texts.morphoCovers !== undefined) {
    out.morphoCovers = editLines(texts.morphoCovers, (row) => {
      const patchId = readField(row, 'patch_id')
      const next = typeof patchId === 'string' ? plan.byPatch.get(patchId) : undefined
      if (!next || readField(row, 'leaf_group_id') === next.cameraDayId) return false
      writeField(row, 'leaf_group_id', next.cameraDayId, style)
      return true
    })
  }

  const order: Array<keyof NightRecordTexts> = ['cameraDays', 'deployments', 'sessions', 'morphoCovers', 'patches']
  return {
    texts: out,
    changed: order.filter((key) => out[key] !== undefined && out[key] !== texts[key]),
    patchesMoved,
    deploymentsAfter: plan.deployments.length,
    nightsAfter: plan.cameraDays.length,
    droppedDeploymentIds,
  }
}

/** Problems with a rewrite, or [] when the new files hold together and keep every patch. */
export function checkRewrittenNightRecords(params: { before: NightRecordTexts; rewrite: NightRecordsRewrite; plan: NightRecordsPlan }): string[] {
  const { before, rewrite, plan } = params
  const problems: string[] = []
  const beforeIds = ids(before.patches, 'patch_id')
  const afterIds = ids(rewrite.texts.patches, 'patch_id')
  if (beforeIds.length !== afterIds.length || beforeIds.some((id, i) => id !== afterIds[i])) {
    problems.push('The patch list would change.')
  }
  const nights = new Set(ids(rewrite.texts.cameraDays, 'camera_day_id'))
  const deployments = new Set(ids(rewrite.texts.deployments, 'deployment_id'))
  let wrongPlace = 0
  let missingNight = 0
  editLines(rewrite.texts.patches, (row) => {
    const patchId = readField(row, 'patch_id')
    const night = readField(row, 'camera_day_id')
    const next = typeof patchId === 'string' ? plan.byPatch.get(patchId) : undefined
    if (next && (night !== next.cameraDayId || readField(row, 'deployment_id') !== next.deploymentId)) wrongPlace++
    if (typeof night === 'string' && !nights.has(night)) missingNight++
    return false
  })
  if (wrongPlace) problems.push(`${wrongPlace} patches would not be in the night they're shown in.`)
  if (missingNight) problems.push(`${missingNight} patches would be in a night the records don't list.`)
  let orphanNights = 0
  editLines(rewrite.texts.cameraDays, (row) => {
    const deployment = readField(row, 'deployment_id')
    if (typeof deployment === 'string' && !deployments.has(deployment)) orphanNights++
    return false
  })
  if (orphanNights) problems.push(`${orphanNights} nights would be in a deployment the records don't list.`)
  return problems
}
