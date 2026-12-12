## Session and deployment folders plan

**Status:** rule, marking by hand, and the tree and device direction agreed 2026-12-03 (Andrew, Hubert). **Rule and marks built 2026-12-09** in both tools (see "Built 2026-12-09" at the end). Done separately on 2026-12-03: Classify shows older projects' patches in their folder-named nights and can rewrite their record files (see "Already built").

### The rule (agreed 2026-12-03)

In the field, a deployment is one device set up in one place, left unmoved, then collected. Once a project folder is picked, the tools find deployments by finding session folders first:

1. A **session folder** is the deepest folder whose name ends in a date: no folder inside it has a date in its name. Its captures are the photos **directly inside** it.
2. A **deployment** is the folder that directly holds session folders. Its name is that folder's name, exactly. Folders above it are **organising folders** (streams, regions, anything): they're never deployments.
3. A session folder directly inside the project is its own deployment. A project that's just a set of session folders has one deployment per session.
4. Everything else is ignored: photos not directly in a session folder (maps, site photos, stray photos in a deployment folder) and anything inside a session folder (reference photos, notes).
5. A folder can be **marked by hand** as a session folder, or as not one (see below). A mark overrides rules 1 and 4 for that folder; rules 2 and 3 still give its deployment.

"Ends in a date": `YYYY-MM-DD` alone, or after `_` or `-` (`superDorada_2026-08-11`). This is Classify's test (`looksLikeNightFolderSegment`). Process's `NIGHTLY_REGEX` (`core/common.py:33`) allows only one word before the date and should use the shared test.

Why sessions first: a deployment-first rule ("the deepest dated folder, or its parent if that has a date too") needs deployment folders to carry dates. Tucson's `DesertHouse/Cactus` doesn't, so each of its nights would become a deployment.
Why dates rather than "any folder holding photos": a reference-photo or notes folder inside a session would become a session of its own.

Examples:
- Aquabugs `frijoles_1/Aquabugs_AB25_prizeViper_2026-11-07/prizeViper_2026-11-07`: deployment `Aquabugs_AB25_prizeViper_2026-11-07`, organising folder `frijoles_1` (45 deployments, 90 sessions).
- Alaska `greencabin_mataYegua_2026-06-03/metaYegua_2026-06-06`: deployment `greencabin_mataYegua_2026-06-03`.
- BionicBlitz `MarburgBioBlitz_bigpole_TalkApe_2026-06-01/TalkApe_2026-06-01/2026-06-01`: deployment `TalkApe_2026-06-01`, organising folder above it.

**Ids don't change.** A deployment's id stays its path inside the project with folders joined by `~` (`frijoles_1~Aquabugs_AB25_prizeViper_2026-11-07`), which is already "the folders between the project and the session folder". Only the name shown changes: the last folder, exactly. No record migration.

### Marking folders by hand (rule 5)

- **Where:** `_processed/session-folders.json`, so the marks travel with the project and both tools read them:
  ```json
  { "format": "mothbox-session-folders", "version": 1,
    "sessionFolders": ["CIID/CIID_FenceYard"],
    "notSessionFolders": ["Cactus/superDorada_2026-08-11/calibration_2026-08-11"] }
  ```
  Paths are relative to the project, with `/`.
