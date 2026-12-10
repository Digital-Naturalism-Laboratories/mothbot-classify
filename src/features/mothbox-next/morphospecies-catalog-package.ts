/**
 * A project's morphospecies, written into a collaborator export (optional) so the
 * collaborator can use the same names, even for morphospecies only seen in sessions they
 * weren't sent. One line per morphospecies, field names camelCase:
 *
 *   02_records/morphospecies.ndjson
 *     {"name":"Geometridae sp. A","morphoKey":"geometridae sp. a","detections":41,
 *      "taxon":{…},"coverPatchID":"…","coverImage":"…/patch.jpg","url":"https://www.inaturalist.org/…"}
 *
 * `taxon` is the identification's taxon as the project stores it (its higher ranks), so
 * picking the name gives the same identification as picking it from a detection.
 * `coverImage` is the cover patch's image, included in the zip beside its records.
 * The file is made from the identifications when exporting; a project never edits it.
 */
import { normalizeMorphoKey } from '~/models/taxonomy/morphospecies'
import type { TaxonRecord } from '~/models/taxonomy/types'
import type { ClassificationRecord, PatchRecord } from './records'

export const PACKAGE_MORPHOSPECIES_RECORD = '02_records/morphospecies.ndjson'

export type MorphospeciesEntry = {
  name: string
  morphoKey: string
  /** How many detections show it in the exporting project. */
  detections: number
  taxon?: TaxonRecord
  coverPatchID?: string
  /** The cover patch's image, package-relative. */
  coverImage?: string
  url?: string
}

/**
 * The morphospecies shown on a project's detections (their determinations), with each
 * one's cover (the chosen one, else its first detection) and iNaturalist link.
 */
export function buildMorphospeciesCatalog(params: {
  determinations: readonly Pick<ClassificationRecord, 'patch_id' | 'morphospecies' | 'taxon' | 'classified_at'>[]
  patches: readonly Pick<PatchRecord, 'patch_id' | 'asset_path'>[]
  /** Chosen covers, by morpho key. */
  covers?: Record<string, { patchId: string }>
  /** iNaturalist (or other) links, by morpho key. */
  links?: Record<string, string>
}): MorphospeciesEntry[] {
  const assetByPatch = new Map(params.patches.map((patch) => [patch.patch_id, patch.asset_path]))
  type Acc = { spellings: Map<string, number>; count: number; taxon?: TaxonRecord; taxonAt: number; patches: string[] }
  const byKey = new Map<string, Acc>()
  for (const row of params.determinations) {
    const name = typeof row.morphospecies === 'string' ? row.morphospecies.trim() : ''
    const key = normalizeMorphoKey(name)
    if (!key) continue
    let acc = byKey.get(key)
    if (!acc) {
      acc = { spellings: new Map(), count: 0, taxonAt: -Infinity, patches: [] }
      byKey.set(key, acc)
    }
    acc.count += 1
    acc.spellings.set(name, (acc.spellings.get(name) ?? 0) + 1)
    acc.patches.push(row.patch_id)
    const at = typeof row.classified_at === 'number' ? row.classified_at : -Infinity
    if (row.taxon && (acc.taxon === undefined || at > acc.taxonAt)) {
      acc.taxon = row.taxon
      acc.taxonAt = at
    }
  }

  const lookup = <T>(map: Record<string, T> | undefined, key: string): T | undefined => {
    if (!map) return undefined
    if (key in map) return map[key]
    for (const [k, v] of Object.entries(map)) if (normalizeMorphoKey(k) === key) return v
    return undefined
  }

  const out: MorphospeciesEntry[] = []
  for (const [key, acc] of byKey) {
    const name = [...acc.spellings.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]![0]
    const chosen = lookup(params.covers, key)?.patchId
    const coverPatchID =
      chosen && assetByPatch.has(chosen) ? chosen : [...acc.patches].sort().find((id) => assetByPatch.has(id))
    const coverImage = coverPatchID ? assetByPatch.get(coverPatchID) : undefined
    const url = lookup(params.links, key)
    out.push({
      name,
      morphoKey: key,
      detections: acc.count,
      ...(acc.taxon ? { taxon: acc.taxon } : {}),
      ...(coverPatchID ? { coverPatchID } : {}),
      ...(coverImage ? { coverImage } : {}),
      ...(url ? { url } : {}),
    })
  }
  return out.sort((a, b) => a.name.localeCompare(b.name))
}

export function serializeMorphospeciesCatalog(entries: readonly MorphospeciesEntry[]): string {
  return entries.map((entry) => JSON.stringify(entry)).join('\n') + (entries.length ? '\n' : '')
}

/** The lines of `morphospecies.ndjson`; damaged or nameless lines are skipped. */
export function parseMorphospeciesCatalog(text: string): MorphospeciesEntry[] {
  const out: MorphospeciesEntry[] = []
  for (const line of (text ?? '').split('\n')) {
    const trimmed = line.trim()
    if (!trimmed) continue
    let row: Record<string, unknown>
    try {
      row = JSON.parse(trimmed)
    } catch {
      continue
    }
    const name = typeof row?.name === 'string' ? row.name.trim() : ''
    if (!name) continue
    const taxon = row.taxon && typeof row.taxon === 'object' ? (row.taxon as TaxonRecord) : undefined
    out.push({
      name,
      morphoKey: typeof row.morphoKey === 'string' && row.morphoKey ? row.morphoKey : normalizeMorphoKey(name),
      detections: typeof row.detections === 'number' ? row.detections : 0,
      ...(taxon ? { taxon } : {}),
      ...(typeof row.coverPatchID === 'string' ? { coverPatchID: row.coverPatchID } : {}),
      ...(typeof row.coverImage === 'string' ? { coverImage: row.coverImage } : {}),
      ...(typeof row.url === 'string' ? { url: row.url } : {}),
    })
  }
  return out
}
