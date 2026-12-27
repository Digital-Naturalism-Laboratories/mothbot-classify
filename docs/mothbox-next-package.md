# Mothbox Next dataset package

The app opens **finished** Mothbox Next packages only. Legacy Dinalab trees (`dataset/deployment/night/patches`) must be converted with an external adapter first.

## Layout

| Path | Role |
|------|------|
| `dataset.json` | Manifest (`format: mothbox-next-dataset`) |
| `00_source/` | Optional — user can put legacy source here for a tidier folder |
| `01_patches/` | Canonical patch images (`asset_path` in records) |
| `02_records/` | NDJSON: `patches`, `patch-sources`, `deployments`, `camera-days`, `sessions`, derived `current-classifications`, optional `non-target-categories`, `tags`, `patch-tags`, `cluster-changes`, `imports`; in collaborator exports, `morphospecies` |
| `03_classifications/` | Per-classifier identification files (`_bot.ndjson`, `{id}.ndjson`), append-only |
| `04_exports/` | Optional export output |

## Load rule

On open, the app **always resolves** the determinations from every file in `03_classifications/`, using the determination algorithm `mothbox-default/1`: the latest human identification wins, else the latest machine identification (see `src/features/mothbox-next/resolver-spec.md`). The file `02_records/current-classifications.ndjson` is a **cache** rewritten on save/import, not authoritative on load.

## Identifications are append-only

Every row in `03_classifications/` is one identification. Classify never rewrites or deletes a row. A changed identification is a new row, and resetting a detection adds a `withdrawn` row. New rows carry:

| Field | Meaning |
|---|---|
| `identification_id` | Stable id (older rows get the derived id `<classifier_id>::<patch_id>`) |
| `occurrence_id` | The occurrence the identification is about (defaults to the patch) |
| `identifier_name` | The person's name as typed: full name or initials |
| `agreed_with` | For an Agree, or a choice from the history: the identification it endorses |
| `withdraws` | On a `withdrawn` row: the identification taken back |

Older Classify builds can still read these files, but they don't understand `withdrawn` rows, and saving from an older build collapses the history to one row per patch.

## Sessions, boxes and deployments

- **Sessions** (`02_records/sessions.ndjson`, camelCase): one line per session, `{sessionID, deploymentID, start, end, definedBy, captureWindows: [...]}`. The adapter copies them from Mothbot Process's `_processed/<deployment>/sessions.json`; a deployment without that file gets one default session per night, noon to 11:59:59 the next morning, named like the night. New nights only ever add sessions; existing ones (possibly edited) are never changed.
- **Patches** carry `session_id` and `capture_window_id`, matched by capture time from the file name.
- **Patch sources** carry `crop_box`, a box labelled with its format (`obb-corners-rel` for Mothbox boxes: four corners as fractions of the image size; `xyxy-px` for AMI crops). The pixel `crop_points` stay as before; unlabelled points are X-AnyLabeling pixel corners.
- **Deployments** carry what the detection files say about the device, site and location: `device_name`, `device_type`, `device_type_id`, `firmware_version`, `site_name`, `latitude`, `longitude`, `height_above_ground_m`, `facing_direction`, `attractors`, `target`, `sensor`.
- `device_name_from` says where `device_name` came from:
  - `photo-metadata`: the photos' metadata. Records without the field count as this.
  - `session-folder`: the firmware's `<deviceName>_<date>` session folders, confirmed by the photo names inside.
  - `person`: typed, or cleared, in Devices. It is never replaced.

  Classify fills in missing names from the session folders when a project opens.

## Field names: package format 4

Packages up to format version 3 are snake_case. Format 4 is camelCase (`patchID`, `identifierType: machine`, `classificationType: nonTarget`), as decided for all files. Classify reads both, refuses packages newer than format 4, and writes each package in its own style. New packages are written as format 4.

When an older package is opened (and Classify has write access), it is converted first, before anything is indexed (`src/features/mothbox-next/migrate-package-to-camel-case.ts`):

1. dataset.json and every `.ndjson` file in `02_records/` and `03_classifications/` are copied to `00_format_backup/format-3-<time>/…​.bak`, and each copy is read back and checked.
2. The files are converted, dataset.json last (an interrupted run leaves a readable format-3 package that converts again next time).
3. Every converted file is re-read and each row compared with the original.
4. Only then is the backup deleted. If anything differs, the originals are written back and the backup is kept; a toast says where.

