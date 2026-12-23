import type { AudioSettings } from '../audio/settings';
import { DEFAULT_AUDIO_SETTINGS, normalizeAudioSettings } from '../audio/settings';
import { DEFAULT_BINDINGS, type InputBindings } from '../input/actions';
import { DEFAULT_CONTROL_SETTINGS, type ControlSettings } from '../input/control_settings';
import type { FxSettings } from '../rendering/fx_settings';
import { DEFAULT_GRAPHICS_SETTINGS, type GraphicsSettings } from '../rendering/graphics_settings';
import { createBindingsSection } from './settings_bindings';
import { createControlsSection } from './settings_controls';
import { createGraphicsSection } from './settings_graphics';
import { createLoadoutSection } from './settings_loadout';
import type { SettingsSection } from './settings_rows';

export interface SettingsOverlay {
  element: HTMLDivElement;
  isVisible: () => boolean;
  setVisible: (visible: boolean) => void;
  toggle: () => void;
  setSensitivity: (value: number) => void;
  setMetricsVisible: (visible: boolean) => void;
  setAudioSettings: (settings: AudioSettings) => void;
  dispose: () => void;
}

export interface SettingsOptions {
  initialSensitivity?: number;
  onSensitivityChange?: (value: number) => void;
  initialShowMetrics?: boolean;
  onShowMetricsChange?: (visible: boolean) => void;
  initialAudioSettings?: AudioSettings;
  onAudioSettingsChange?: (settings: AudioSettings) => void;
  initialFxSettings?: FxSettings;
  onFxSettingsChange?: (settings: FxSettings) => void;
  initialLoadoutBits?: number;
  onLoadoutBitsChange?: (bits: number) => void;
  initialKillCamEnabled?: boolean;
  onKillCamEnabledChange?: (enabled: boolean) => void;
  initialControls?: ControlSettings;
  onControlsChange?: (settings: ControlSettings) => void;
  initialGraphics?: GraphicsSettings;
  onGraphicsChange?: (settings: GraphicsSettings) => void;
  initialBindings?: InputBindings;
  onBindingsChange?: (bindings: InputBindings) => void;
}

const AUDIO_RANGE = {
  min: 0,
  max: 1,
  step: 0.05
};

