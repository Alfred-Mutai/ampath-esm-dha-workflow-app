import React, { useCallback, useState } from 'react';
import {
  Button,
  InlineLoading,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  Tag,
} from '@carbon/react';
import { Play, TrashCan } from '@carbon/react/icons';
import { formatDatetime, launchWorkspace2, showSnackbar } from '@openmrs/esm-framework';
import { getPatientByUuid } from '../../../admissions/admissions.resource';
import {
  clearFormDraft,
  fetchFormForPatientChart,
  PATIENT_CHART_FORM_WORKSPACE,
  useFormDrafts,
} from '../../services/form-draft.resource';
import { type FormDraft, type FormDraftStatus } from '../../types/form-draft.types';
import styles from './resume-work.component.scss';

/** After this long without a touch, a row is called out as probably stale. */
const STALE_AFTER_MS = 4 * 60 * 60 * 1000;

const statusLabel: Record<FormDraft['status'], { text: string; type: string }> = {
  parked: { text: 'Waiting', type: 'blue' },
  abandoned: { text: 'Unfinished', type: 'gray' },
  'in-progress': { text: 'Open', type: 'green' },
};

/**
 * The unfinished-consultation worklist.
 *
 * Answers "what did I leave half-done, and what was it waiting on?" — the lab round-trip
 * case above all. Resuming reopens the same form for the same visit; where part of the
 * consultation was already saved, the form engine loads those obs back from the server,
 * because the draft carries the `encounterUuid`.
 *
 * Two honesty constraints are deliberately visible in the UI rather than papered over:
 * drafts are local to this browser, and anything typed but never saved is gone. Both are
 * consequences of the form engine exposing no way to read field values — see
 * `shared/services/form-draft.db.ts`.
 */
interface ResumeWorkProps {
  /**
   * Scope the list to one patient — used on the patient chart summary. There the list
   * renders nothing when the patient has no unfinished forms, so it doesn't add an empty
   * card to every chart.
   */
  patientUuid?: string;
  /** Which drafts to list. Defaults to the ones someone needs to come back to. */
  statuses?: Array<FormDraftStatus>;
  /** Render the empty state even when scoped to a patient — for a page whose job is drafts. */
  showWhenEmpty?: boolean;
  /** Heading override, e.g. "Drafts" on the Forms tab. */
  title?: string;
}

const ResumeWork: React.FC<ResumeWorkProps> = ({
  patientUuid,
  statuses,
  showWhenEmpty = false,
  title = 'Unfinished forms',
}) => {
  const { drafts: allDrafts, isLoading } = useFormDrafts(statuses);
  const drafts = patientUuid ? allDrafts.filter((draft) => draft.patientUuid === patientUuid) : allDrafts;
  const [busyId, setBusyId] = useState<string | null>(null);

  const handleResume = useCallback(async (draft: FormDraft) => {
    setBusyId(draft.id);
    try {
      if (patientUuid) {
        // Inside the patient chart, reopen through the chart's own form workspace so it
        // joins the chart's workspace group instead of displacing it. That workspace takes
        // the full form object and reads patient and visit from the chart itself.
        const form = await fetchFormForPatientChart(draft.formUuid);
        await launchWorkspace2(PATIENT_CHART_FORM_WORKSPACE, { form, encounterUuid: draft.encounterUuid });
        return;
      }

      const patient = await getPatientByUuid(draft.patientUuid);
      await launchWorkspace2(
        'admissions-form-entry',
        {
          workspaceTitle: draft.workspaceTitle,
          formUuid: draft.formUuid,
          patientUuid: draft.patientUuid,
          visitUuid: draft.visitUuid,
          visitTypeUuid: draft.visitTypeUuid,
          // The whole point of the record: reopen in edit mode so the saved pages come back.
          encounterUuid: draft.encounterUuid,
        },
        { patient, patientUuid: draft.patientUuid },
      );
    } catch (error) {
      showSnackbar({
        kind: 'error',
        title: 'Could not resume',
        subtitle: error instanceof Error ? error.message : 'The form could not be reopened.',
      });
    } finally {
      setBusyId(null);
    }
  }, [patientUuid]);

  const handleDiscard = useCallback(async (draft: FormDraft) => {
    await clearFormDraft(draft.id);
    showSnackbar({ kind: 'success', title: 'Removed from your unfinished work' });
  }, []);

  if (isLoading) {
    return patientUuid && !showWhenEmpty ? null : <InlineLoading description="Loading unfinished work..." />;
  }

  if (patientUuid && !showWhenEmpty && drafts.length === 0) {
    return null;
  }

  return (
    <div className={styles.container}>
      <h4 className={styles.heading}>{title}</h4>
      <p className={styles.caption}>
        Saved on this computer only — colleagues and your other devices won&apos;t see these. Anything typed but never
        saved is not kept; resuming reopens the form with whatever was saved to the record.
      </p>

      {drafts.length === 0 ? (
        <div className={styles.empty}>Nothing unfinished. Forms you leave part-way will appear here.</div>
      ) : (
        <Table size="sm" useZebraStyles aria-label={title}>
          <TableHead>
            <TableRow>
              {patientUuid ? null : <TableHeader>Patient</TableHeader>}
              <TableHeader>Form</TableHeader>
              <TableHeader>Status</TableHeader>
              <TableHeader>Last worked on</TableHeader>
              <TableHeader />
            </TableRow>
          </TableHead>
          <TableBody>
            {drafts.map((draft) => {
              const isStale = Date.now() - draft.updatedAt > STALE_AFTER_MS;
              const status = statusLabel[draft.status];
              return (
                <TableRow key={draft.id}>
                  {patientUuid ? null : <TableCell>{draft.patientName || draft.patientUuid}</TableCell>}
                  <TableCell>
                    {draft.formName}
                    {draft.note ? <span className={styles.note}>{draft.note}</span> : null}
                  </TableCell>
                  <TableCell>
                    <Tag type={status.type as never} size="sm">
                      {status.text}
                    </Tag>
                  </TableCell>
                  <TableCell className={isStale ? styles.stale : undefined}>
                    {formatDatetime(new Date(draft.updatedAt), { mode: 'wide' })}
                  </TableCell>
                  <TableCell>
                    <div className={styles.actions}>
                      <Button
                        kind="ghost"
                        size="sm"
                        renderIcon={Play}
                        disabled={busyId === draft.id}
                        onClick={() => handleResume(draft)}
                      >
                        {busyId === draft.id ? 'Opening...' : 'Resume'}
                      </Button>
                      <Button
                        kind="ghost"
                        size="sm"
                        hasIconOnly
                        iconDescription="Discard"
                        renderIcon={TrashCan}
                        onClick={() => handleDiscard(draft)}
                      />
                    </div>
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      )}
    </div>
  );
};

export default ResumeWork;
