import { inflateSync } from 'fflate'

/**
 * Reads single files out of a zip without unpacking it: the zip's directory (at its end)
 * is read once, then each file is a slice of the File. A multi-gigabyte export with photos
 * opens as fast as a small one, and only the files asked for are read into memory.
 *
 * Handles what collaborators send back: Classify's own exports (client-zip: stored,
 * zip64), and zips made by Finder, Windows or `zip` (deflated, data descriptors, a top
 * folder, `__MACOSX/` entries).
 */

export type ZipEntryInfo = {
  /** Path inside the zip, with `/`. */
  name: string
  method: number
  compressedSize: number
  size: number
  localHeaderOffset: number
}

export type ZipReader = {
  entries: ZipEntryInfo[]
  /** The file's bytes, or null if the zip has no such file. */
  read: (name: string) => Promise<Uint8Array | null>
}

const EOCD = 0x06054b50
const ZIP64_EOCD_LOCATOR = 0x07064b50
const ZIP64_EOCD = 0x06064b50
const CENTRAL_HEADER = 0x02014b50
const LOCAL_HEADER = 0x04034b50
const U16_MAX = 0xffff
const U32_MAX = 0xffffffff

async function bytesAt(blob: Blob, start: number, end: number): Promise<DataView> {
  const buffer = await blob.slice(start, end).arrayBuffer()
  return new DataView(buffer)
}

function u64(view: DataView, offset: number): number {
  const low = view.getUint32(offset, true)
  const high = view.getUint32(offset + 4, true)
  return high * 0x1_0000_0000 + low
}

export async function openZip(blob: Blob): Promise<ZipReader> {
  const size = blob.size
  if (size < 22) throw new Error('This file is not a zip.')

  // The end-of-directory record is in the last 22 bytes plus up to 64 KB of comment.
  const tailStart = Math.max(0, size - (22 + 0xffff))
  const tail = await bytesAt(blob, tailStart, size)
  let eocd = -1
  for (let i = tail.byteLength - 22; i >= 0; i--) {
    if (tail.getUint32(i, true) === EOCD) {
      eocd = i
      break
    }
  }
  if (eocd < 0) throw new Error('This file is not a zip, or it is damaged (no zip directory found).')

  let entryCount = tail.getUint16(eocd + 10, true)
  let directorySize = tail.getUint32(eocd + 12, true)
  let directoryOffset = tail.getUint32(eocd + 16, true)

  if (entryCount === U16_MAX || directorySize === U32_MAX || directoryOffset === U32_MAX) {
    const locatorAt = eocd - 20
    if (locatorAt < 0 || tail.getUint32(locatorAt, true) !== ZIP64_EOCD_LOCATOR) {
      throw new Error('This zip is damaged (its large-file directory is missing).')
    }
    const zip64At = u64(tail, locatorAt + 8)
    const record = await bytesAt(blob, zip64At, zip64At + 56)
    if (record.getUint32(0, true) !== ZIP64_EOCD) throw new Error('This zip is damaged (bad large-file directory).')
    entryCount = u64(record, 32)
    directorySize = u64(record, 40)
    directoryOffset = u64(record, 48)
  }

  const directory = await bytesAt(blob, directoryOffset, directoryOffset + directorySize)
  const decoder = new TextDecoder('utf-8')
  const entries: ZipEntryInfo[] = []
  let at = 0
  for (let n = 0; n < entryCount && at + 46 <= directory.byteLength; n++) {
    if (directory.getUint32(at, true) !== CENTRAL_HEADER) throw new Error('This zip is damaged (bad directory entry).')
    const method = directory.getUint16(at + 10, true)
    let compressedSize = directory.getUint32(at + 20, true)
    let uncompressedSize = directory.getUint32(at + 24, true)
    const nameLength = directory.getUint16(at + 28, true)
    const extraLength = directory.getUint16(at + 30, true)
    const commentLength = directory.getUint16(at + 32, true)
    let localHeaderOffset = directory.getUint32(at + 42, true)
    const name = decoder.decode(new Uint8Array(directory.buffer, directory.byteOffset + at + 46, nameLength))

    // Zip64 sizes and offset live in the extra field, in this order, only where the
    // 32-bit field above is full.
    let extra = at + 46 + nameLength
    const extraEnd = extra + extraLength
    while (extra + 4 <= extraEnd) {
      const id = directory.getUint16(extra, true)
      const length = directory.getUint16(extra + 2, true)
      if (id === 0x0001) {
        let field = extra + 4
        if (uncompressedSize === U32_MAX) {
          uncompressedSize = u64(directory, field)
          field += 8
        }
        if (compressedSize === U32_MAX) {
          compressedSize = u64(directory, field)
          field += 8
        }
        if (localHeaderOffset === U32_MAX) localHeaderOffset = u64(directory, field)
      }
      extra += 4 + length
    }

    if (!name.endsWith('/')) {
      entries.push({ name, method, compressedSize, size: uncompressedSize, localHeaderOffset })
    }
    at = extraEnd + commentLength
  }

  const byName = new Map(entries.map((entry) => [entry.name, entry]))

  async function read(name: string): Promise<Uint8Array | null> {
    const entry = byName.get(name)
    if (!entry) return null
    const header = await bytesAt(blob, entry.localHeaderOffset, entry.localHeaderOffset + 30)
    if (header.getUint32(0, true) !== LOCAL_HEADER) throw new Error(`The zip is damaged at ${name}.`)
    const dataStart = entry.localHeaderOffset + 30 + header.getUint16(26, true) + header.getUint16(28, true)
    const data = new Uint8Array(await blob.slice(dataStart, dataStart + entry.compressedSize).arrayBuffer())
    if (entry.method === 0) return data
    if (entry.method === 8) return inflateSync(data, { out: new Uint8Array(entry.size) })
    throw new Error(`${name} is compressed in a way Classify can't read (method ${entry.method}). Zip it again with Finder or Explorer.`)
  }

  return { entries, read }
}
