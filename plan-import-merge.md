## Import a collaborator's changes (plan)

**Status:** proposed and built 2026-12-10 (see "Built 2026-12-10" at the end). Asked for at the same time: the export can carry the project's morphospecies and species lists.

The flow: you export some sessions with **Export for a collaborator**, Matt opens the unzipped folder in Classify and works on it, then sends it back. You click **Import a collaborator's changes…**, pick his zip or folder, see what he changed, and merge it into your project.

### Why merge rather than copy his `_processed` over yours

Copying his folder over yours loses work in four ways:

1. **Sessions you didn't send.** The export holds only the sessions you ticked, and its `patches.ndjson` and identification files are filtered to them. Copying it over yours removes every other session's records, including their human IDs.
2. **Your own work since you sent it.** IDs, tags and cluster changes you made while he had the copy are overwritten.
3. **Files the export doesn't carry.** These are your cluster merges and splits (`cluster_overrides.json`, see below), `session-folders.json`, `_backups/`, `04_exports/`, and the `_nobg` patches if you left them out.
4. **More than one collaborator.** If Matt and Hubert each work on a copy, only one copy can replace yours.

A merge keeps everything and adds only what's new.

### What a merge gives you beyond copying

- **Both people's IDs stay in the history**, with names and times. The determination rule already makes the latest human ID show, so his newer IDs show and yours stay in each detection's history.
- **Disagreements are flagged.** Detections where his ID differs from the one you had showing get the built-in **Needs attention** tag, so you can filter to them and check. This is a tick box, on by default.
- **A preview before anything is written.** For each person it shows new IDs, on how many detections and in which sessions, how many disagree with yours, tags, cluster changes, conflicts in links and covers, and detections that aren't in your project (skipped).
- **A backup first.** The files about to change are copied to `_processed/_backups/import-<time>/` and each copy is checked, as **Combine** does.
- **Importing again is harmless.** Each identification has an id, so importing the same zip twice adds nothing. A second round trip adds only what's new since the first.
- **A log.** Each import is appended to `02_records/imports.ndjson` with who, when, which file and the counts, so the project records where its IDs came from.
- **Small return files.** A **Records only** switch on the export lets Matt send back just the records, a few hundred KB, small enough to email. Import reads only the records either way, so a full zip with images also works.
- **Morphospecies name clashes are listed.** Morphospecies are free names, so "sp. A" might mean different moths to each of you. The preview lists morphospecies names you both used, so you can check them.

### How each kind of edit merges

| Edit | Where it's stored now | Merge |
|---|---|---|
| Identifications | `03_classifications/<person>.ndjson`, append-only, each row with `identification_id` and `classified_at` | Add each row whose id isn't already in that person's file. Older rows without an id are compared by their content. Then rebuild `current-classifications.ndjson`. `_bot.ndjson` is never taken, because Process owns it. |
| Tags on detections | `patch-tags.ndjson`, append-only, `changedAt` | Add lines you don't already have, ordered by `changedAt` so the latest one wins. Project tags (`tags.ndjson`) are joined by name. |
| Non-Target categories | `non-target-categories.ndjson`, append-only | Joined. |
| Cluster merges and splits | `cluster_overrides.json` in each session folder: a full snapshot with no times, **not in the export** | Move these into the records first (step 1 below), then merge like tags: the latest change wins. A cluster he made by splitting gets a new number if it clashes with one you made. |
| iNaturalist links, morphospecies covers | `morpho-links.ndjson`, `morpho-covers.ndjson`: whole file, no times | Add what you don't have. Where you both set the same one differently, yours is kept and the preview offers **Use theirs**. |
| Deployment details, device types, power setups | Whole-file records, no times | Same as links. |
| Patches, sources, sessions, camera days, measurements | Written by setup and Process, not edited in Classify | Not taken. Detections in his copy that aren't in yours are reported. |

### Problems this found in what exists today

- **Cluster merges and splits don't travel.** They're saved as `cluster_overrides.json` beside the photos, and the export doesn't include those files. Matt sees Process's original clusters, not yours, and his cluster changes stay in his copy. The fix is an append-only `02_records/cluster-changes.ndjson` (`patchID`, `clusterID`, `changedAt`, `changedBy`), like `patch-tags`. Existing `cluster_overrides.json` files are read once as changes with no time, and the export then carries the new file. This is worth doing even without import.
- **`importClassifierNdjsonFile`** (`mothbox-next/import-classifications.ts`) overwrites a whole person's file and is used nowhere. The merge replaces it.

### Checks

