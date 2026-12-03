## Session folders plan

**Status:** planned 2026-12-02, not started. Touches Mothbot Process and Mothbot Classify.

### The rule (Andrew, 2026-12-02)

- A **session folder** is the deepest folder in a project whose name ends in a date. No folder inside it has a date in its name.
- Its captures are the photos **directly inside** it.
- Folders inside a session folder (reference photos, notes, …) are not sessions, and their photos are not captures.
- The folders between the project and a session folder name its **deployment**. A session folder directly inside the project is its own deployment.
- "Ends in a date": `YYYY-MM-DD` alone, or after `_` or `-` (`superDorada_2026-08-11`). This is the test Classify already uses (`looksLikeNightFolderSegment`). Process's `NIGHTLY_REGEX` (`core/common.py:33`) is narrower, allowing one word before the date, and should use the shared test.

Why dates rather than "any folder holding photos": an extra folder of reference photos or notes inside a session would otherwise become a session of its own.

### What the tools do today

- **Process**
  - The tree shows every folder holding a `.jpg` (`find_image_collections`, `ui/gradio_app.py:3384`).
  - Each stage lists photos **recursively** from every ticked folder: `find_images_recursive` in `pipeline/detect.py:1068`, and through `find_detection_matches_processed` (`core/common.py:140`) in identify, cluster, insert_exif, insert_metadata, pixel_mass, regenerate_patches and `gradio_app.py:1584`. The calibration preview at `gradio_app.py:2716` does the same.
  - So `superDorada_2026-08-11/reference/` appears as its own row, and it is processed whenever the session above it is ticked, even if `reference` itself isn't.
- **Classify**
  - A session is the folder holding the `_botdetection.json`, and the folders above it name the deployment (`resolveDeploymentContext` in `derive-dinalab-hierarchy.ts`).
  - Setup (`build-dinalab-adapter-records.ts:102`) and new-session discovery (`findUningestedNightFolders` and `findFoldersWithNewDetectorRuns` in `incremental-nights.ts`, called from `add-new-nights.ts:93`) accept any folder of detection files.

### Real data (survey 2026-12-02)

`scripts/session-folder-survey.py` was run (read-only) on the 10 projects in `Desktop/MB Projects`: AMNH, BikeBlitz, BionicBlitz, Hubert_ExampleData_May2026, Italy, KrkCreate, Maine, Mothapalooza, Tucson and jollyTonino.

- Every folder holding photos or detection files is already a deepest dated folder, with two exceptions that carry no date at all:
  - Italy `CIID/CIID_FenceYard` (266 photos, processed);
  - Hubert's AMI folders `AMI/abms/2025/denmark/{G1,F1,W1}` (photos only).
- BionicBlitz nests dated folders (`…_TalkApe_2026-06-01/TalkApe_2026-06-01/2026-06-01`) and already resolves to the deepest one.
- No photos sit inside a session folder's sub-folders, or directly in a dated folder that holds dated folders.

So the rule renames **no** existing session or deployment. Its job is to keep stray folders out. The survey is the regression check: run it before and after, and the lists must match.

### Decisions (recommended defaults; confirm before building)

1. **Undated photo folders.** These have no dated folder at, above or below them (Italy's `CIID_FenceYard`, AMI folders). They keep working as today: each is one session folder, with sessions taken from the photo times. The tree labels them "no date in folder name". *Recommended*, because Italy is real processed data. The alternative is to skip them until they're renamed.
2. **Folders inside a session folder** are not processed. The tree shows them greyed under their session: "inside superDorada_2026-08-11: not a session".
3. **Photos directly in a dated folder that holds dated folders** (stray photos in a deployment folder) are not processed. The tree shows them greyed: "holds session folders; photos here aren't in a session".
4. **Detections the rule now leaves out but that were processed earlier** (none in the real data): both tools leave existing files and records alone. Classify stops offering those folders as new sessions.

### Process changes

1. **New `core/session_folders.py`:**
   - `ends_in_date(name)`.
   - `classify_photo_folders(root)` returns, for each folder holding photos, one of `session`, `undated`, `inside_session` (with its session) or `holds_sessions`.
   - It does one walk, pruning `_processed`, `patches` and dot-folders as today. It works bottom-up, so "has dated folders below" is known.
2. **`session_images(path)`:** the photos to process for a ticked path. These are the direct photos of every `session` or `undated` folder at or under that path. It replaces `find_images_recursive` in `detect.py:1068`, `common.py:140` and `gradio_app.py:2716`.
3. **Scan and tree** (`gradio_app.py:1892–1990`, `ui/session_tree.py`):
   - Rows come from `classify_photo_folders`.
   - `session` and `undated` rows can be ticked, and undated ones are labelled.
   - Skipped kinds are greyed and show the reason (`make_leaf` gains a `skipped` reason).
   - External matches (results without photos) follow the same rule.
4. **`find_date_folders` / `NIGHTLY_REGEX`:** use `ends_in_date`, so every stage agrees. Check which importers still call it (`thumbnails.py:199`, cluster, create_dataset, detect, identify, insert_metadata).
5. **`write_default_sessions`** (`pipeline/sessions.py:216`): unchanged for session photos, since the deployment is the parent of the session folder. Add a guard that ignores photos outside a session folder.
6. **Tests:** Process has no test suite yet. Add `tests/test_session_folders.py`, run with `.venv/bin/python -m pytest`. It builds a temporary tree covering:
   - all four kinds;
   - BionicBlitz-style nested dated folders;
   - a minimal project (a session folder directly in the project);
   - a deployment folder named with a date.

### Classify changes

1. **`sessionFolderKind(botRelativePath)`** next to `looksLikeNightFolderSegment` in `derive-dinalab-hierarchy.ts`. It returns `session`, `undated` or `inside_session`. `holds_sessions` needs the full path list, so callers that have it compute that one.
2. **Setup:** `build-dinalab-adapter-records.ts:102` leaves out detection files in `inside_session` and `holds_sessions` folders. The adapter report counts them.
3. **New sessions on disk:** `findUningestedNightFolders` and `findFoldersWithNewDetectorRuns` skip the same folders, so the "new session found" toast never offers them.
4. **Naming stays as is.** For every file that is still included, the folder holding it is the session folder, so `resolveDeploymentContext` needs no change and no record migration is needed. The combine and load-time enrichment use the same function, so they stay consistent.
5. **Tests:**
   - unit tests for the kind function and both skips;
   - every real project's `patch-sources.ndjson` bot paths run through `resolveDeploymentContext` must give identical IDs before and after.

### Order and checks

1. Build the Process helper and its tests.
2. Change the Process stages and tree.
3. Add the Classify skips and their tests.
4. Regression:
   - The survey before and after must give identical session lists and photo counts.
   - Each real project is opened read-only in the Chrome harness, and its deployment and session counts must be unchanged.
5. Synthetic project with a `reference/` folder inside a session, stray photos in a deployment folder, and an undated folder:
   - Process offers and processes only the right photos.
   - Classify shows the same sessions.