## Occurrences and Non-Target

- `patches.ndjson` rows may carry `occurrence_id`. New packages write one occurrence per detection (`occurrence_id` = `patch_id`); a missing field means the same.
- Non-Target labels are paths: `NON_TARGET`, `NON_TARGET/Error/Blur`. Older `ERROR` / `ERROR_<reason>` labels are read as Non-Target. Categories people add are appended to `02_records/non-target-categories.ndjson` (camelCase fields: `path`, `addedAt`, `addedBy`).
- Tags (ontology: Tag; Camtrap DP `observationTags`) sit beside a detection's identification without changing it. Built in: Multiple creatures, Starred, Needs attention. A project's own tags are appended to `02_records/tags.ndjson` (`name`, `addedAt`, `addedBy`); every tag put on or taken off a detection is appended to `02_records/patch-tags.ndjson` (`patchID`, `tag`, `action` `add`/`remove`, `changedAt`, `changedBy`), and the latest line per detection and tag wins (by `changedAt`, then position in the file). Names match regardless of case. The Darwin CSV writes them `|`-separated in `tags`.

## Clusters

A detection starts in Mothbot Process's cluster (`patches.ndjson` `cluster_id`). Every time a person moves detections (merge, split, remove from cluster, undo), one line per detection is appended to `02_records/cluster-changes.ndjson` (camelCase: `patchID`, `clusterID`, `changedAt`, `changedBy`; `clusterID` -1 is "in no cluster"). The latest line per detection wins, by `changedAt` then position. Before this file, Classify kept each session's clusters in `cluster_overrides.json` beside its photos; a project without the record has those read once and written into it as lines with no `changedAt` (the old files are left in place and no longer read).

## Collaborator export and import

**Export zip for a collaborator** (project menu) writes the chosen sessions' records, filtered to their detections, plus their patch images and detection files. Options:
- **Records only**: no images or detection files. What a collaborator sends back.
- **Morphospecies**: `02_records/morphospecies.ndjson`, one line per morphospecies in the whole project (`name`, `morphoKey`, `detections`, `taxon`, `coverPatchID`, `coverImage`, `url`), with each cover image. The collaborator's identify dialog offers these names, so both use the same ones. Classify only writes this file into exports.
- **Species lists**: the project's chosen list and any list its identifications were made from, at `_specieslists/<file>` (with Process's `.gbif.json` beside it).

**Import a collaborator's changes** (project menu) merges a copy sent back, as a zip (Classify's own, or one made in Finder/Explorer) or a folder. Only its records are read. Nothing of yours is replaced:
- identifications: their person rows not already here (by `identification_id`, or by content for older rows) are appended to the same person's file; machine rows are never taken; `current-classifications.ndjson` is rebuilt;
- tags, cluster changes: lines not already here are appended and the latest change wins. A cluster they made by splitting is renumbered if you have one with the same number, and a later import reuses that number;
- project tags and Non-Target categories are joined;
- deployment details, field by field: a field only one side has is taken, and the device name goes to the better source (a person, then the photos' metadata, then the session folders' names). Fields you both set differently are conflicts; yours is kept unless you tick theirs;
- iNaturalist links, morphospecies covers, device types, power setups: what you don't have is added; where you both differ, yours is kept unless you tick theirs in the preview.

Where a new identification differs from someone else's latest one, the preview offers three choices. Every incoming identification goes into the history whichever is chosen; only which one shows changes:
- **Show the newer one, and tag them Needs attention** (the default).
- **Keep the identifications already here.** Where theirs is newer, an Agree (`agreed_with`) with the one here is added by whoever imports, dated after both, so it shows.
- **Use their identifications.** Where the one here is newer, an Agree with theirs is added the same way.

To work through tagged ones, tick **Needs attention** under Tags to show only them. Any identification by a person takes the tag off: Identify (D), Non-Target (E), Agree (A), choosing from a detection's history, or bulk-identifying a morphospecies. Agree records that you agree with what each one shows. **Mark checked** (K) only removes the tag. Reset leaves it. Either way, the grid empties as you go.

