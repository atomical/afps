import { FOV_RANGE, RESOLUTION_SCALE_RANGE, type GraphicsSettings } from '../rendering/graphics_settings';
import { createSection, createSliderRow, createToggleRow } from './settings_rows';

const horizontalFov = (vertical: number, aspect: number) =>
  Math.round((360 / Math.PI) * Math.atan(Math.tan((vertical * Math.PI) / 360) * aspect));

export const createGraphicsSection = (
  doc: Document,
  { settings, onChange }: { settings: GraphicsSettings; onChange?: (settings: GraphicsSettings) => void }
) => {
  const section = createSection(doc, 'graphics', 'Graphics', 'Graphics');
  let current = { ...settings };
  const update = (patch: Partial<GraphicsSettings>) => {
    current = { ...current, ...patch };
    onChange?.(current);
  };
  section.element.append(
    createSliderRow(doc, {
      label: 'Field of view',
      ...FOV_RANGE,
      value: current.fov,
      // Games disagree on which of the two a number means.
      format: (value) => `${value}° tall, ${horizontalFov(value, 16 / 9)}° wide at 16:9`,
      onChange: (fov) => update({ fov })
    }).element,
    createSliderRow(doc, {
      label: 'Resolution',
      ...RESOLUTION_SCALE_RANGE,
      value: current.resolutionScale,
      format: (value) => `${Math.round(value * 100)}%`,
      onChange: (resolutionScale) => update({ resolutionScale })
    }).element,
    createToggleRow(doc, {
      label: 'Automatic resolution',
      hint: 'Lowers it further while the game runs below about 50 frames per second',
      checked: current.autoResolution,
      onChange: (autoResolution) => update({ autoResolution })
    }),
    createToggleRow(doc, {
      label: 'Outlines',
      hint: 'Turn off for a higher frame rate',
      checked: current.outlines,
      onChange: (outlines) => update({ outlines })
    })
  );
  return section;
};
