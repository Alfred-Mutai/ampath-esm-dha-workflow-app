import React, { useCallback, useEffect, useMemo } from 'react';
import { showSnackbar, useConfig } from '@openmrs/esm-framework';
import { type ConfigObject } from '../../../config-schema';
import { ensureClinicalContext } from '../../../clinical-encounter/clinical-context';
import { useFormDraft } from '../../../hooks/useFormDraft';
import { useFormName } from '../../services/form-draft.resource';
import ParkConsultation from './park-consultation.component';

/**
 * The slice of `form-widget-slot` state this extension needs.
 *
 * Both hosts build this object: our own `form-entry-workspace.tsx`, and
 * `@openmrs/esm-patient-forms-app`'s clinical-form workspace. Everything is optional
 * because the extension has to survive a host that renders the slot with less than we
 * expect — it renders nothing rather than breaking the form.
 */
interface FormWidgetSlotState {
  patientUuid?: string;
  patient?: { name?: Array<{ text?: string }> };
  formUuid?: string;
  visitUuid?: string;
  visitTypeUuid?: string;
  encounterUuid?: string;
  closeWorkspace?: (options?: { discardUnsavedChanges?: boolean }) => unknown;
  /**
   * Set by a host that already tracks the draft itself, with the callback access this
   * extension cannot have. Our own workspace sets it; the patient chart does not.
   */
  draftTrackedByHost?: boolean;
  /** Our workspace can tell us; the patient chart cannot, so treat unknown as dirty. */
  hasUnsavedChanges?: boolean;
}

/**
 * Park-and-resume, wherever an AMPATH form is rendered.
 *
 * This rides `form-widget-slot` — the slot both form workspaces use to mount the Angular
 * form engine — so one registration covers the patient chart's clinical forms and our own
 * admissions forms. Registered at `order: 0` it renders above the engine, reading as a
 * header bar.
 *
 * What it can do depends on the host. Inside our workspace the host owns the draft and
 * this only contributes the button, because the host can wrap `setHasUnsavedChanges` and
 * `handlePostResponse` and so gets dirty-tracking and the saved `encounterUuid` too. In
 * the patient chart nothing wraps those callbacks — the forms app put its own in the slot
 * state before we ever saw it — so the draft is registered on open and, on close, the
 * server is asked whether the form was saved. If it wasn't, the draft stays on the list.
 */
const FormDraftExtension: React.FC<FormWidgetSlotState> = (props) => {
  // The framework spreads the slot's `state` into the extension's props; it never arrives
  // as a `state` prop.
  const {
    patientUuid,
    patient,
    formUuid,
    visitUuid,
    visitTypeUuid,
    encounterUuid,
    closeWorkspace,
    draftTrackedByHost,
    hasUnsavedChanges,
  } = props;

  const patientName = patient?.name?.[0]?.text;
  const { clinicalEncounter } = useConfig<ConfigObject>();

  // Forms opened from the Clinical forms panel bypass our Forms tab, which is where the
  // clinical context is normally loaded. Start the load here so the show/hide rules get it
  // too — best effort: the engine fetches the form schema first, which usually takes
  // longer, but a very fast load can still build the form before this lands.
  useEffect(() => {
    if (patientUuid && clinicalEncounter) {
      void ensureClinicalContext(patientUuid, clinicalEncounter, { excludeEncounterUuid: encounterUuid || undefined });
    }
  }, [patientUuid, encounterUuid, clinicalEncounter]);
  const isUsable = Boolean(patientUuid && formUuid);
  const { formName, isLoading: isFormNameLoading } = useFormName(formUuid);

  const { parkDraft } = useFormDraft({
    patientUuid: patientUuid ?? '',
    patientName,
    formUuid: formUuid ?? '',
    formName,
    workspaceTitle: formName,
    visitUuid,
    visitTypeUuid,
    encounterUuid,
    // Register the draft only where nothing else is doing it, so the host and this
    // extension never write the same row twice. Wait for the form name so the draft is
    // registered once, not re-registered (and settled in between) when the name arrives.
    enabled: isUsable && !draftTrackedByHost && !isFormNameLoading,
    detectSaveFromServer: true,
  });

  const handlePark = useCallback(
    async (note: string) => {
      await parkDraft(note);
      showSnackbar({
        kind: 'success',
        title: 'Form parked',
        subtitle: `${note}. Find it under unfinished forms.`,
      });
      // `discardUnsavedChanges` is honoured by our workspace. The patient chart's
      // `closeWorkspace` ignores its arguments, so there it may still raise the generic
      // unsaved-changes prompt — the park is already recorded either way, so cancelling
      // that prompt just leaves the form open with the work safely on the list.
      closeWorkspace?.({ discardUnsavedChanges: true });
    },
    [parkDraft, closeWorkspace],
  );

  // Unknown means the patient chart, which never tells us — warn rather than reassure.
  const isDirty = useMemo(() => hasUnsavedChanges ?? true, [hasUnsavedChanges]);

  if (!isUsable || !closeWorkspace) {
    return null;
  }

  return <ParkConsultation onPark={handlePark} hasUnsavedChanges={isDirty} />;
};

export default FormDraftExtension;
