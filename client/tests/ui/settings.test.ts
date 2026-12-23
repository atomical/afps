import { describe, expect, it, vi } from 'vitest';
import { createSettingsOverlay } from '../../src/ui/settings';
import { LOADOUT_BITS } from '../../src/weapons/loadout';

describe('settings overlay', () => {
  it('renders its tabs and the audio controls', () => {
    document.body.innerHTML = '<div id="app"></div>';
    const onAudioSettingsChange = vi.fn();
    const settings = createSettingsOverlay(document, {
      initialAudioSettings: {
        master: 0.6,
        sfx: 0.5,
        ui: 0.4,
        music: 0.3,
        muted: false
      },
      onAudioSettingsChange
    });

    expect(settings.isVisible()).toBe(false);
    settings.setVisible(true);
    expect(settings.isVisible()).toBe(true);

    const tabs = Array.from(settings.element.querySelectorAll('.settings-tab')) as HTMLButtonElement[];
    expect(tabs.map((tab) => tab.textContent)).toEqual([
      'Audio',
      'Keyboard',
      'Gameplay',
      'Controls',
      'Graphics',
      'Loadout'
    ]);

    const audioSection = settings.element.querySelector(".settings-section[data-tab='audio']") as HTMLElement;
    const keyboardSection = settings.element.querySelector(".settings-section[data-tab='keyboard']") as HTMLElement;
    expect(audioSection.hidden).toBe(false);
    expect(keyboardSection.hidden).toBe(true);

    tabs[1]?.click();
    expect(audioSection.hidden).toBe(true);
    expect(keyboardSection.hidden).toBe(false);
    expect(keyboardSection.textContent).toContain('Move Forward');
    expect(keyboardSection.textContent).toContain('Scoreboard (hold)');
    expect(keyboardSection.textContent).toContain('N');

    tabs[0]?.click();
    expect(audioSection.hidden).toBe(false);

    const audioControls = Array.from(settings.element.querySelectorAll('.settings-audio-control'));
    const masterControl = audioControls.find((control) => control.textContent?.includes('Master')) as HTMLElement;
    const masterSlider = masterControl.querySelector('input[type="range"]') as HTMLInputElement;
    expect(Number(masterSlider.value)).toBeCloseTo(0.6);
    masterSlider.value = '0.4';
    masterSlider.dispatchEvent(new Event('input'));
    expect(onAudioSettingsChange).toHaveBeenCalledWith(
      expect.objectContaining({ master: 0.4 })
    );

    const muteRow = Array.from(settings.element.querySelectorAll('.settings-toggle')).find((row) =>
      row.textContent?.includes('Mute all')
    ) as HTMLElement;
    const muteToggle = muteRow.querySelector('input') as HTMLInputElement;
    muteToggle.click();
    expect(onAudioSettingsChange).toHaveBeenCalledWith(
      expect.objectContaining({ muted: true })
    );

    settings.toggle();
    expect(settings.isVisible()).toBe(false);

    settings.dispose();
    expect(document.querySelector('.settings-overlay')).toBeNull();
  });

  it('shows the kill cam toggle, on by default, and reports changes', () => {
    document.body.innerHTML = '<div id="app"></div>';
    const onKillCamEnabledChange = vi.fn();
    const settings = createSettingsOverlay(document, { onKillCamEnabledChange });
    const tabs = Array.from(settings.element.querySelectorAll<HTMLButtonElement>('.settings-tab'));
    tabs[2]!.click();
    const section = settings.element.querySelector<HTMLElement>(".settings-section[data-tab='gameplay']")!;
    expect(section.hidden).toBe(false);
    const toggle = section.querySelector('input')!;
    expect(toggle.checked).toBe(true);
    toggle.click();
    expect(onKillCamEnabledChange).toHaveBeenCalledWith(false);
    expect(settings.element.textContent).toContain('Skip Kill Cam');

    const off = createSettingsOverlay(document, { initialKillCamEnabled: false });
    expect(off.element.querySelector<HTMLInputElement>("[data-tab='gameplay'] input")!.checked).toBe(false);
  });

  const section = (element: HTMLElement, tab: string) => element.querySelector<HTMLElement>(`[data-tab='${tab}']`)!;
  const control = (root: HTMLElement, label: string) =>
    Array.from(root.querySelectorAll('label'))
      .find((row) => row.textContent?.includes(label))!
      .querySelector('input')!;
  const slide = (input: HTMLInputElement, value: string) => {
    input.value = value;
    input.dispatchEvent(new Event('input'));
  };

  it('changes sensitivity, look direction and hold or toggle', () => {
    document.body.innerHTML = '<div id="app"></div>';
    const onSensitivityChange = vi.fn();
    const onControlsChange = vi.fn();
    const settings = createSettingsOverlay(document, {
      initialSensitivity: 0.003,
      onSensitivityChange,
      onControlsChange
    });
    const controls = section(settings.element, 'controls');
    const sensitivity = control(controls, 'Mouse sensitivity');
    expect(Number(sensitivity.value)).toBeCloseTo(1.5);
    slide(sensitivity, '2');
    expect(onSensitivityChange.mock.calls[0]![0]).toBeCloseTo(0.004);
    settings.setSensitivity(0.001);
    expect(Number(sensitivity.value)).toBeCloseTo(0.5);

    slide(control(controls, 'while aiming'), '0.8');
    control(controls, 'Invert').click();
    control(controls, 'Toggle aim').click();
    control(controls, 'Toggle crouch').click();
    expect(onControlsChange).toHaveBeenLastCalledWith({
      adsSensitivity: 0.8,
      invertY: true,
      adsToggle: true,
      crouchToggle: true
    });
  });

  it('changes graphics', () => {
    document.body.innerHTML = '<div id="app"></div>';
    const onGraphicsChange = vi.fn();
    const settings = createSettingsOverlay(document, { onGraphicsChange });
    const graphics = section(settings.element, 'graphics');
    expect(graphics.textContent).toContain('70° tall, 102° wide');
    slide(control(graphics, 'Field of view'), '80');
    slide(control(graphics, 'Resolution'), '0.75');
    control(graphics, 'Automatic resolution').click();
    control(graphics, 'Outlines').click();
    expect(onGraphicsChange).toHaveBeenLastCalledWith({
      fov: 80,
      resolutionScale: 0.75,
      autoResolution: true,
      outlines: false
    });
  });

  it('adds and removes the five attachments', () => {
    document.body.innerHTML = '<div id="app"></div>';
    const onLoadoutBitsChange = vi.fn();
    const settings = createSettingsOverlay(document, { initialLoadoutBits: LOADOUT_BITS.grip, onLoadoutBitsChange });
    const loadout = section(settings.element, 'loadout');
    expect(loadout.querySelectorAll('input')).toHaveLength(5);
    expect(control(loadout, 'Grip').checked).toBe(true);
    control(loadout, 'Extended magazine').click();
    expect(onLoadoutBitsChange).toHaveBeenLastCalledWith(LOADOUT_BITS.grip | LOADOUT_BITS.extendedMag);
    control(loadout, 'Grip').click();
    expect(onLoadoutBitsChange).toHaveBeenLastCalledWith(LOADOUT_BITS.extendedMag);
  });

  it('drops keyboard focus when it closes, so Space cannot press a hidden control', () => {
    document.body.innerHTML = '<div id="app"></div>';
    const settings = createSettingsOverlay(document);
    settings.setVisible(true);
    const toggle = settings.element.querySelector('button')!;
    toggle.focus();
    expect(document.activeElement).toBe(toggle);
    settings.setVisible(false);
    expect(document.activeElement).not.toBe(toggle);
  });
});
