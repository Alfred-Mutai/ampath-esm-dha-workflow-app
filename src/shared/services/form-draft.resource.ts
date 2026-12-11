import useSWR, { mutate as globalMutate } from 'swr';
import { openmrsFetch, restBaseUrl } from '@openmrs/esm-framework';
import { buildDraftId, getFormDraftDb } from './form-draft.db';
import { type FormDraft, type FormDraftInput, type FormDraftStatus } from '../types/form-draft.types';

/** SWR key for the worklist. Exported so callers can invalidate it directly. */
export const FORM_DRAFTS_KEY = 'form-drafts';

/**
 * How long an untouched draft survives.
 *
 * Long enough to cover a shift and an overnight ward round, short enough that a
 * worklist doesn't fill with consultations nobody is coming back to. A draft older
 * than this is almost certainly stale against the patient's record anyway.
 */
export const FORM_DRAFT_TTL_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Re-read the worklist wherever it is rendered.
 *
 * Matches by prefix rather than by exact key: `useFormDrafts` encodes its status filter
 * into the key, so several differently-filtered lists can be mounted at once and all of
 * them need to see a write.
 */
export function mutateFormDrafts(): void {
  void globalMutate((key) => typeof key === 'string' && key.startsWith(FORM_DRAFTS_KEY));
}

/**
 * Record a consultation as started.
 *
 * Called when the form workspace opens, before anything is typed, so that a crashed tab
 * still leaves a trace. Reopening the same form for the same visit updates the existing
 * row — `openedAt` and any `note` from an earlier park are preserved, because the work
 * is a continuation, not a new task.
 */
export async function openFormDraft(input: FormDraftInput): Promise<void> {
  const database = getFormDraftDb();
  if (!database) {
    return;
  }
  const id = buildDraftId(input.patientUuid, input.formUuid, input.visitUuid);
  const now = Date.now();
  try {
    const existing = await database.drafts.get(id);
    await database.drafts.put({
      ...existing,
      ...input,
      // A park note survives reopening: the clinician is coming back to exactly the
      // thing they parked, and clearing it would lose why.
      note: input.note ?? existing?.note,
      id,
      status: 'in-progress',
      openedAt: existing?.openedAt ?? now,
      updatedAt: now,
    });
    mutateFormDrafts();
  } catch (error) {
    console.error('Could not record form draft', error);
  }
}

/** Patch a draft in place. No-op if it has already been cleared. */
export async function patchFormDraft(id: string, patch: Partial<FormDraft>): Promise<void> {
  const database = getFormDraftDb();
  if (!database) {
    return;
  }
  try {
    const existing = await database.drafts.get(id);
    if (!existing) {
      return;
    }
    await database.drafts.put({ ...existing, ...patch, id, updatedAt: Date.now() });
    mutateFormDrafts();
  } catch (error) {
    console.error('Could not update form draft', error);
  }
}

/**
 * Park a consultation: deliberately on hold, with a reason, until someone comes back.
 *
 * Takes the id rather than the draft so it can be called from the `form-widget-slot`
 * extension, which knows the patient/form/visit but never holds a draft object.
 */
export async function parkFormDraft(id: string, note: string): Promise<void> {
  await patchFormDraft(id, { status: 'parked', note });
}

/**
 * Settle a draft when its workspace closes.
 *
 * Reads the row back before deciding, rather than trusting in-memory state, because two
 * things can write it: the workspace hosting the form, and the park control living in the
 * `form-widget-slot` extension. If the extension parked the consultation a moment ago, the
 * host's own cleanup must not overwrite that with `abandoned` — which is exactly what an
 * in-memory flag would do, since the host never sees the extension's click.
 */
