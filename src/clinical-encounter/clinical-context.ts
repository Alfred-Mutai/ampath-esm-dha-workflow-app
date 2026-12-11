import { openmrsFetch, restBaseUrl } from '@openmrs/esm-framework';

/**
 * Clinical context for the Clinical Encounter form's show/hide rules.
 *
 * The form engine (`@openmrs/esm-form-entry-app`) evaluates each question's
 * `hide.hideWhenExpression` against its registered data sources. Age is already there as
 * `patient.age`; HIV status and initial-vs-return are not, so this module supplies them as
 * a custom data source named `clinicalContext`, wired up in the form-entry-app config:
 *
 *   "@openmrs/esm-form-entry-app": {
 *     "customDataSources": [{
 *       "name": "clinicalContext",
 *       "moduleName": "@ampath/esm-dha-workflow-app",
 *       "moduleExport": "clinicalContext"
 *     }]
 *   }
 *
 * Expressions run synchronously, and the engine caches the exported object for the life of
 * the page, so the export is one live object whose getters read the current patient's
 * state. That state must be loaded *before* the form is built — the Forms tab does this
 * before opening the form. Until it is loaded, `ready` is false; write expressions as
 * `clinicalContext.ready && ...` so an unknown context shows every question rather than
 * hiding ones the clinician needs.
 */

export interface ClinicalContextConfig {
  /** Encounter type of the Clinical Encounter form; a prior one makes this a return visit. */
  encounterTypeUuid: string;
  /** Active enrollment in any of these programs means HIV positive. */
  hivProgramUuids: Array<string>;
  /** HIV test result / status concepts to look at on the patient's obs. */
  hivStatusConceptUuids: Array<string>;
  /** Coded answers to those concepts that mean positive. */
  hivPositiveAnswerUuids: Array<string>;
}

export interface ClinicalContextState {
  patientUuid: string | null;
  status: 'idle' | 'loading' | 'ready' | 'error';
  /** True when HIV status could be determined from the record at all. */
  hivStatusKnown: boolean;
  isHivPositive: boolean;
  isInitialVisit: boolean;
}

const emptyState: ClinicalContextState = {
  patientUuid: null,
  status: 'idle',
  hivStatusKnown: false,
  isHivPositive: false,
  isInitialVisit: false,
};

let state: ClinicalContextState = emptyState;
let inFlight: { patientUuid: string; promise: Promise<ClinicalContextState> } | null = null;

/**
 * The data source handed to the form engine. Each getter reads the live state, so the one
 * object the engine caches stays correct as patients change.
 */
export const clinicalContext = {
  get ready() {
    return state.status === 'ready';
  },
  get patientUuid() {
    return state.patientUuid;
  },
  get hivStatusKnown() {
    return state.hivStatusKnown;
  },
  get isHivPositive() {
    return state.isHivPositive;
  },
  get isInitialVisit() {
    return state.status === 'ready' && state.isInitialVisit;
  },
  get isReturnVisit() {
    return state.status === 'ready' && !state.isInitialVisit;
  },
};

export function getClinicalContextState(): ClinicalContextState {
  return state;
}

async function isHivPositiveFromRecord(patientUuid: string, config: ClinicalContextConfig) {
  const checks: Array<Promise<boolean>> = [];
  let known = false;

  if (config.hivProgramUuids.length) {
    known = true;
    checks.push(
      openmrsFetch<{ results: Array<{ program?: { uuid: string }; dateCompleted?: string | null }> }>(
        `${restBaseUrl}/programenrollment?patient=${patientUuid}&v=custom:(program:(uuid),dateCompleted)`,
      ).then(({ data }) =>
        (data?.results ?? []).some(
          (enrollment) => !enrollment.dateCompleted && config.hivProgramUuids.includes(enrollment.program?.uuid),
        ),
      ),
    );
  }

  if (config.hivStatusConceptUuids.length && config.hivPositiveAnswerUuids.length) {
    known = true;
    // A positive result is never reversed, so any positive obs on record settles it.
    for (const conceptUuid of config.hivStatusConceptUuids) {
      checks.push(
        openmrsFetch<{ results: Array<{ value?: { uuid?: string } | string }> }>(
          `${restBaseUrl}/obs?patient=${patientUuid}&concept=${conceptUuid}&v=custom:(value:(uuid))`,
        ).then(({ data }) =>
          (data?.results ?? []).some(
            (obs) => typeof obs.value === 'object' && config.hivPositiveAnswerUuids.includes(obs.value?.uuid),
          ),
        ),
      );
    }
  }

  const results = await Promise.all(checks);
  return { known, positive: results.some(Boolean) };
}

async function hasPriorClinicalEncounter(
  patientUuid: string,
  encounterTypeUuid: string,
  excludeEncounterUuid?: string,
) {
  const { data } = await openmrsFetch<{ results: Array<{ uuid: string }> }>(
    `${restBaseUrl}/encounter?patient=${patientUuid}&encounterType=${encounterTypeUuid}&v=custom:(uuid)&limit=2`,
  );
  // Resuming a partly-saved encounter must not count that encounter as "a previous visit".
  return (data?.results ?? []).some((encounter) => encounter.uuid !== excludeEncounterUuid);
}

/**
 * Load the context for a patient if it isn't already loaded (or loading) for them.
 *
 * Switching patient resets the state synchronously first, so a form opened for a new
 * patient never sees the previous patient's HIV status, even for a moment.
 */
export function ensureClinicalContext(
  patientUuid: string,
  config: ClinicalContextConfig,
  options: { excludeEncounterUuid?: string; force?: boolean } = {},
): Promise<ClinicalContextState> {
  if (!options.force) {
    if (inFlight?.patientUuid === patientUuid) {
      return inFlight.promise;
    }
    if (state.patientUuid === patientUuid && state.status === 'ready') {
      return Promise.resolve(state);
    }
  }

  state = { ...emptyState, patientUuid, status: 'loading' };

  const promise = Promise.all([
    isHivPositiveFromRecord(patientUuid, config),
    hasPriorClinicalEncounter(patientUuid, config.encounterTypeUuid, options.excludeEncounterUuid),
  ])
    .then(([hiv, hasPrior]) => {
      if (state.patientUuid === patientUuid) {
        state = {
          patientUuid,
          status: 'ready',
          hivStatusKnown: hiv.known,
          isHivPositive: hiv.positive,
          isInitialVisit: !hasPrior,
        };
      }
      return state;
    })
    .catch((error) => {
      console.error('Could not load clinical context', error);
      if (state.patientUuid === patientUuid) {
        state = { ...emptyState, patientUuid, status: 'error' };
      }
      return state;
    })
    .finally(() => {
      if (inFlight?.promise === promise) {
        inFlight = null;
      }
    });

  inFlight = { patientUuid, promise };
  return promise;
}
