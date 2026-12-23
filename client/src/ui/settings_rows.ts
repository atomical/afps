export interface SettingsSection {
  id: string;
  label: string;
  element: HTMLElement;
}

export const createSection = (doc: Document, id: string, label: string, title: string): SettingsSection => {
  const element = doc.createElement('section');
  element.className = 'settings-section';
  element.dataset.tab = id;
  const heading = doc.createElement('div');
  heading.className = 'settings-subtitle';
  heading.textContent = title;
  element.append(heading);
  return { id, label, element };
};

export interface SliderRowOptions {
  label: string;
  min: number;
  max: number;
  step: number;
  value: number;
  format: (value: number) => string;
  onChange: (value: number) => void;
}

export const createSliderRow = (
  doc: Document,
  { label, min, max, step, value, format, onChange }: SliderRowOptions
) => {
  const element = doc.createElement('label');
  element.className = 'settings-audio-control';
  const row = doc.createElement('span');
  row.className = 'settings-audio-row';
  const labelEl = doc.createElement('span');
  labelEl.textContent = label;
  const valueEl = doc.createElement('span');
  valueEl.className = 'settings-audio-value';
  row.append(labelEl, valueEl);
  const slider = doc.createElement('input');
  slider.type = 'range';
  slider.min = String(min);
  slider.max = String(max);
  slider.step = String(step);
  element.append(row, slider);
  const set = (next: number) => {
    slider.value = String(next);
    valueEl.textContent = format(next);
    slider.setAttribute('aria-valuetext', format(next));
  };
  set(value);
  slider.addEventListener('input', () => {
    const next = Number(slider.value);
    set(next);
    onChange(next);
  });
  return { element, set };
};

export const createToggleRow = (
  doc: Document,
  { label, hint, checked, onChange }: {
    label: string;
    hint?: string;
    checked: boolean;
    onChange: (checked: boolean) => void;
  }
) => {
  const element = doc.createElement('label');
  element.className = 'settings-toggle';
  const input = doc.createElement('input');
  input.type = 'checkbox';
  input.checked = checked;
  input.addEventListener('change', () => onChange(input.checked));
  const text = doc.createElement('span');
  text.textContent = label;
  if (hint) {
    const hintEl = doc.createElement('small');
    hintEl.className = 'settings-toggle-hint';
    hintEl.textContent = hint;
    text.append(hintEl);
  }
  element.append(text, input);
  return element;
};

export const createHint = (doc: Document, text: string) => {
  const element = doc.createElement('div');
  element.className = 'settings-note';
  element.textContent = text;
  return element;
};