export async function finishFormDraft(id: string, { saved, dirty }: { saved: boolean; dirty: boolean }): Promise<void> {
  const database = getFormDraftDb();
  if (!database) {
    return;
  }
  try {
    const existing = await database.drafts.get(id);
    if (!existing || existing.status === 'parked') {
      return;
    }
    if (saved || !dirty) {
      await clearFormDraft(id);
    } else {
      await patchFormDraft(id, { status: 'abandoned' });
    }
  } catch (error) {
    console.error('Could not settle form draft', error);
  }
}

/**
 * Slack for clock skew between this browser and the server: encounter audit times are
 * server time, while the workspace's open time is ours.
 */
const CLOCK_SKEW_MS = 5 * 60 * 1000;

const ENCOUNTER_AUDIT_REP = 'custom:(uuid,form:(uuid),auditInfo:(dateCreated,dateChanged))';

interface AuditedEncounter {
  uuid: string;
  form?: { uuid: string } | null;
  auditInfo?: { dateCreated?: string; dateChanged?: string | null };
}

interface SaveCheck {
  patientUuid: string;
  formUuid: string;
  visitUuid?: string;
  encounterUuid?: string;
  /** Epoch ms when this workspace opened. */
  since: number;
}

function touchedSince(encounter: AuditedEncounter | undefined, threshold: number): boolean {
  const { dateCreated, dateChanged } = encounter?.auditInfo ?? {};
  const latest = Math.max(Date.parse(dateCreated ?? '') || 0, Date.parse(dateChanged ?? '') || 0);
  return latest >= threshold;
}

/**
 * Ask the server whether this form was saved while the workspace was open.
 *
 * The patient chart never hands us `handlePostResponse`, so this is the only way to tell
 * a finished form from an unfinished one there. Any failure answers "not saved": keeping
 * a draft the clinician can discard is cheaper than losing one they needed.
 */