- **Process:** the folder tree shows every folder holding photos. Rows the rule leaves out are greyed with the reason ("no date in folder name", "inside superDorada_2026-08-11", "holds session folders"). Each greyed row has **Use as session folder**, and each session row has **Not a session**. Either writes the file; the row changes at once.
- **A marked folder** behaves like a dated one: its direct photos are captures, its sub-folders are ignored, and its parent is its deployment (or it is one, if it sits in the project). With no date in the name, its sessions come from the photo times (noon to noon), so one marked folder can hold several sessions, as Italy's `CIID_FenceYard` already does.
- **Classify** reads the same file when setting up a project and when looking for new sessions on disk.
- **A marked folder that moves** (renamed in Finder) no longer matches. Process lists marks whose folder is missing, with **Remove**.
- **Already processed:** when Process first runs with the rule, it marks undated folders that already have results in `_processed` (Italy `CIID/CIID_FenceYard`), so nothing processed disappears. Folders with photos only (Hubert's AMI `AMI/abms/2025/denmark/{G1,F1,W1}`) stay unmarked until someone marks them. AMI-format projects use their own adapter and aren't affected.

### No guessing from names

Decided 2026-12-03: nothing is read out of folder names except the date at the end. Classify's home tree shows the folders as they are on disk, like Process's Setup tree (`ui/session_tree.py`): the only interpretation it adds is the session-folder rule, marking which rows are deployments and which are sessions. Today Classify parses deployment folder names as `Dataset_Site_…_Device_Date` (`parseDinalabDeploymentFolderName`), so `greencabin_mataYegua_2026-06-03` becomes site `mataYegua` (actually the device) and is labelled "Deployment · 2026-06-03".

**One exception (2026-12-12, Andrew):** the device name. The firmware names each session folder `<deviceName>_<YYYY-MM-DD>` and each photo `<deviceName>_<timestamp>` (Mothbox_Firmware `TakePhoto.py`). A deployment whose session folders all have that form, with photos inside starting with the same `<name>_`, gets that device name. Hand-named folders (`night_2026-08-11`) and deployments with several devices' folders get none. Classify fills it in when a project opens, writes it to `deployments.ndjson` with `device_name_from: 'session-folder'`, and shows "from the session folders' names" under the name in Devices › Deployments.

Priority, highest first:
1. A name typed or cleared in Devices (`person`). It is never replaced.
2. The photos' metadata (`photo-metadata`, or no marker on older records).
3. The session folders' name.

Code: `mothbox-next/device-name-from-folders.ts`.

What uses the guesses, and what replaces them:
- **Deployment labels** (`deploymentRecordDisplayName`, hierarchy-display-labels.ts): the deployment folder's name, exactly, underscores kept. In flat lists (the Sessions sidebar) the organising folders come first: `frijoles_1 › Aquabugs_AB25_prizeViper_2026-11-07`.
- **The home tree** (`routes/0.home/projects-section.tsx`; replaces the site grouping of `LegacySitesDeploymentsTree` and `ManifestHierarchyTree` for folder projects): one row per folder, nested as on disk, every row collapsible, collapsed rows remembered per project (as Process remembers them). Organising folders are plain folder rows. Deployment rows carry a "deployment" tag, and session rows (the session folders, one per session) carry their date, patch count and progress as today. Folder rows sum their sessions' counts. The same tree for every Mothbox project, however deep (today only `~` projects get `DeploymentFolderTree`).
- **Sites** (`resolveDeploymentSiteId` in hydration-bridge.ts, `siteDisplayNameForDeployment`, `siteId` from `resolveDeploymentContext` and `buildDeploymentAndCameraDayRecords`): not a tree level. A site comes only from the field sheet (`site_name`) and is shown as a detail on its deployment row. Exports keep site-level scopes only where a site is known.
- **Device**, one of these, never the folder name:
  1. the photos' metadata: the firmware writes the device into each photo's EXIF; Process's Insert Metadata step writes it into the detection files as `deviceID` (the field sheet's `device` first, else the EXIF: `pipeline/insert_metadata.py:295`), which Classify reads as `device_name` (`deploymentMetadataFromDetectionJson`);
  2. chosen in Process (the Setup tab's Device panel, for photos that don't say);
  3. chosen in Classify (the device dialog, per deployment): this wins over the other two.
  Without any of them the device is blank. To replace: `device_id` parsed from the name, `device_id_from_folder` in the device-types dialog, and Darwin Core `deviceID` falling back to `extractMothboxFromNightDiskPath`. Detection files from before Insert Metadata ran have no `deviceID`: read the EXIF of one photo per deployment at setup, or leave the device blank until Insert Metadata runs (decide when building).
- **Deployment start** (`deployment_start_from_folder`): the first capture time.
- **Kept:** the AMI adapter's `*_from_folder` values come from AMI's CSV, not from names.
- The old fields stay readable in existing records. New setups stop writing them.
- **Project header count:** "45 deployments · 90 sessions · 65,953 patches", so people can check the structure at a glance.

### What the tools do today

- **Process**
  - The tree shows every folder holding a `.jpg` (`find_image_collections`, `ui/gradio_app.py:3384`).
  - Each stage lists photos **recursively** from every ticked folder: `find_images_recursive` in `pipeline/detect.py:1068`, and through `find_detection_matches_processed` (`core/common.py:140`) in identify, cluster, insert_exif, insert_metadata, pixel_mass, regenerate_patches and `gradio_app.py:1584`. The calibration preview at `gradio_app.py:2716` does the same.
  - So `superDorada_2026-08-11/reference/` appears as its own row, and it's processed whenever the session above it is ticked, even if `reference` itself isn't.
- **Classify**
  - A session is the folder holding the `_botdetection.json`, and the folders above it give the deployment id (`resolveDeploymentContext` in `derive-dinalab-hierarchy.ts`).
  - Setup (`build-dinalab-adapter-records.ts:102`) and new-session discovery (`findUningestedNightFolders` and `findFoldersWithNewDetectorRuns` in `incremental-nights.ts`, called from `add-new-nights.ts`) accept any folder of detection files.
  - Labels and sites come from name guesses (above).