export const createSettingsOverlay = (
  doc: Document,
  {
    initialAudioSettings,
    onAudioSettingsChange,
    initialKillCamEnabled = true,
    onKillCamEnabledChange,
    initialSensitivity,
    onSensitivityChange,
    initialControls = DEFAULT_CONTROL_SETTINGS,
    onControlsChange,
    initialGraphics = DEFAULT_GRAPHICS_SETTINGS,
    onGraphicsChange,
    initialBindings = DEFAULT_BINDINGS,
    onBindingsChange,
    initialLoadoutBits = 0,
    onLoadoutBitsChange
  }: SettingsOptions = {},
  containerId = 'app'
): SettingsOverlay => {
  const host = doc.getElementById(containerId) ?? doc.body;
  const overlay = doc.createElement('div');
  overlay.className = 'settings-overlay';
  overlay.dataset.visible = 'false';

  const panel = doc.createElement('div');
  panel.className = 'settings-panel';

  const title = doc.createElement('div');
  title.className = 'settings-title';
  title.textContent = 'Settings';

  const tabs = doc.createElement('div');
  tabs.className = 'settings-tabs';

  const content = doc.createElement('div');
  content.className = 'settings-content';

  const audioSection = doc.createElement('section');
  audioSection.className = 'settings-section';
  audioSection.dataset.tab = 'audio';

  const audioTitle = doc.createElement('div');
  audioTitle.className = 'settings-subtitle';
  audioTitle.textContent = 'Sound';

  const audioList = doc.createElement('div');
  audioList.className = 'settings-audio-list';

  const makeAudioRow = (labelText: string) => {
    const row = doc.createElement('label');
    row.className = 'settings-audio-row';
    const labelEl = doc.createElement('span');
    labelEl.textContent = labelText;
    const valueEl = doc.createElement('span');
    valueEl.className = 'settings-audio-value';
    row.append(labelEl, valueEl);
    return { row, valueEl };
  };

  const masterRow = makeAudioRow('Master');
  const sfxRow = makeAudioRow('SFX');
  const uiRow = makeAudioRow('UI');
  const musicRow = makeAudioRow('Music');

  const masterSlider = doc.createElement('input');
  masterSlider.type = 'range';
  masterSlider.min = String(AUDIO_RANGE.min);
  masterSlider.max = String(AUDIO_RANGE.max);
  masterSlider.step = String(AUDIO_RANGE.step);

  const sfxSlider = masterSlider.cloneNode() as HTMLInputElement;
  const uiSlider = masterSlider.cloneNode() as HTMLInputElement;
  const musicSlider = masterSlider.cloneNode() as HTMLInputElement;

  const muteRow = doc.createElement('label');
  muteRow.className = 'settings-toggle';
  const muteToggle = doc.createElement('input');
  muteToggle.type = 'checkbox';
  const muteLabel = doc.createElement('span');
  muteLabel.textContent = 'Mute all';
  muteRow.append(muteToggle, muteLabel);

  const appendAudioControl = (row: HTMLElement, slider: HTMLInputElement) => {
    const wrapper = doc.createElement('div');
    wrapper.className = 'settings-audio-control';
    wrapper.append(row, slider);
    audioList.append(wrapper);
  };

  appendAudioControl(masterRow.row, masterSlider);
  appendAudioControl(sfxRow.row, sfxSlider);
  appendAudioControl(uiRow.row, uiSlider);
  appendAudioControl(musicRow.row, musicSlider);
  audioSection.append(audioTitle, audioList, muteRow);

  const gameplaySection = doc.createElement('section');
  gameplaySection.className = 'settings-section';
  gameplaySection.dataset.tab = 'gameplay';

  const gameplayTitle = doc.createElement('div');
  gameplayTitle.className = 'settings-subtitle';
  gameplayTitle.textContent = 'Gameplay';

  const killCamRow = doc.createElement('label');
  killCamRow.className = 'settings-toggle';
  const killCamToggle = doc.createElement('input');
  killCamToggle.type = 'checkbox';
  killCamToggle.checked = initialKillCamEnabled;
  killCamToggle.addEventListener('change', () => onKillCamEnabledChange?.(killCamToggle.checked));
  const killCamLabel = doc.createElement('span');
  killCamLabel.textContent = 'Kill cam';
  killCamRow.append(killCamToggle, killCamLabel);
  gameplaySection.append(gameplayTitle, killCamRow);

  const bindings = createBindingsSection(doc, { bindings: initialBindings, onChange: onBindingsChange });
  const controls = createControlsSection(doc, {
    sensitivity: initialSensitivity,
    onSensitivityChange,
    settings: initialControls,
    onChange: onControlsChange
  });
  const sections: SettingsSection[] = [
    { id: 'audio', label: 'Audio', element: audioSection },
    bindings,
    { id: 'gameplay', label: 'Gameplay', element: gameplaySection },
    controls,
    createGraphicsSection(doc, { settings: initialGraphics, onChange: onGraphicsChange }),
    createLoadoutSection(doc, { bits: initialLoadoutBits, onChange: onLoadoutBitsChange })
  ];
  const tabButtons = sections.map(({ id, label }) => {
    const button = doc.createElement('button');
    button.type = 'button';
    button.className = 'settings-tab';
    button.textContent = label;
    button.addEventListener('click', () => setTab(id));
    return button;
  });
  tabs.append(...tabButtons);
  content.append(...sections.map(({ element }) => element));
  panel.append(title, tabs, content);
  overlay.append(panel);
  host.appendChild(overlay);

  const setTab = (tab: string) => {
    bindings.cancelCapture();
    sections.forEach(({ id, element }, index) => {
      const active = String(id === tab);
      tabButtons[index]!.dataset.active = active;
      tabButtons[index]!.setAttribute('aria-pressed', active);
      element.dataset.active = active;
      element.hidden = id !== tab;
    });
  };

  let audioSettings = normalizeAudioSettings(initialAudioSettings ?? DEFAULT_AUDIO_SETTINGS);
  const formatAudioValue = (value: number) => `${Math.round(value * 100)}%`;

  const setAudioSettings = (value: AudioSettings) => {
    audioSettings = normalizeAudioSettings(value);
    masterSlider.value = String(audioSettings.master);
    sfxSlider.value = String(audioSettings.sfx);
    uiSlider.value = String(audioSettings.ui);
    musicSlider.value = String(audioSettings.music);
    masterRow.valueEl.textContent = formatAudioValue(audioSettings.master);
    sfxRow.valueEl.textContent = formatAudioValue(audioSettings.sfx);
    uiRow.valueEl.textContent = formatAudioValue(audioSettings.ui);
    musicRow.valueEl.textContent = formatAudioValue(audioSettings.music);
    muteToggle.checked = audioSettings.muted;
  };

  const updateAudio = (patch: Partial<AudioSettings>) => {
    audioSettings = normalizeAudioSettings({ ...audioSettings, ...patch });
    setAudioSettings(audioSettings);
    onAudioSettingsChange?.(audioSettings);
  };

  const handleAudioInput = (slider: HTMLInputElement, key: keyof AudioSettings) => {
    slider.addEventListener('input', () => {
      updateAudio({ [key]: Number(slider.value) } as Partial<AudioSettings>);
    });
  };

  handleAudioInput(masterSlider, 'master');
  handleAudioInput(sfxSlider, 'sfx');
  handleAudioInput(uiSlider, 'ui');
  handleAudioInput(musicSlider, 'music');
  muteToggle.addEventListener('change', () => {
    updateAudio({ muted: muteToggle.checked });
  });

  const isVisible = () => overlay.dataset.visible === 'true';

  const setVisible = (visible: boolean) => {
    overlay.dataset.visible = visible ? 'true' : 'false';
    if (!visible) {
      bindings.cancelCapture();
      // A focused control would still react to Space and Enter while the player is in the game.
      const focused = doc.activeElement as HTMLElement | null;
      if (focused && overlay.contains(focused)) {
        focused.blur();
      }
    }
  };

  const toggle = () => {
    setVisible(!isVisible());
  };

  const { setSensitivity } = controls;

  const setMetricsVisible = (_visible: boolean) => {
    // Metrics visibility is intentionally no longer configurable from settings.
  };

  setTab('audio');
  setAudioSettings(audioSettings);

  const dispose = () => {
    overlay.remove();
  };

  return {
    element: overlay,
    isVisible,
    setVisible,
    toggle,
    setSensitivity,
    setMetricsVisible,
    setAudioSettings,
    dispose
  };
};
