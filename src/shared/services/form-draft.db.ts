import Dexie, { type Table } from 'dexie';
import { type FormDraft } from '../types/form-draft.types';

/**
 * Local store for unfinished consultations.
 *
 * ## Why this records the task, not the form
 *
 * The obvious design is "serialise the half-filled form and rehydrate it on resume".
 * That isn't available to us: `@openmrs/esm-form-entry-app` (the Angular ngx-formentry
 * wrapper behind the `form-widget-slot` extension) reads `formUuid`, `patientUuid`,
 * `visitUuid`, `encounterUuid`, `closeWorkspace`, `setHasUnsavedChanges`,
 * `promptBeforeClosing` and `handlePostResponse` — and exposes nothing that emits the
 * current field values. React is told *that* the form is dirty, never what is in it.
 *
 * So the durable copy of the clinical data has to be an encounter on the server: save
 * the pages you can, and this store remembers the `encounterUuid` so resume reopens the
 * form in edit mode with those obs loaded back from OpenMRS. What lives here is the
 * worklist entry — who, which form, which visit, since when, and what it is waiting on.
 *
 * ## Why IndexedDB and what that costs
 *
 * Drafts are per-browser-profile. They do not follow the clinician to another machine
 * and they are not visible to a colleague picking up the patient. That is acceptable for
 * a crash net and for "I'll be back after the labs" on the same workstation; it is not a
 * handover mechanism. A shared worklist needs server-side storage.
 *
 * This is a separate database from `@openmrs/esm-offline`'s, on purpose: that one is tied
 * to offline mode being activated and to the framework's sync queue, and drafts should
 * work whether or not the SPA is running offline-capable.
 */
class FormDraftDb extends Dexie {
  drafts!: Table<FormDraft, string>;

  constructor() {
    super('ampath-dha-workflow-form-drafts');
    // Indexes: lookup by id, filter the worklist by status, sort by staleness, and
    // sweep per patient when a consultation is finished elsewhere.
    this.version(1).stores({
      drafts: 'id, patientUuid, formUuid, visitUuid, status, updatedAt',
    });
  }
}

let db: FormDraftDb | null = null;

/**
 * The draft database, created on first use.
 *
 * Lazy because IndexedDB is unavailable in some contexts this bundle still gets loaded
 * in — jsdom under Jest, and private-mode browsers that refuse to open a database.
 * Callers get `null` there and the feature degrades to "no drafts" rather than throwing
 * inside a workspace the clinician is trying to use.
 */
export function getFormDraftDb(): FormDraftDb | null {
  if (db) {
    return db;
  }
  if (typeof indexedDB === 'undefined') {
    return null;
  }
  try {
    db = new FormDraftDb();
    return db;
  } catch (error) {
    console.error('Form drafts unavailable — could not open IndexedDB', error);
    return null;
  }
}

/**
 * Identity of a draft: one per patient, form and visit.
 *
 * Visit is part of the key so that the same form filled at a later visit is a new piece
 * of work rather than an overwrite. Consultations started outside a visit collapse onto
 * a single `no-visit` slot, which is the behaviour you want — there is no second
 * dimension to tell two of them apart.
 */
export function buildDraftId(patientUuid: string, formUuid: string, visitUuid?: string): string {
  return `${patientUuid}|${formUuid}|${visitUuid || 'no-visit'}`;
}
