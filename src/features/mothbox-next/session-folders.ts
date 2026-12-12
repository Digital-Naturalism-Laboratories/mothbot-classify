/**
 * Session folders: which folders hold a project's captures (CONTEXT.md, plan-session-folders.md).
 *
 * 1. A session folder is the deepest folder whose name ends in a date (`2026-08-11` alone,
 *    or after `_` or `-`): no session folder sits inside it.
 * 2. A deployment is the folder directly holding session folders.
 * 3. A session folder directly in the project is its own deployment.
 * 4. Everything else is left out: detections not directly in a session folder, and
 *    anything inside a session folder.
 * 5. A folder can be marked by hand as a session folder, or as not one, in
 *    `<project>/_processed/session-folders.json` (written by Mothbot Process).
 *
 * Rules 2 and 3 are how deployment ids already work (`resolveDeploymentContext`), so this
 * only decides which detection files count. Before the rule, every folder of detection
 * files counted: a project with no marks file yet keeps its undated folders, as Process
 * does on its first run with the rule (it then writes them into the marks file).
 *
 * Mothbot Process has the same function (`core/session_folders.py`); keep the two in step.
 */

export const SESSION_FOLDER_MARKS_FILE = 'session-folders.json'

export type SessionFolderKind =
  | 'session'
  | 'marked_session'
  | 'undated'
  | 'inside_session'
  | 'holds_sessions'
  | 'marked_not_session'

export type SessionFolderMarks = {
  sessions: Set<string>
  notSessions: Set<string>
  /** False: no marks file (the rule has never been applied to this project). */
  exists: boolean
}

export const NO_SESSION_FOLDER_MARKS: SessionFolderMarks = { sessions: new Set(), notSessions: new Set(), exists: false }

const DATE_AT_END = /(?:^|[_-])\d{4}-\d{2}-\d{2}$/

export function endsInDate(name: string): boolean {
  return DATE_AT_END.test((name ?? '').trim())
}

export function isSessionFolderKind(kind: SessionFolderKind | undefined): boolean {
  return kind === 'session' || kind === 'marked_session'
}

/** A project-relative folder path; '' is the project folder itself. */
export function normalizeFolderRel(rel: string): string {
  const trimmed = String(rel ?? '').replaceAll('\\', '/').replace(/^\/+|\/+$/g, '')
  return trimmed === '.' ? '' : trimmed
}

function parentOf(rel: string): string {
  const slash = rel.lastIndexOf('/')
  return slash < 0 ? '' : rel.slice(0, slash)
}

/** The folders above `rel`, nearest first, ending with '' (the project). */
function ancestorsOf(rel: string): string[] {
  const out: string[] = []
  let current = rel
  while (current) {
    current = parentOf(current)
    out.push(current)
  }
  return out
}

function depthOf(rel: string): number {
  return rel ? rel.split('/').length : 0
}

