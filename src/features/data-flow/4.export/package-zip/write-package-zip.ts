import { makeZip } from 'client-zip'
import { Zip, ZipDeflate, ZipPassThrough } from 'fflate'
import type { PackageZipPlan, ZipFileEntry } from './plan-package-zip'

export type PackageZipProgress = { done: number; total: number; path: string }

export type PackageZipResult = {
  fileCount: number
  /** Files the records point to that weren't found in the package folder. */
  missing: string[]
}

export const EXPORT_REPORT_NAME = 'export-report.json'

/**
 * Streams a planned export into `writable` as a zip (zip64, so any number of files and
 * any size). Files are read one at a time while the zip is written, so memory stays flat
 * however large the export is. Images are stored as they are (they are already
 * compressed). Missing files are skipped and listed in `export-report.json` in the zip.
 */
export async function writePackageZip(params: {
  plan: PackageZipPlan
  /** Reads one file; `entry.from === 'workspace'` files are at `entry.sourcePath` in the projects folder. */
  readFile: (packageRelativePath: string, entry: ZipFileEntry) => Promise<File | null>
  writable: WritableStream<Uint8Array>
  onProgress?: (progress: PackageZipProgress) => void
  signal?: AbortSignal
  report?: Record<string, unknown>
  /**
   * Compress text (records, species lists): NDJSON shrinks 10–40×. Without zip64, so only
   * for exports well under 4 GB — records-only ones. Images are stored as they are.
   */
  compress?: boolean
}): Promise<PackageZipResult> {
  if (params.compress) return writeCompressedZip(params)
  const { plan, readFile, writable, onProgress, signal } = params
  const missing: string[] = []
  let fileCount = 0
  const total = plan.entries.length
  const now = new Date()

  async function* inputs() {
    for (let i = 0; i < plan.entries.length; i++) {
      if (signal?.aborted) throw new DOMException('Export cancelled', 'AbortError')
      const entry = plan.entries[i]!
      onProgress?.({ done: i, total, path: entry.path })
      if (entry.kind === 'text') {
        fileCount++
        yield { name: entry.path, input: entry.text, lastModified: now }
        continue
      }
      const file = await readFile(entry.path, entry)
      if (!file) {
        if (!entry.optional) missing.push(entry.path)
        continue
      }
      fileCount++
      yield { name: entry.path, input: file, lastModified: new Date(file.lastModified || now.getTime()), size: file.size }
    }
    const report = {
      exportedAt: now.toISOString(),
      app: 'Mothbot Classify',
      sessionCount: plan.sessionCount,
      patchCount: plan.patchCount,
      morphospeciesCount: plan.morphospeciesCount,
      speciesListCount: plan.speciesListCount,
      fileCount,
      missingFiles: missing,
      ...params.report,
    }
    yield { name: EXPORT_REPORT_NAME, input: JSON.stringify(report, null, 2) + '\n', lastModified: now }
    onProgress?.({ done: total, total, path: EXPORT_REPORT_NAME })
  }

  await makeZip(inputs()).pipeTo(writable, { signal })
  return { fileCount: fileCount + 1, missing }
}

const CHUNK = 1 << 20
const isAlreadyCompressed = (path: string) => /\.(jpe?g|png|gif|webp|zip|gz)$/i.test(path)

/** The same zip, written with fflate so text is deflated; a megabyte at a time, so the page stays responsive. */
async function writeCompressedZip(params: Parameters<typeof writePackageZip>[0]): Promise<PackageZipResult> {
  const { plan, readFile, writable, onProgress, signal } = params
  const writer = writable.getWriter()
  const missing: string[] = []
  let fileCount = 0
  const total = plan.entries.length
  const now = new Date()

  let failure: unknown = null
  let written: Promise<void> = Promise.resolve()
  let finished!: () => void
  const done = new Promise<void>((resolve) => (finished = resolve))
  const zip = new Zip((err, chunk, final) => {
    if (err) {
      failure = err
      finished()
      return
    }
    written = written.then(() => writer.write(chunk))
    if (final) void written.then(finished, finished)
  })
  const check = async () => {
    await written
    if (failure) throw failure
    if (signal?.aborted) throw new DOMException('Export cancelled', 'AbortError')
  }
  const open = (name: string, compress: boolean, mtime: Date) => {
    const entry = compress ? new ZipDeflate(name, { level: 6 }) : new ZipPassThrough(name)
    entry.mtime = mtime
    zip.add(entry)
    return entry
  }
  const addBytes = async (name: string, bytes: Uint8Array, mtime: Date) => {
    const entry = open(name, true, mtime)
    if (!bytes.length) entry.push(new Uint8Array(0), true)
    for (let at = 0; at < bytes.length; at += CHUNK) {
      entry.push(bytes.subarray(at, at + CHUNK), at + CHUNK >= bytes.length)
      await check()
    }
  }
  const addFile = async (name: string, file: File) => {
    const entry = open(name, !isAlreadyCompressed(name), new Date(file.lastModified || now.getTime()))
    const reader = file.stream().getReader()
    let current = await reader.read()
    if (current.done) entry.push(new Uint8Array(0), true)
    while (!current.done) {
      const next = await reader.read()
      entry.push(current.value, next.done)
      await check()
      current = next
    }
  }

  try {
    const encoder = new TextEncoder()
    for (let i = 0; i < plan.entries.length; i++) {
      await check()
      const entry = plan.entries[i]!
      onProgress?.({ done: i, total, path: entry.path })
      if (entry.kind === 'text') {
        await addBytes(entry.path, encoder.encode(entry.text), now)
        fileCount++
        continue
      }
      const file = await readFile(entry.path, entry)
      if (!file) {
        if (!entry.optional) missing.push(entry.path)
        continue
      }
      await addFile(entry.path, file)
      fileCount++
    }
    const report = {
      exportedAt: now.toISOString(),
      app: 'Mothbot Classify',
      sessionCount: plan.sessionCount,
      patchCount: plan.patchCount,
      morphospeciesCount: plan.morphospeciesCount,
      speciesListCount: plan.speciesListCount,
      fileCount,
      missingFiles: missing,
      ...params.report,
    }
    await addBytes(EXPORT_REPORT_NAME, encoder.encode(JSON.stringify(report, null, 2) + '\n'), now)
    onProgress?.({ done: total, total, path: EXPORT_REPORT_NAME })
    zip.end()
    await done
    await check()
    await writer.close()
  } catch (err) {
    zip.terminate()
    await writer.abort(err).catch(() => undefined)
    throw err
  }
  return { fileCount: fileCount + 1, missing }
}
