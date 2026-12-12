import type { TaxonRecord } from '~/models/taxonomy/types'
import type { ClassificationType, ClassifierType } from './classification-types'
import type { LabelledBox } from '~/models/box-formats'

export type PatchRecord = {
  patch_id: string
  dataset_id: string
  asset_path: string
  media_type?: string
  captured_at?: string
  deployment_id?: string
  camera_day_id?: string
  cluster_id?: number
  clustered_at?: string
  detector_id?: string
  /** The occurrence (individual creature) this detection belongs to; defaults to `patch_id`. */
  occurrence_id?: string
  /** The session the capture falls in (ontology: Session); see `02_records/sessions.ndjson`. */
  session_id?: string
  /** The capture window the capture falls in, when the sessions file lists them. */
  capture_window_id?: string
}

export type PatchSourceRecord = {
  patch_id: string
  source_type: string
  source_photo_id?: string
  source_photo_asset_path?: string
  original_patch_path?: string
  original_bot_detection_path?: string
  source_bot_detection_id?: string
  /** Pixel corners from the detection JSON (`xanylabeling-rotation-px` when unlabelled). */
  crop_points?: number[][]
  crop_direction?: number
  crop_shape_type?: string
  /** The same box, labelled with its format (ontology: Box Formats); usually `obb-corners-rel`. */
  crop_box?: LabelledBox
  metadata_path?: string
  source_image_id?: string
  source_photo_url?: string
  crop_url?: string
  source_metadata?: Record<string, unknown>
}

export type DeploymentRecord = {
  deployment_id: string
  site_id?: string
  device_id?: string
  site_name_from_folder?: string
  device_id_from_folder?: string
  deployment_start_from_folder?: string
  dataset_name_from_folder?: string
  // Details from the field sheet or photo EXIF (ontology: Deployment, Device, Site, Location).
  /** The device's own name, e.g. SnappySloth (ontology: `deviceID`). */
  device_name?: string
  /**
   * Where `device_name` came from: the photos' metadata, the session folders' names (the
   * firmware's `<deviceName>_<date>`), or a person in Classify (whose choice, even blank, stands).
   */
  device_name_from?: import('./device-name-from-folders').DeviceNameSource
  device_type?: string
  /** Id from the device-type list, e.g. `mothbox-pro`. */
  device_type_id?: string
  firmware_version?: string
  site_name?: string
  site_description?: string
  land_use_type?: string
  latitude?: number
  longitude?: number
  height_above_ground_m?: number
  facing_direction?: string
  attractors?: Array<{ attractorType?: string; attractorLocation?: string; powerW?: number; settings?: string }>
  target?: Record<string, unknown>
  sensor?: Record<string, unknown>
  /** What powered this device (from its photos' device description), over its type's. */
  power_source?: { powerSourceType: string; powerSourceID?: string | null; name?: string | null; model?: string | null } & Record<string, unknown>
}

export type CameraDayRecord = {
  camera_day_id: string
  deployment_id?: string
  device_id?: string
  night_date?: string
}

/** iNaturalist (or other) URLs keyed by normalized morphospecies label. */
export type MorphoLinkRecord = {
  morpho_key: string
  url: string
}

/** The patch chosen as the representative image for a morphospecies. */
export type MorphoCoverRecord = {
  morpho_key: string
  leaf_group_id: string
  patch_id: string
}

export type ClassificationRecord = {
  patch_id: string
  classifier_id: string
  classifier_type: ClassifierType
  classification_type: ClassificationType
  label?: string | null
  taxon?: TaxonRecord | null
  morphospecies?: string | null
  is_error?: boolean
  confidence?: number | null
  classified_at?: number | null
  source_bot_detection_id?: string | null
  /**
   * Species list this ID was made from: the DOI URL (or GBIF download page while the
   * DOI is pending). Bot IDs carry Process's list; human IDs the list picked in Classify.
   */
  species_list?: string | null
  /** For bot IDs: taxa Process left out of the choices (e.g. "light-trap-exclusions@d62bede7"). */
  species_list_exclusions?: string | null
  resolved_from?: string
  pixel_mass_pixels?: number | null
  pixel_mass_mm2?: number | null
  pixel_mass_timestamp?: string | null
  /** How Mothbot Process outlined the insect, e.g. 'birefnet-general-lite' or 'border-colour-mask/v1'. */
  pixel_mass_method?: string | null
  /** When Mothbot Process machine-identified the detection (its raw `timestamp_ID_bot`); bot rows only. */
  machine_identified_at?: string | null
  /**
   * Stable id of this identification. Written on every row Classify appends; older rows
   * have none and get a derived id (see `identificationIdOf`).
   */
  identification_id?: string
  /** The occurrence this identification is about; absent means the patch is its own occurrence. */
  occurrence_id?: string
  /** The person as they typed their name (full name or initials); human rows only. */
  identifier_name?: string | null
  /** For an Agree, or a choice from the history: the identification this one endorses. */
  agreed_with?: string | null
  /** For a `withdrawn` row: the identification it takes back. */
  withdraws?: string | null
}

export type CurrentClassificationRecord = ClassificationRecord & {
  resolved_from?: string
  /** The determination algorithm that picked this row, e.g. `mothbox-default/1`. */
  determination_algorithm?: string
  /** The identification id the determination was taken from. */
  determined_from?: string
}
