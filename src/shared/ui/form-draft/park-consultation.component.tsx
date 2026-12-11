import React, { useCallback, useState } from 'react';
import { Button, InlineNotification, Modal, RadioButton, RadioButtonGroup, TextInput } from '@carbon/react';
import { Pause } from '@carbon/react/icons';
import styles from './park-consultation.component.scss';

/** The reasons a consultation actually gets parked, plus an escape hatch. */
const PARK_REASONS = [
  'Awaiting lab results',
  'Awaiting imaging',
  'Awaiting review',
  'Patient stepped out',
] as const;

const OTHER = 'other';

interface ParkConsultationProps {
  /** Records the park and closes the workspace. */
  onPark: (note: string) => Promise<void>;
  /**
   * Whether the form currently holds answers that have not been written to an encounter.
   * Drives the warning: parking does not save, and the form engine gives us no way to
   * keep unsaved answers — see `shared/services/form-draft.db.ts`.
   */
  hasUnsavedChanges: boolean;
}

/**
 * "Park for later" — the deliberate counterpart to abandoning a form.
 *
 * Parking records *why* the consultation is on hold and puts it on the unfinished-work
 * list, where it reads as something to come back to rather than something dropped.
 *
 * It is not a save, and the modal says so whenever there are unsaved answers. That
 * warning is the honest consequence of the form engine exposing no field values: the only
 * answers that survive a park are the ones already written to an encounter.
 */
const ParkConsultation: React.FC<ParkConsultationProps> = ({ onPark, hasUnsavedChanges }) => {
  const [isOpen, setIsOpen] = useState(false);
  const [reason, setReason] = useState<string>(PARK_REASONS[0]);
  const [otherReason, setOtherReason] = useState('');
  const [isParking, setIsParking] = useState(false);

  const note = reason === OTHER ? otherReason.trim() : reason;

  const handlePark = useCallback(async () => {
    if (!note) {
      return;
    }
    setIsParking(true);
    try {
      await onPark(note);
      setIsOpen(false);
    } finally {
      setIsParking(false);
    }
  }, [note, onPark]);

  return (
    <div className={styles.bar}>
      <Button kind="tertiary" size="sm" renderIcon={Pause} onClick={() => setIsOpen(true)}>
        Park for later
      </Button>

      <Modal
        open={isOpen}
        modalHeading="Park this form"
        primaryButtonText={isParking ? 'Parking...' : 'Park'}
        secondaryButtonText="Cancel"
        primaryButtonDisabled={!note || isParking}
        onRequestClose={() => setIsOpen(false)}
        onSecondarySubmit={() => setIsOpen(false)}
        onRequestSubmit={handlePark}
        size="sm"
      >
        <p className={styles.intro}>
          This keeps the patient on your unfinished-work list so you can pick the form back up.
        </p>

        {hasUnsavedChanges ? (
          <InlineNotification
            lowContrast
            kind="warning"
            hideCloseButton
            title="Unsaved answers won't be kept"
            subtitle="Parking doesn't save the form. Cancel and save first if you want these answers back when you resume."
          />
        ) : null}

        <RadioButtonGroup
          legendText="What are you waiting on?"
          name="park-reason"
          orientation="vertical"
          valueSelected={reason}
          onChange={(value) => setReason(String(value))}
        >
          {PARK_REASONS.map((value) => (
            <RadioButton key={value} labelText={value} value={value} id={`park-reason-${value}`} />
          ))}
          <RadioButton labelText="Something else" value={OTHER} id="park-reason-other" />
        </RadioButtonGroup>

        {reason === OTHER ? (
          <TextInput
            id="park-reason-other-text"
            labelText="Reason"
            placeholder="e.g. Awaiting consultant opinion"
            value={otherReason}
            onChange={(event) => setOtherReason(event.target.value)}
          />
        ) : null}
      </Modal>
    </div>
  );
};

export default ParkConsultation;