The Agrees go in the importer's own file, the same as choosing an identification from a detection's history. Undo takes them back out, and the import log records the choice (`disagreementChoice`). Rows about detections the project doesn't have are skipped. Every file about to change is first copied to `_backups/import-<time>/` and checked. Each import appends a line to `02_records/imports.ndjson` (`importedAt`, `importedBy`, `from`, `exportedAt`, `people`, counts). Species lists in the copy that this computer doesn't have can be added to `_processed/_specieslists/` in the projects folder. Importing the same copy twice adds nothing.

**Undo.** The backup folder also holds `import.json`: for each file the import wrote, how (`append`, `replace`, `derived`), its length and a hash. Undo removes just the merged lines from appended files (later lines stay), restores replaced records only if unchanged, removes files the import created, rebuilds `current-classifications.ndjson`, and sets `undoneAt`. If any file changed in a way that can't be undone cleanly, nothing is touched.

Records-only zips are deflated (NDJSON shrinks 10–40×); full exports are stored, with zip64. A project opened from an export, with no species list chosen yet, gets the one `export-report.json` marks `chosen`. Code: `src/features/mothbox-next/merge-collaborator-records.ts`, `src/features/data-flow/1.ingest/collaborator-import/`.

## Convert legacy data

**In the app (recommended):**

1. **Choose datasets folder…** — parent that will hold **all** packages (e.g. `~/Mothbox/datasets/` on macOS/Linux, `C:\Users\You\Mothbox\datasets\` on Windows).
2. **Copy or move** a legacy dataset folder (or an existing package) into that folder using your file manager (File Explorer, Finder, Files, etc.).
3. **Reload** the app or click **Refresh datasets**. Folders without `dataset.json` are set up in place (legacy files stay where you added them; paths are written into `02_records/`). Optionally move legacy into `00_source/` yourself first for a neater layout.
4. Drop new deployment folders into an open package later — when you return to the app, you are prompted to merge them.

**CLI (optional):**

```bash
bun run adapters/dinalab-mothbox-v1/adapter.ts <dataset-folder>
```

CLI expects `<dataset-folder>/00_source/` with the same night/bot/patch layout.

## Verification

```bash
bun run verify:mothbox-next
bun run verify:mothbox-next --phase=5
```

Results are written to `verify-report.json` at the repo root.

## Entity bridge

| Package | App store |
|---------|-----------|
| `patch_id` | `DetectionEntity.id` / `PatchEntity.id` |
| `camera_day_id` | `nightId` |
| `patch-sources.source_photo_id` | synthetic `photoId` (`{id}.jpg`) |
| `deployments` / `camera-days` | project / site / deployment / night hierarchy (legacy stores) |

## Hierarchy manifest (v3)

`dataset.json` may include a `hierarchy` block declaring in-package grouping levels (dataset itself is implicit). Adapters write v3 manifests with `hierarchy`; v2 packages infer Dinalab deployment + night on load.

Patch-image-only datasets use one synthetic leaf: `camera_day_id = "{dataset_id}__default"`.

Navigation (breadcrumbs, home tree) reads resolved hierarchy nodes from the manifest. Classification still keys off the leaf id (`camera_day_id` / `nightId`).

## Collaboration

Operator steps (zip, unzip, which files to send back): [`collaboration-handoff.md`](./collaboration-handoff.md).

In the app, dropping a classifier file into `03_classifications/{id}.ndjson` and reopening the dataset reloads classifications. Programmatic import: `importClassifierNdjsonFile` in `src/features/mothbox-next/import-classifications.ts`.

## Legacy ingest flag

`src/config/ingest.ts` → `legacyIngestEnabled`. Set to `false` after production validation to require packages only.

## Saving on big projects

An identification save appends to the person's file and updates the open project's loaded records in memory. Only the occurrences it touches are re-determined (`persist/apply-appended-identifications.ts`). `current-classifications.ndjson` and the browser's session cache are written 20 s after saving pauses, when the page is hidden, and before a project is opened or an import runs (`persist/derived-package-files.ts`).

Before 2026-12-12, every save re-read all the records, rebuilt the determinations and re-hashed everything. On Tucson (118k patches) that cost about 700 MB and 4 s per save, and the tab crashed after a few quick actions.
