# Mothbot Classify Context

## Purpose
- Canonical **domain language** for local-first insect patch classification.
- Repo-wide routing lives in `CONTEXT-MAP.md`; subsystem routing lives in local `CONTEXT.md` files.

## Scope
- Owns: terminology, scientific hierarchy concepts, cross-cutting ambiguities.
- Does not own: ingest/package implementation, UI routes, file-format behavior (see linked contexts).

## Read Rules
- Read `CONTEXT-MAP.md` first to pick the right subsystem context.
- Prefer code and tests over prose when behavior matters.
- Use this file for terms and relationships only; do not add implementation walkthroughs here.
- Update this file when domain language or repo-wide ambiguities change; update `CONTEXT-MAP.md` when contexts or proof paths change.

## Routes
- Context map (start here for tasks): `CONTEXT-MAP.md`
- Data flow pipeline: `src/features/data-flow/CONTEXT.md`
- Mothbox Next package: `src/features/mothbox-next/CONTEXT.md`
- Package operator doc: `docs/mothbox-next-package.md`
- Entity stores: `src/stores/entities/`
- Night labeling UI: `src/routes/5.night/`
- Workspace rules: `.cursor/rules/` (including `project-context.mdc` — verify against code)

## Contracts And Memory
- Invariants: none yet
- ADRs: none yet
- Target memory: none yet

## Proof Paths
- `bun run test`
- `bun run check`
- `bun run verify:mothbox-next` (package subsystem)

## Language
**Dataset**:
The older word for a **project**. Code and file names still use it (`dataset.json`, `datasetID`, `/datasets/` routes, many module names); the concept is the project.
_Avoid_: "dataset" in new screens and prose; say project.

**Dataset Package**:
A portable, inspectable folder representation of a dataset for upload, transfer, import, or collaboration. It may include source assets, canonical patch images, normalized records, classifications, and exports.
_Avoid_: calling this a database dump in user-facing language.

**Source**:
The native incoming material for a dataset before Mothbox normalizes it. In the package shape this is singular `00_source/`; for Dinalab it can contain the current deployment folders directly.
_Avoid_: forcing source material into artificial wrapper folders.

**Source Layer**:
The inspectable input layer inside a dataset package, not the normalized app contract.
_Avoid_: placing generated exports inside the source layer.

**Adapter**:
A repeatable, runnable JavaScript translator folder that reads one source shape and emits canonical dataset records, classifications, `01_patches/`, and validation reports. Custom/workgroup adapters live one level above dataset folders in a shared `adapters/` folder and can be referenced by many datasets.
_Avoid_: putting scientific merge policy or app workflow state inside an adapter.

**Patches Folder**:
The canonical app-facing patch image layer at `01_patches/`. Images here may be copied from source, cropped from raw photos, or supplied directly when the incoming dataset is already patch-only.
_Avoid_: treating `01_patches/` as the original scientific source; provenance belongs in `02_records/patch-sources.ndjson`.

**Project**:
A collection of data someone wants to process and share with others. On disk it is the folder that holds `_processed`: in `AndyData/Alaska/_processed/`, the project is `Alaska`. Its records live in `<project>/_processed/` (`dataset.json`, `02_records/`, `03_classifications/`), so sharing `_processed` shares the whole project; full-size photos are optional. Projects can be split (lower folders become projects) and merged (a higher folder becomes the project). Ontology: Project.
_Avoid_: treating a folder inside `_processed` as a project of its own (older setups kept one package per folder there; Classify combines them); assuming a project is one site, deployment or session.

**Session Folder**:
The deepest folder in a project whose name ends in a date (`2026-08-11` or `superDorada_2026-08-11`); no folder inside it has a date in its name. Also any folder someone marks as a session folder by hand in Process (saved in `_processed/session-folders.json`), for folders without a date. The photos directly inside it are one session's captures; folders inside it (reference photos, notes) are not sessions and their photos are not captures. A dated folder that holds dated folders is not a session folder (`greencabin_mataYegua_2026-06-03` holding `metaYegua_2026-06-06`). This is a Mothbox-tools rule, not an ontology term; agreed 2026-12-03, plan: `plan-session-folders.md`.
_Avoid_: treating any folder that holds photos as a session.

