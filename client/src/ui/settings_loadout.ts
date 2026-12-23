import { LOADOUT_BITS, hasLoadoutBit } from '../weapons/loadout';
import { createHint, createSection, createToggleRow } from './settings_rows';

// The effects are the ones server/src/tick.cpp and the recoil code in main.ts apply.
const ATTACHMENTS: Array<{ bit: number; label: string; hint: string }> = [
  { bit: LOADOUT_BITS.suppressor, label: 'Suppressor', hint: 'Quieter, fewer tracers, 12% more spread' },
  { bit: LOADOUT_BITS.compensator, label: 'Compensator', hint: '15% less spread, less upward kick' },
  { bit: LOADOUT_BITS.optic, label: 'Optic', hint: 'More zoom and less spread while aiming' },
  { bit: LOADOUT_BITS.extendedMag, label: 'Extended magazine', hint: '25% more ammo, 12% slower reload' },
  { bit: LOADOUT_BITS.grip, label: 'Grip', hint: '10% less spread, less kick' }
];

export const createLoadoutSection = (
  doc: Document,
  { bits: initialBits, onChange }: { bits: number; onChange?: (bits: number) => void }
) => {
  const section = createSection(doc, 'loadout', 'Loadout', 'Attachments for every weapon');
  let bits = initialBits;
  section.element.append(
    ...ATTACHMENTS.map(({ bit, label, hint }) =>
      createToggleRow(doc, {
        label,
        hint,
        checked: hasLoadoutBit(bits, bit),
        onChange: (checked) => {
          bits = checked ? bits | bit : bits & ~bit;
          onChange?.(bits);
        }
      })
    ),
    createHint(
      doc,
      'Changes apply at once. An extended magazine starts full only before your first shot after spawning. Later it fills on the next reload.'
    )
  );
  return section;
};
