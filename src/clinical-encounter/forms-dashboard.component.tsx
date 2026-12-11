import React, { useCallback, useEffect, useState } from 'react';
import useSWR from 'swr';
import { Button, InlineLoading, InlineNotification, Tag } from '@carbon/react';
import { Document } from '@carbon/react/icons';
import { age, launchWorkspace2, openmrsFetch, restBaseUrl, showSnackbar, useConfig, usePatient } from '@openmrs/esm-framework';
import { type ConfigObject } from '../config-schema';
import {
  fetchFormForPatientChart,
  PATIENT_CHART_FORM_WORKSPACE,
  useFormDrafts,
} from '../shared/services/form-draft.resource';
import ResumeWork from '../shared/ui/resume-work/resume-work.component';
import { ensureClinicalContext, type ClinicalContextState } from './clinical-context';
import styles from './forms-dashboard.scss';

interface FormSummary {
  uuid: string;
  display: string;
  published?: boolean;
  retired?: boolean;
  encounterType?: { uuid: string } | null;
}

/** The configured Clinical Encounter form, or the first published one of its encounter type. */
function useClinicalEncounterForm(formUuid: string, encounterTypeUuid: string) {
  const { data, error, isLoading } = useSWR(
    ['clinical-encounter-form', formUuid, encounterTypeUuid],
    async () => {
      const rep = 'custom:(uuid,display,published,retired,encounterType:(uuid))';
      if (formUuid) {
        const { data } = await openmrsFetch<FormSummary>(`${restBaseUrl}/form/${formUuid}?v=${rep}`);
        return data;
      }
      const { data } = await openmrsFetch<{ results: Array<FormSummary> }>(`${restBaseUrl}/form?v=${rep}`);
      return (
        data?.results?.find(
          (form) => form.published && !form.retired && form.encounterType?.uuid === encounterTypeUuid,
        ) ?? null
      );
    },
  );
  return { form: data ?? null, error, isLoading };
}

/**
 * The patient chart's Forms tab, focused on the Clinical Encounter form.
 *
 * Opening the form from here loads the clinical context (HIV status, initial vs return)
 * first, so the form's show/hide rules see the right values from the first render — see
 * `clinical-context.ts`. Drafts for this patient sit underneath.
 */
const FormsDashboard: React.FC<{ patientUuid: string }> = ({ patientUuid }) => {
  const { clinicalEncounter } = useConfig<ConfigObject>();
  const { patient } = usePatient(patientUuid);
  const { form, error: formError, isLoading: isFormLoading } = useClinicalEncounterForm(
    clinicalEncounter.formUuid,
    clinicalEncounter.encounterTypeUuid,
  );
  const { drafts } = useFormDrafts(['in-progress', 'parked', 'abandoned']);
  const [context, setContext] = useState<ClinicalContextState | null>(null);
  const [isOpening, setIsOpening] = useState(false);

  // An unfinished Clinical Encounter for this patient is resumed rather than started afresh,
  // so a partly-saved encounter reopens in edit mode.
  const existingDraft = form
    ? drafts.find((draft) => draft.patientUuid === patientUuid && draft.formUuid === form.uuid)
    : undefined;

  useEffect(() => {
    if (!patientUuid) {
      return;
    }
    let active = true;
    ensureClinicalContext(patientUuid, clinicalEncounter, {
      excludeEncounterUuid: existingDraft?.encounterUuid,
    }).then((loaded) => active && setContext(loaded));
    return () => {
      active = false;
    };
  }, [patientUuid, clinicalEncounter, existingDraft?.encounterUuid]);

  const handleOpen = useCallback(async () => {
    if (!form) {
      return;
    }
    setIsOpening(true);
    try {
      // Wait for the context: the engine evaluates hide rules as it builds the form.
      setContext(
        await ensureClinicalContext(patientUuid, clinicalEncounter, {
          excludeEncounterUuid: existingDraft?.encounterUuid,
        }),
      );
      const fullForm = await fetchFormForPatientChart(form.uuid);
      await launchWorkspace2(PATIENT_CHART_FORM_WORKSPACE, {
        form: fullForm,
        encounterUuid: existingDraft?.encounterUuid,
      });
    } catch (error) {
      showSnackbar({
        kind: 'error',
        title: 'Could not open the Clinical Encounter form',
        subtitle: error instanceof Error ? error.message : undefined,
      });
    } finally {
      setIsOpening(false);
    }
  }, [form, patientUuid, clinicalEncounter, existingDraft?.encounterUuid]);

  const isContextReady = context?.status === 'ready' && context.patientUuid === patientUuid;

  return (
    <div className={styles.container}>
      <section className={styles.card}>
        <div className={styles.cardHeader}>
          <div>
            <h4 className={styles.heading}>{form?.display ?? 'Clinical Encounter'}</h4>
            <p className={styles.caption}>Questions are shown for this client's age, HIV status and visit type.</p>
          </div>
          <Button
            kind="primary"
            size="md"
            renderIcon={Document}
            disabled={!form || isOpening}
            onClick={handleOpen}
          >
            {isOpening ? 'Opening...' : existingDraft ? 'Resume form' : 'Open form'}
          </Button>
        </div>

        <div className={styles.context}>
          {patient?.birthDate ? <Tag type="gray">Age {age(patient.birthDate)}</Tag> : null}
          {!context || context.status === 'loading' ? (
            <InlineLoading description="Checking HIV status and visit history..." />
          ) : null}
          {isContextReady ? (
            <>
              <Tag type={!context.hivStatusKnown ? 'gray' : context.isHivPositive ? 'red' : 'green'}>
                {!context.hivStatusKnown
                  ? 'HIV status not configured'
                  : context.isHivPositive
                    ? 'HIV positive'
                    : 'HIV positive not on record'}
              </Tag>
              <Tag type="blue">{context.isInitialVisit ? 'Initial visit' : 'Return visit'}</Tag>
            </>
          ) : null}
          {context?.status === 'error' ? <Tag type="red">Could not load clinical context</Tag> : null}
        </div>

        {isFormLoading ? <InlineLoading description="Finding the Clinical Encounter form..." /> : null}
        {!isFormLoading && !form ? (
          <InlineNotification
            lowContrast
            hideCloseButton
            kind={formError ? 'error' : 'warning'}
            title="Clinical Encounter form not found"
            subtitle="Set clinicalEncounter.formUuid in this app's configuration."
          />
        ) : null}
      </section>

      <ResumeWork
        patientUuid={patientUuid}
        statuses={['in-progress', 'parked', 'abandoned']}
        showWhenEmpty
        title="Drafts"
      />
    </div>
  );
};

export default FormsDashboard;