async function wasFormSavedSince({ patientUuid, formUuid, visitUuid, encounterUuid, since }: SaveCheck) {
  const threshold = since - CLOCK_SKEW_MS;
  try {
    if (encounterUuid) {
      const { data } = await openmrsFetch<AuditedEncounter>(
        `${restBaseUrl}/encounter/${encounterUuid}?v=${ENCOUNTER_AUDIT_REP}`,
      );
      return touchedSince(data, threshold);
    }

    let encounters: Array<AuditedEncounter> = [];
    if (visitUuid) {
      const { data } = await openmrsFetch<{ encounters?: Array<AuditedEncounter> }>(
        `${restBaseUrl}/visit/${visitUuid}?v=custom:(encounters:${ENCOUNTER_AUDIT_REP.replace('custom:', '')})`,
      );
      encounters = data?.encounters ?? [];
    } else {
      // No visit to scope by: look at encounters dated from the day before opening. A
      // back-dated retrospective entry is missed here and stays on the list — the safe side.
      const fromdate = new Date(since - 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
      const { data } = await openmrsFetch<{ results?: Array<AuditedEncounter> }>(
        `${restBaseUrl}/encounter?patient=${patientUuid}&fromdate=${fromdate}&v=${ENCOUNTER_AUDIT_REP}`,
      );
      encounters = data?.results ?? [];
    }

    return encounters.some((encounter) => encounter.form?.uuid === formUuid && touchedSince(encounter, threshold));
  } catch (error) {
    console.error('Could not check whether the form was saved', error);
    return false;
  }
}

/**
 * Settle a draft whose host never reports dirty state or saves — the patient chart.
 *
 * Without those signals every close looks the same, so the server decides: if an
 * encounter for this form was written since the workspace opened, the work is done and
 * the draft is cleared; otherwise it is kept as `abandoned` so it shows on the worklist.
 * A parked draft is left alone, as in `finishFormDraft`.
 */
export async function settleUntrackedFormDraft(id: string, check: SaveCheck): Promise<void> {
  const database = getFormDraftDb();
  if (!database) {
    return;
  }
  try {
    const existing = await database.drafts.get(id);
    if (!existing || existing.status === 'parked') {
      return;
    }
    if (await wasFormSavedSince(check)) {
      await clearFormDraft(id);
    } else {
      await patchFormDraft(id, { status: 'abandoned' });
    }
  } catch (error) {
    console.error('Could not settle form draft', error);
  }
}

/** Drop a draft — the work is finished, or the clinician discarded it deliberately. */
export async function clearFormDraft(id: string): Promise<void> {
  const database = getFormDraftDb();
  if (!database) {
    return;
  }
  try {
    await database.drafts.delete(id);
    mutateFormDrafts();
  } catch (error) {
    console.error('Could not clear form draft', error);
  }
}

/**
 * Delete drafts nobody has touched inside the TTL.
 *
 * Runs opportunistically whenever a form workspace opens rather than on a timer, so the
 * sweep costs nothing in sessions that never touch a form.
 */
export async function purgeExpiredFormDrafts(ttlMs = FORM_DRAFT_TTL_MS): Promise<void> {
  const database = getFormDraftDb();
  if (!database) {
    return;
  }
  try {
    const cutoff = Date.now() - ttlMs;
    const expired = await database.drafts.where('updatedAt').below(cutoff).primaryKeys();
    if (expired.length) {
      await database.drafts.bulkDelete(expired);
      mutateFormDrafts();
    }
  } catch (error) {
    console.error('Could not purge expired form drafts', error);
  }
}

/** Read the worklist, most recently touched first. */
export async function listFormDrafts(statuses?: FormDraftStatus[]): Promise<FormDraft[]> {
  const database = getFormDraftDb();
  if (!database) {
    return [];
  }
  try {
    const all = await database.drafts.orderBy('updatedAt').reverse().toArray();
    return statuses?.length ? all.filter((draft) => statuses.includes(draft.status)) : all;
  } catch (error) {
    console.error('Could not read form drafts', error);
    return [];
  }
}

/**
 * The unfinished-work list for the current browser.
 *
 * Defaults to work that is genuinely waiting to be picked back up. `in-progress` is
 * excluded by default because the common case is the workspace being open in this very
 * tab — showing it would invite a clinician to "resume" the form they are already in.
 * A row left `in-progress` by a crash resurfaces as soon as it is reopened and closed
 * normally, and expires with the TTL regardless.
 */
/** The display name of a form, for labelling drafts opened outside our own workspace. */
export function useFormName(formUuid?: string) {
  const { data, error, isLoading } = useSWR<{ data: { display?: string; name?: string } }>(
    formUuid ? `${restBaseUrl}/form/${formUuid}?v=custom:(display,name)` : null,
    openmrsFetch,
  );
  return {
    formName: data?.data?.display || data?.data?.name || 'Clinical form',
    // A failed lookup still counts as done: the draft is worth more than its label.
    isLoading: Boolean(formUuid) && isLoading && !error,
  };
}

/**
 * The patient chart's own form workspace, registered by `@openmrs/esm-patient-forms-app`.
 * Its props are `{ form, encounterUuid }`; patient and visit come from the chart's group.
 */
export const PATIENT_CHART_FORM_WORKSPACE = 'patient-form-entry-workspace';

/** The representation the forms app loads forms with — it reads `resources` to pick an engine. */
const PATIENT_CHART_FORM_REP =
  'custom:(uuid,name,display,encounterType:(uuid,name,viewPrivilege,editPrivilege),version,published,retired,resources:(uuid,name,dataType,valueReference))';

export async function fetchFormForPatientChart(formUuid: string) {
  const { data } = await openmrsFetch(`${restBaseUrl}/form/${formUuid}?v=${PATIENT_CHART_FORM_REP}`);
  return data;
}

export function useFormDrafts(statuses: FormDraftStatus[] = ['parked', 'abandoned']) {
  const { data, error, isLoading, mutate } = useSWR([FORM_DRAFTS_KEY, ...statuses].join(':'), () =>
    listFormDrafts(statuses),
  );

  return {
    drafts: data ?? [],
    error,
    isLoading,
    mutate,
  };
}