### Real data (survey 2026-12-02)

`scripts/session-folder-survey.py` was run (read-only) on the 10 projects in `Desktop/MB Projects`: AMNH, BikeBlitz, BionicBlitz, Hubert_ExampleData_May2026, Italy, KrkCreate, Maine, Mothapalooza, Tucson and jollyTonino.

- Every folder holding photos or detection files is already a deepest dated folder, with two exceptions that carry no date at all:
  - Italy `CIID/CIID_FenceYard` (266 photos, processed);
  - Hubert's AMI folders `AMI/abms/2025/denmark/{G1,F1,W1}` (photos only).
- BionicBlitz nests dated folders (`…_TalkApe_2026-06-01/TalkApe_2026-06-01/2026-06-01`) and already resolves to the deepest one.
- No photos sit inside a session folder's sub-folders, or directly in a dated folder that holds dated folders.
- On 2026-12-03, every one of these projects' record files already matched its folders (no rewrite offered).

So the rule renames **no** existing session or deployment id; its job is to keep stray folders out. The survey is the regression check: run it before and after, and the lists must match.

### Decisions (recommended defaults; confirm before building)

1. **Undated photo folders** aren't sessions unless marked (rule 5). Process marks the ones it has already processed, so Italy keeps working.
2. **Folders inside a session folder** are not processed. The tree shows them greyed under their session: "inside superDorada_2026-08-11: not a session".
3. **Photos directly in a folder that holds session folders** (stray photos in a deployment or organising folder) are not processed. The tree shows them greyed: "holds session folders; photos here aren't in a session".
4. **Detections the rule now leaves out but that were processed earlier** (none in the real data): both tools leave existing files and records alone. Classify stops offering those folders as new sessions.

### Process changes

1. **New `core/session_folders.py`:**
   - `ends_in_date(name)`.
   - `read_marks(project)` / `write_marks(project, …)` for `_processed/session-folders.json`.
   - `classify_photo_folders(root, marks)` returns, for each folder holding photos, one of `session`, `marked_session`, `undated`, `inside_session` (with its session), `holds_sessions` or `marked_not_session`, plus each session's deployment folder.
   - One walk, pruning `_processed`, `patches` and dot-folders as today. It works bottom-up, so "has dated folders below" is known.
2. **`session_images(path)`:** the photos to process for a ticked path. These are the direct photos of every `session` or `marked_session` folder at or under that path. It replaces `find_images_recursive` in `detect.py:1068`, `common.py:140` and `gradio_app.py:2716`.
3. **Scan and tree** (`gradio_app.py:1892–1990`, `ui/session_tree.py`):
   - Rows come from `classify_photo_folders`.
   - Session rows can be ticked; the others are greyed with their reason.
   - The mark actions are described above (`make_leaf` gains a `skipped` reason and the actions).
   - External matches (results without photos) follow the same rule.
4. **First run:** mark undated folders that already have results in `_processed`.
5. **`find_date_folders` / `NIGHTLY_REGEX`:** use `ends_in_date`, so every stage agrees. Check which importers still call it (`thumbnails.py:199`, cluster, create_dataset, detect, identify, insert_metadata).
6. **`write_default_sessions`** (`pipeline/sessions.py:216`): the deployment is the session folder's parent, as today. Add a guard that ignores photos outside session folders.
7. **Tests:** Process has no test suite yet. Add `tests/test_session_folders.py`, run with `.venv/bin/python -m pytest`. It builds a temporary tree covering:
   - every kind;
   - BionicBlitz-style nested dated folders;
   - a minimal project (session folders directly in the project);
   - a deployment folder named with a date;
   - both kinds of mark, and a mark whose folder is gone.

### Classify changes

1. **`sessionFolderKind(botRelativePath, marks)`** next to `looksLikeNightFolderSegment` in `derive-dinalab-hierarchy.ts`. It returns `session`, `undated`, `inside_session` or `marked_not_session`. `holds_sessions` needs the full path list, so callers that have it compute that one.
2. **Marks:** read `_processed/session-folders.json` where setup and new-session discovery run.
3. **Setup:** `build-dinalab-adapter-records.ts:102` leaves out detection files in folders the rule leaves out. The adapter report counts them.
4. **New sessions on disk:** `findUningestedNightFolders` and `findFoldersWithNewDetectorRuns` skip the same folders, so the "new session found" toast never offers them.
5. **Names:** the "No guessing from names" changes above. Ids stay as they are, so no record migration is needed. The combine and load-time enrichment use the same functions, so they stay consistent.
6. **Tests:**
   - unit tests for the kind function, marks and both skips;
   - labels: Aquabugs, Alaska and Tucson show their folder names;
   - every real project's `patch-sources.ndjson` bot paths run through `resolveDeploymentContext` must give identical ids before and after.

