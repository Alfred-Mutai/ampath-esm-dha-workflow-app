import { useCallback, useEffect, useMemo, useRef } from 'react';
import { useSession } from '@openmrs/esm-framework';
import { buildDraftId } from '../shared/services/form-draft.db';
import {
  finishFormDraft,
  openFormDraft,
  parkFormDraft,
  patchFormDraft,
  purgeExpiredFormDrafts,
  settleUntrackedFormDraft,
} from '../shared/services/form-draft.resource';

interface UseFormDraftArgs {
  patientUuid: string;
  patientName?: string;
  formUuid: string;
  formName: string;
  workspaceTitle: string;
  visitUuid?: string;
  visitTypeUuid?: string;
  encounterUuid?: string;
  /**
   * Set false where something else already owns this draft. The `form-widget-slot`
   * extension passes false inside our own form workspace, which tracks the draft with
   * the callback access the extension doesn't have — otherwise both would register the
   * same row and race each other's cleanup.
   */
  enabled?: boolean;
  /**
   * Set where the host never reports dirty state or saves — the patient chart. On close
   * the server is asked whether this form was saved, and the draft is kept unless it was.
   */
  detectSaveFromServer?: boolean;
}

/**
 * Keeps the unfinished-work record in step with a form workspace's lifetime.
 *
 * The workspace tells us three things and no more: that it opened, that the form went
 * dirty, and that an encounter was saved. That is enough to answer "what did I leave
 * half-done?" — which is the question the worklist exists to answer. It is not enough to
 * restore what was typed; see `form-draft.db.ts` for why, and what would change that.
 *
 * Returns wrappers to put in the extension's state object in place of the raw callbacks.
 */
export function useFormDraft({
  patientUuid,
  patientName,
  formUuid,
  formName,
  workspaceTitle,
  visitUuid,
  visitTypeUuid,
  encounterUuid,
  enabled = true,
  detectSaveFromServer = false,
}: UseFormDraftArgs) {
  const session = useSession();
  const draftId = useMemo(
    () => buildDraftId(patientUuid, formUuid, visitUuid),
    [patientUuid, formUuid, visitUuid],
  );

  // Refs, not state: the unmount cleanup has to read the *latest* values, and re-running
  // the effect on every keystroke-driven dirty change would churn the database.
  const isDirtyRef = useRef(false);
  /**
   * How the workspace ended, which decides what the unmount cleanup does with the row.
   * `parked` has to be distinguishable from `saved`: a clinician can save the pages they
   * have *and* park for labs, and that must leave the draft standing, not clear it.
   */
  const outcomeRef = useRef<'none' | 'saved' | 'parked'>('none');

  useEffect(() => {
    if (!enabled) {
      return;
    }
    isDirtyRef.current = false;
    outcomeRef.current = 'none';
    const openedAt = Date.now();

    void purgeExpiredFormDrafts();
    void openFormDraft({
      patientUuid,
      patientName,
      formUuid,
      formName,
      workspaceTitle,
      visitUuid,
      visitTypeUuid,
      encounterUuid,
      providerUuid: session?.currentProvider?.uuid,
      providerName: session?.user?.person?.display,
      locationUuid: session?.sessionLocation?.uuid,
      locationName: session?.sessionLocation?.display,
    });

    // `finishFormDraft` re-reads the row and leaves a parked one alone, so a park done
    // through the extension survives this cleanup even though we never saw the click.
    return () => {
      if (detectSaveFromServer) {
        void settleUntrackedFormDraft(draftId, { patientUuid, formUuid, visitUuid, encounterUuid, since: openedAt });
        return;
      }
      void finishFormDraft(draftId, { saved: outcomeRef.current === 'saved', dirty: isDirtyRef.current });
    };
    // `session` is deliberately read at open time only — a session refresh mid-form
    // should not re-register the draft.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, detectSaveFromServer, draftId, patientUuid, patientName, formUuid, formName, workspaceTitle, visitUuid, visitTypeUuid, encounterUuid]);

  /**
   * Wrap the workspace's `setHasUnsavedChanges` so dirty transitions also bump the
   * draft's timestamp — that is what makes the worklist sort by genuine staleness rather
   * than by when each form happened to be opened.
   */
  const trackUnsavedChanges = useCallback(
    (setHasUnsavedChanges: (dirty: boolean) => void) => (dirty: boolean) => {
      if (dirty !== isDirtyRef.current) {
        isDirtyRef.current = dirty;
        void patchFormDraft(draftId, { status: 'in-progress' });
      }
      setHasUnsavedChanges(dirty);
    },
    [draftId],
  );

  /**
   * Wrap the caller's `handlePostResponse`.
   *
   * A save is the one moment the clinical data becomes durable, so it is also the moment
   * to record the `encounterUuid`. If the consultation is complete the draft is cleared
   * on unmount; if the clinician saves part of it and parks, resume reopens that
   * encounter in edit mode with the obs loaded back from the server.
   */
  const trackSave = useCallback(
    (handlePostResponse?: (encounter: unknown) => void) => (encounter: any) => {
      // A park already recorded on this workspace outranks the save: the clinician saved
      // what they had *in order* to park, and the row must survive the close.
      if (outcomeRef.current !== 'parked') {
        outcomeRef.current = 'saved';
      }
      isDirtyRef.current = false;
      const savedUuid = encounter?.uuid ?? encounter?.encounter?.uuid;
      if (savedUuid) {
        void patchFormDraft(draftId, { encounterUuid: savedUuid });
      }
      handlePostResponse?.(encounter);
    },
    [draftId],
  );

  /**
   * Park the consultation — the clinician is waiting on something external and intends
   * to come back. Unlike `abandoned`, this is a deliberate act and carries a reason.
   */
  const parkDraft = useCallback(
    (note: string) => {
      outcomeRef.current = 'parked';
      return parkFormDraft(draftId, note);
    },
    [draftId],
  );

  return { draftId, trackUnsavedChanges, trackSave, parkDraft };
}
