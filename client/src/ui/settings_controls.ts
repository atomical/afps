import { ADS_SENSITIVITY_RANGE, type ControlSettings } from '../input/control_settings';
import { createSection, createSliderRow, createToggleRow } from './settings_rows';

// The slider shows sensitivity relative to this many radians per pixel of mouse movement.
const NORMAL_SENSITIVITY = 0.002;

export const createControlsSection = (
  doc: Document,
  {
    sensitivity = NORMAL_SENSITIVITY,
    onSensitivityChange,
    settings,
    onChange
  }: {
    sensitivity?: number;
    onSensitivityChange?: (value: number) => void;
    settings: ControlSettings;
    onChange?: (settings: ControlSettings) => void;
  }
) => {
  const section = createSection(doc, 'controls', 'Controls', 'Mouse and stance');
  let current = { ...settings };
  const update = (patch: Partial<ControlSettings>) => {
    current = { ...current, ...patch };
    onChange?.(current);
  };
  const sensitivityRow = createSliderRow(doc, {
    label: 'Mouse sensitivity',
    min: 0.1,
    max: 5,
    step: 0.05,
    value: sensitivity / NORMAL_SENSITIVITY,
    format: (value) => value.toFixed(2),
    onChange: (value) => onSensitivityChange?.(value * NORMAL_SENSITIVITY)
  });
  const adsRow = createSliderRow(doc, {
    label: 'Sensitivity while aiming',
    ...ADS_SENSITIVITY_RANGE,
    value: current.adsSensitivity,
    format: (value) => `${Math.round(value * 100)}%`,
    onChange: (value) => update({ adsSensitivity: value })
  });
  section.element.append(
    sensitivityRow.element,
    adsRow.element,
    createToggleRow(doc, {
      label: 'Invert vertical look',
      checked: current.invertY,
      onChange: (invertY) => update({ invertY })
    }),
    createToggleRow(doc, {
      label: 'Toggle aim',
      hint: 'Press to aim, press again to stop',
      checked: current.adsToggle,
      onChange: (adsToggle) => update({ adsToggle })
    }),
    createToggleRow(doc, {
      label: 'Toggle crouch',
      hint: 'Press to crouch, press again to stand',
      checked: current.crouchToggle,
      onChange: (crouchToggle) => update({ crouchToggle })
    })
  );
  return { ...section, setSensitivity: (value: number) => sensitivityRow.set(value / NORMAL_SENSITIVITY) };
};
