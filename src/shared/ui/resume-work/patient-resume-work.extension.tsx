import React from 'react';
import ResumeWork from './resume-work.component';

/**
 * The unfinished-forms list on the patient chart summary, scoped to the open patient.
 *
 * A separate entry point rather than the worklist itself, so the consultation dashboard's
 * copy can never be narrowed by whatever state that slot happens to pass.
 */
const PatientResumeWork: React.FC<{ patientUuid: string }> = ({ patientUuid }) => {
  if (!patientUuid) {
    return null;
  }
  return <ResumeWork patientUuid={patientUuid} />;
};

export default PatientResumeWork;