**Session**:
A period someone wants to study inside a deployment; for Mothbox data, by default one night from noon to 11:59 the next morning. Written in Process's `_processed/<deployment>/sessions.json` and Classify's `02_records/sessions.ndjson`; people can edit them. By default one session folder holds one session. Ontology: Session.
_Avoid_: "night" in new screens (older code still says night; see **Night**).

**Deployment**:
Fieldwork: one device set up in one place, left unmoved, then collected; it holds one or more sessions. On disk it is the folder that directly holds session folders, and its name is that folder's name, exactly: `Aquabugs/frijoles_1/Aquabugs_AB25_prizeViper_2026-11-07/prizeViper_2026-11-07` → `Aquabugs_AB25_prizeViper_2026-11-07`; `Alaska/greencabin_mataYegua_2026-06-03/metaYegua_2026-06-06` → `greencabin_mataYegua_2026-06-03`; `Tucson/DesertHouse/Cactus/superDorada_2026-08-11` → `Cactus`. A session folder directly inside the project is its own deployment, named after it. Its id is its path inside the project with folders joined by `~` (`frijoles_1~Aquabugs_AB25_prizeViper_2026-11-07`), so same-named deployment folders in different folders stay apart. Ontology: Deployment.
_Avoid_: assuming every project has deployments (patch-images-only projects may have none); calling an organising folder a deployment; reading a site, device or date out of the folder name.

**Organising Folder**:
A folder between the project and its deployment folders (`frijoles_1`, `DesertHouse`): people arrange projects with them however they like. Shown as folders, never as deployments or sites.

