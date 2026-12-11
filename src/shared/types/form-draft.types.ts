/**
 * Types for the unfinished-consultation worklist.
 *
 * See `../services/form-draft.db.ts` for why this records the *task* rather than
 * the typed field values.
 */

/**
 * Where a piece of unfinished work stands.
 *
 * - `in-progress` — the workspace is open right now. Written on open so that a tab
 *   crash or a hard refresh still leaves a trace; swept up on the next session.
 * - `parked` — the clinician deliberately stepped away, usually to wait on something
 *   external (labs, imaging, a referral). Carries a `note` saying what for.
 * - `abandoned` — the workspace was closed with unsaved changes and no explicit park.
 */
export type FormDraftStatus = 'in-progress' | 'parked' | 'abandoned';

/** One unfinished consultation, keyed by patient + form + visit. */
export interface FormDraft {
  /** `buildDraftId()` output — one draft per patient/form/visit, so reopening the
      same form for the same visit updates the record instead of stacking duplicates. */
  id: string;

  patientUuid: string;
  /** Denormalised so the worklist renders without a fetch per row. */
  patientName?: string;

  formUuid: string;
  formName: string;
  workspaceTitle: string;

  visitUuid?: string;
  visitTypeUuid?: string;
  /**
   * Set once part of the consultation has been saved server-side. This is what makes
   * resume actually restore data: the form reopens in edit mode and the engine loads
   * the obs back from OpenMRS. Without it, resume reopens a blank form.
   */
  encounterUuid?: string;

  status: FormDraftStatus;
  /** Why it was parked — "Awaiting CBC", "Patient at radiology". Shown in the worklist. */
  note?: string;

  providerUuid?: string;
  providerName?: string;
  locationUuid?: string;
  locationName?: string;

  /** Epoch ms. */
  openedAt: number;
  /** Epoch ms; bumped on every dirty-state change so the worklist can sort by staleness. */
  updatedAt: number;

  /**
   * Reserved, and deliberately unwritten today.
   *
   * `@openmrs/esm-form-entry-app` exposes no callback that emits field values — it only
   * reports *that* the form is dirty via `setHasUnsavedChanges`. If that MFE is ever
   * patched to emit values, write them here and `resumeFormDraft` gains value-level
   * restore with no change to the store or the worklist.
   */
  values?: unknown;
}

/** What a caller must supply to register a draft. */
export type FormDraftInput = Omit<FormDraft, 'id' | 'status' | 'openedAt' | 'updatedAt'>;