### Already built (2026-12-03, uncommitted)

- Opening a project whose record files name deployments the pre-2026-11-28 way (top folder) shows every patch in its folder-named night (`completeHierarchyRecordsFromPatches`); before, unmatched patches all fell into the first night.
- **Update records:** a toast offers to rewrite those files, with a checked backup in `_backups/night-records-<time>/` (`update-night-records.ts`, `rewrite-night-records.ts`).
- Nights whose detection files hold no detections are no longer offered as new sessions.
- **No guessing from names, in Classify** (built 2026-12-03; "Classify changes" step 5 below):
  - Deployments are named by their folders exactly (`deploymentRecordDisplayName`). Sites come only from the field sheet's `site_name`; otherwise every deployment is in one unnamed default site. New records store no guessed site, device or start date (`buildDeploymentAndCameraDayRecords`).
  - The home tree is the folder tree for every project with deployments: folder rows (folder icon), deployment rows tagged "deployment", and session rows named by their session folder (`LeafGroupEntity.folderName`, from the detection paths). Collapsed rows are remembered per project (localStorage). A count line ("2 deployments · 5 sessions · 49,320 patches") sits under the project name. "Group deployments by device type" still shows the flat grouped list.
  - Device: left blank until set. A deployment without a device name (`device_name`, which Mothbox it was) shows a notice that opens Devices › Deployments, where the name can be typed: "device name not set" when its device type is known (2026-12-12: the old "no device set" read as contradicting the type shown beside it), "no device set" when neither is. Darwin Core `deviceID` and export file names no longer guess from folder names.
  - Checked in Chrome on real Tucson (`DesertHouse › Cactus/Ditch`). Legacy (pre-package) ingest code still derives site keys from names internally (`deriveSiteFromDeploymentFolder`); it isn't shown.

### Order and checks

1. Build the Process helper, marks and their tests.
2. Change the Process stages and tree.
3. Add the Classify skips, marks and their tests.
4. Change the Classify names and tree.
5. Regression:
   - The survey before and after must give identical session lists and photo counts.
   - Each real project is opened read-only in the Chrome harness, and its deployment and session counts must be unchanged.
6. Synthetic project with a `reference/` folder inside a session, stray photos in a deployment folder, an undated folder marked by hand, and a dated folder marked "not a session":
   - Process offers and processes only the right photos.
   - Classify shows the same sessions.

### Built 2026-12-09

- **Process**
  - `core/session_folders.py`: `ends_in_date`, `classify_folders` (the six kinds), marks (`read_marks`, `write_marks`, `set_mark`, `missing_marks`), `first_run_marks`, `classify_project`, `session_images`.
  - The stages take `session_images` instead of every photo under a ticked folder: `detect.py`, and through `find_detection_matches_processed` identify, cluster, insert_exif, insert_metadata, pixel_mass and regenerate_patches; also the calibration preview. Results without photos (a path in `_processed`) are listed as before.
  - `NIGHTLY_REGEX` / `find_date_folders` use the same "ends in a date" test.
  - Setup tree (`_classify_scanned_folders` and `apply_session_mark` in `gradio_app.py`, `ui/session_tree.py`): rows the rule leaves out are greyed with the reason and can't be ticked; folders holding session folders carry a "deployment" tag; **Use as session folder** on greyed rows; **Not a session** (on hover) on session rows; **Remove mark** on marked rows; marks whose folder is gone are listed under the tree with **Remove**. A mark rescans and keeps what was ticked.
  - First scan with the rule: undated folders that already have results are written into the marks file, and the status box says which.
  - Tests: `tests/test_session_folders.py` (stdlib unittest: `.venv/bin/python -m unittest discover -s tests`).
- **Classify**
  - `src/features/mothbox-next/session-folders.ts`: the same rule and marks reader. Without a marks file, undated folders of detections count (processed before the rule).
  - Setup (`buildDinalabMothboxV1Records`) takes only detection files in session folders; the others are listed in `adapter-report.json` as `left_out_folders`.
  - New sessions on disk (`detectNewNightFolders`) offers only session folders.
  - Tests: `session-folders.test.ts` (the Process cases, setup, new sessions).
- **Checked on real data (read-only), Desktop/MB Projects:** Process's photo lists are identical to before for every project except Hubert's photo-only AMI folders (`AMI/abms/2025/denmark/{F1,G1,W1}`), now left out until marked; Italy's `CIID/CIID_FenceYard` stays as processed-before. Classify keeps every detection file of every project.
- **Not done:** a marked folder that's renamed on the raw side after its results moved (deployment links) is matched by its raw path only; Classify compares the results' path.