**Device**:
The unit that took a deployment's photos (a device name such as `prizeViper`, and a device type such as Mothbox Pro). It comes from the photos' metadata (the firmware writes it into EXIF), or is chosen in Process or in Classify (Classify's choice wins). Ontology: Device.
_Avoid_: reading the device out of a folder or file name.

**Site**:
The real-world location where a deployment happens. Comes from the field sheet or photo metadata, never from folder names (decided 2026-12-03: guesses read `greencabin_mataYegua_2026-06-03` as site `mataYegua`, which is the device).

**Night**:
The older name for a Mothbox **session** (one device, one night). Still in code and records (`camera_day_id`, `nightDate`, the night view, `routes/5.night/`); screens say session.

**Camera Day**:
One device operating for one night; ten devices in one night equals ten camera days.
_Avoid_: using it as a synonym for calendar day.

**Raw Photo**:
The original full-frame image; important for provenance and occasional reference, but not usually needed for classification handoff.

**Patch**:
The atomic classification unit: the visual item a human or model classifies, whether represented by a crop file, a raw image, a generated view, or a source reference plus geometry.
_Avoid_: treating the raw photo or per-photo JSON file as the human work unit.

**Patch Source**:
Optional source context that explains where a patch came from, such as original media, raw photo, crop coordinates, cropper, or imported filename.
_Avoid_: "provenance" in user-facing folder/file names when "source" is clear enough.

**Legacy Bot Detection**:
The current Python/Mothbot JSON shape that mixes patch creation, crop source, bot classification, and clustering fields.
_Avoid_: preserving it as a single core concept in the next data model.

**Classification**:
A human or bot claim about what a patch is, such as order-level acceptance, species identification, morphospecies assignment, or error marking.
_Avoid_: "annotation" for the primary user-facing workflow unless a broader non-classification mark is actually being modeled.

**Substrate**:
The portable base data needed to classify patches locally: patch images plus the minimum patch metadata needed to identify and load them.
_Avoid_: assuming substrate always means the user's original source folder layout.

**Patch-images-only dataset** (patches-only / images-only):
A dataset whose incoming material is only patch image files (`.jpg`, `.jpeg`, `.png`) with no legacy `*_botdetection.json` and no bot classifications in the package. Each patch still gets a detection stub for labeling, but there is no machine taxonomy to review. The night UI shows an **Unassigned** bucket (not **Machine identified**) until a human identifies or accepts a patch.
_Avoid_: calling these "auto identified" or showing machine taxonomy sidebars when no bot labels exist.

## Relationships
- **Dataset** is the classification boundary; **patch** is the irreducible atom inside it.
- **Source** preserves incoming reality; **adapter** translates it into normalized dataset records.
- **Dataset package** is the social/transfer contract; **source layer** is the native input area inside it.
- One dataset owner may manage **source** and shared **adapter** work; other collaborators can work from the bridged **substrate**.
- Shared/workgroup **adapters** belong one level above individual dataset packages when the same source format is reused across datasets.
- **Derived media** plus `02_records/` and `03_classifications/` is the lightweight substrate that travels between Mothbox Classify users.
- Lightweight or cloud uploads should prefer derived substrate over raw photos; raw photos can be too large to transfer routinely.
- On disk: **project** folder › any **organising folders** › **deployment** folder › **session folder** › photos. Photos anywhere else (maps, site photos, a session folder's sub-folders) aren't captures.
- **Deployment**, **site**, **session**, and **camera day** are optional for generic patch projects and central for hardware-capture projects.
- **Patch** is the human work unit; **raw photo** and **legacy bot detection JSON** are optional patch sources.
- **Patch-images-only** datasets have patches and detection stubs only; machine taxonomy UI appears only when legacy bot JSON or bot classifications supply labels.
- **Classification** belongs to a **patch** and may be exchanged between collaborators independently of raw photos.
- **Deployment** happens at a **site** and contributes one or more **sessions** only for Mothbox-style acquisition projects.
- `03_classifications/{classifier}.ndjson` records per-classifier claims; `02_records/current-classifications.ndjson` records the current resolved classification per patch.
- Adapter output must be deterministic enough that rerunning it on unchanged sources does not create new patch identities.
- `02_records/patch-sources.ndjson` should retain traces back to original source paths/IDs even when those files are absent on a collaborator's computer.

## Flagged Ambiguities
- "Project" replaced "dataset" (ontology decision, 2026-11-22). Code names still say dataset; don't rename them just for wording.
- **Session folder** rule in code (built 2026-12-09): Process (`core/session_folders.py`) and Classify (`src/features/mothbox-next/session-folders.ts`) apply the same rule, and both read `_processed/session-folders.json`. A project with no marks file yet keeps its undated folders that already hold detections (processed before the rule); Process writes them into the file on its first scan. Detections already in a package's records are never removed: the rule only decides what setup takes and what is offered as a new session. Classify names deployments by their folders and doesn't guess site or device from names (2026-12-03); `parseDinalabDeploymentFolderName` remains only for ids and older code.
- Projects set up before 2026-11-28 named a `stream/deployment/night` layout's deployment after the top folder. Opening them shows the folder-named deployments anyway; their record files are rewritten on request (with a backup).
- Folder layout (which folder is the project, where `_processed` lives, which folders are sessions) is documented here, not in the ontology; the ontology keeps only the general terms.
- "Accept" has been used to mean generic approval and order-level human review. Verify the current code path before naming new data fields around it.
- "Site" may be a domain concept even when not represented as a folder. Do not assume folder depth fully captures the scientific hierarchy.
- "Deployment" and "session" are useful for Mothbox monitoring projects but must not be treated as mandatory for all patch classification projects.
- "Detection" is overloaded. Use **legacy bot detection** for existing `_botdetection.json` files, **patch source** for crop/source lineage, and **classification** for taxonomic claims.
- "Patch folder" and **patch** are different concepts. A patch can be a canonical record even when its image is stored in a source package or generated derived-media folder.
- "Source" and **substrate** are related but not identical. Source is the native input layer; substrate is the standardized transferable base needed for classification.