- **Same project:** the zip's `dataset_id` must match yours. If it doesn't, the import stops with a clear message and nothing is written.
- **IDs filed under "user":** someone who never typed a name files their IDs under `user`. The preview says so, because those rows carry no name.
- **Clock skew:** "latest wins" trusts each computer's clock. The preview warns when incoming rows are dated in the future.
- **Field-name style:** his package may be in the other style (snake or camel). Rows are read in either and written in yours.
- **Big projects:** the merge touches only record files, never images. The session cache is rebuilt the same way as after setup. Test on a structural copy of Hubert's project.

### Reading the zip

The export uses client-zip, which stores files without compressing them. Import reads the zip's directory at the end of the file (zip64 included) and reads only `dataset.json`, `export-report.json`, `02_records/*` and `03_classifications/*` by slicing the File. A multi-GB zip with photos opens as fast as a small one, and nothing is unpacked to disk. An unzipped folder can be picked instead.

### Build order

1. Cluster changes as a record file, read the old overrides, and include the file in the export.
2. The zip reader.
3. Pure merge functions, one per row in the table, each returning what it would change. The preview and the write both use them.
4. The dialog: pick, preview, backup, write, rebuild caches, reload. It goes next to **Export for a collaborator** (`routes/0.home/item-actions.tsx`).
5. The **Records only** switch on the export.
6. Docs: `docs/mothbox-next-package.md` and the package `CONTEXT.md`.

Tests:
- A round trip: export with `planPackageZip`, apply edits as Matt would, import, and check the result.
- Conflicts and re-import.
- A partial export.
- The Chrome harness on a copy of a real project.

### Not covered

- **Undo:** the backup folder is there to restore from, but there's no button yet.
- **New detections from a collaborator:** if he re-processed photos, his new detections aren't added. That's a Process re-run on your side.

### Built 2026-12-10

- **Cluster changes as a record** (`02_records/cluster-changes.ndjson`, `mothbox-next/cluster-changes-package.ts`, `data-flow/3.persist/cluster-changes.ts`). A save compares each detection's cluster with what the files say and appends what differs, so merge, split, remove and undo all go through it. Old `cluster_overrides.json` files are carried into the record once, when the project is opened. The export carries the chosen sessions' lines.
- **Tags** now resolve by `changedAt`, then position (`currentPatchTags`), so lines merged from a collaborator land in the right order.
- **Export options:**
  - **Records only.**
  - **Include the project's morphospecies:** `02_records/morphospecies.ndjson` and each cover image. Matt's identify dialog offers these names after the ones used in his copy.
  - **Include species lists:** the chosen list and lists the IDs used, under `_specieslists/`.
- **Zip reader** (`collaborator-import/read-zip.ts`): reads the directory at the end of the zip and slices out only the record files. Handles zip64, stored and deflated files, a top folder, and `__MACOSX`.
- **Merge** (`mothbox-next/merge-collaborator-records.ts`), as in the table above. Added while building:
  - "Disagree" compares what is identified, not the species list or Agree link.
  - A person changing their own earlier ID isn't a disagreement.
  - A cluster line matches on who moved which detection when, so a renumbered cluster isn't added twice on re-import.
  - Morphospecies clashes compare order › family › genus.
- **Import window** (project `⋯` menu, **Import a collaborator's changes…**):
  1. Choose a zip or a folder.
  2. See the preview.
  3. Tick conflicts to take theirs, and choose whether to tag disagreements and whether to add species lists.
  4. **Merge.** It re-reads your files first, backs up to `_backups/import-<time>/` and reopens the project.
- **Tests:**
  - `mothbox-next/__tests__/merge-collaborator-records.test.ts` (11 tests).
  - `cluster-changes-and-morphospecies.test.ts`.
  - `collaborator-import/__tests__/collaborator-import.test.ts`: the round trip, a Finder-style zip, and a file that isn't a zip.
  - Export options in `package-zip.test.ts` and `export-species-lists.test.ts`.
- **Checked in Chrome** (an OPFS copy of the test package, driven through the real menus):
  - The preview and the merge.
  - The backup.
  - Matt's IDs showing, with "Needs attention" on the disagreement.
  - His tag, cluster change and species list arriving.
  - A re-import saying "Nothing new".
  - A live split saving a line and surviving a reopen.

Not done:
- An Undo button.
- A cover thumbnail beside sent morphospecies in the identify dialog.
- Auto-selecting the sent species list for the collaborator when no identification uses it yet. They pick it once; it is listed first, from `_specieslists/`.
- A real large project. Next step: a structural copy of Hubert's.