export function parseSessionFolderMarks(text: string): SessionFolderMarks {
  let data: unknown
  try {
    data = JSON.parse(text)
  } catch {
    // Unreadable: marks nothing, but isn't a first run either (someone wrote it by hand).
    return { sessions: new Set(), notSessions: new Set(), exists: true }
  }
  const record = data && typeof data === 'object' ? (data as Record<string, unknown>) : {}
  const list = (value: unknown) =>
    new Set(Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string').map(normalizeFolderRel) : [])
  return { sessions: list(record.sessionFolders), notSessions: list(record.notSessionFolders), exists: true }
}

/**
 * Reads the marks from a setup's source folder: the project's `_processed` (where the
 * file sits) or the project folder holding it.
 */
export async function readSessionFolderMarks(source: {
  exists: (relativePath: string) => Promise<boolean>
  readText: (relativePath: string) => Promise<string>
}): Promise<SessionFolderMarks> {
  for (const candidate of [SESSION_FOLDER_MARKS_FILE, `_processed/${SESSION_FOLDER_MARKS_FILE}`]) {
    try {
      if (await source.exists(candidate)) return parseSessionFolderMarks(await source.readText(candidate))
    } catch {
      // try the next place
    }
  }
  return NO_SESSION_FOLDER_MARKS
}

export type SessionFolderInfo = { kind: SessionFolderKind; session?: string }

/**
 * The rule for every folder in `folders` (project-relative folders that hold detection
 * files; '' is the project folder). `projectName` is the project folder's own name.
 */
export function classifySessionFolders(params: {
  folders: Iterable<string>
  marks?: SessionFolderMarks
  projectName?: string
}): Map<string, SessionFolderInfo> {
  const marks = params.marks ?? NO_SESSION_FOLDER_MARKS
  const projectName = params.projectName ?? ''
  const folders = new Set([...params.folders].map(normalizeFolderRel))
  const kinds = new Map<string, SessionFolderInfo>()
  const sessions = new Set<string>()
  const hasSessionBelow = new Set<string>()
  const nameOf = (rel: string) => (rel ? rel.slice(rel.lastIndexOf('/') + 1) : projectName)
  const addSession = (rel: string) => {
    sessions.add(rel)
    for (const above of ancestorsOf(rel)) hasSessionBelow.add(above)
  }
  const remaining = () => [...folders].filter((rel) => !kinds.has(rel))

  // 1. Marks win for the folder they name.
  for (const rel of folders) {
    if (marks.notSessions.has(rel)) kinds.set(rel, { kind: 'marked_not_session' })
    else if (marks.sessions.has(rel)) {
      kinds.set(rel, { kind: 'marked_session' })
      addSession(rel)
    }
  }
  // 2. Anything inside a folder marked as a session is left out with it.
  for (const rel of remaining()) {
    const above = ancestorsOf(rel).find((a) => marks.sessions.has(a))
    if (above !== undefined) kinds.set(rel, { kind: 'inside_session', session: above })
  }
  // 3. Dated folders, deepest first: a session unless a session sits inside it.
  for (const rel of remaining().sort((a, b) => depthOf(b) - depthOf(a))) {
    if (!endsInDate(nameOf(rel))) continue
    if (hasSessionBelow.has(rel)) kinds.set(rel, { kind: 'holds_sessions' })
    else {
      kinds.set(rel, { kind: 'session' })
      addSession(rel)
    }
  }
  // 4. Undated folders: inside a session, holding sessions, or just undated.
  for (const rel of remaining()) {
    const above = ancestorsOf(rel).find(
      (a) =>
        sessions.has(a) ||
        // A dated folder without detections of its own is still the deepest dated folder here.
        (!folders.has(a) && !marks.notSessions.has(a) && !hasSessionBelow.has(a) && endsInDate(nameOf(a))),
    )
    if (above !== undefined) kinds.set(rel, { kind: 'inside_session', session: above })
    else if (hasSessionBelow.has(rel)) kinds.set(rel, { kind: 'holds_sessions' })
    else kinds.set(rel, { kind: 'undated' })
  }
  return kinds
}

/**
 * The rule with a project's marks, plus (no marks file yet) its undated folders: they
 * hold detections, so they were processed before the rule.
 */
export function classifySessionFoldersWithMarks(params: {
  folders: Iterable<string>
  marks: SessionFolderMarks
  projectName?: string
}): Map<string, SessionFolderInfo> {
  const folders = [...params.folders]
  const kinds = classifySessionFolders({ ...params, folders })
  if (params.marks.exists) return kinds
  const undated = folders.map(normalizeFolderRel).filter((rel) => kinds.get(rel)?.kind === 'undated')
  if (!undated.length) return kinds
  return classifySessionFolders({
    ...params,
    folders,
    marks: { sessions: new Set([...params.marks.sessions, ...undated]), notSessions: params.marks.notSessions, exists: false },
  })
}

/** A detection file's folder inside the project: its directory, without a `_processed/` segment. */
export function detectionFolderInProject(detectionPath: string): string {
  const parts = detectionPath.replaceAll('\\', '/').split('/').filter(Boolean)
  parts.pop()
  const processed = parts.findIndex((part) => part.toLowerCase() === '_processed')
  if (processed >= 0) parts.splice(processed, 1)
  return parts.join('/')
}

/**
 * Splits detection file paths into those in session folders (kept) and the rest. Each
 * left-out folder is listed once, with why.
 */
export function keepDetectionsInSessionFolders(params: {
  paths: string[]
  marks: SessionFolderMarks
  projectName?: string
}): { kept: string[]; leftOut: string[]; leftOutFolders: Array<{ folder: string; kind: SessionFolderKind }> } {
  const { paths, marks, projectName } = params
  const folderOf = new Map(paths.map((path) => [path, detectionFolderInProject(path)]))
  const kinds = classifySessionFoldersWithMarks({ folders: new Set(folderOf.values()), marks, projectName })
  const kept: string[] = []
  const leftOut: string[] = []
  for (const path of paths) {
    if (isSessionFolderKind(kinds.get(folderOf.get(path) ?? '')?.kind)) kept.push(path)
    else leftOut.push(path)
  }
  const leftOutFolders = [...kinds]
    .filter(([, info]) => !isSessionFolderKind(info.kind))
    .map(([folder, info]) => ({ folder, kind: info.kind }))
    .sort((a, b) => a.folder.localeCompare(b.folder))
  return { kept, leftOut, leftOutFolders }
}
