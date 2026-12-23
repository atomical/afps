import { describe, expect, it } from 'vitest';
import { createKillCamOverlay } from '../../src/killcam/overlay';
import { loadKillCamEnabled, saveKillCamEnabled } from '../../src/killcam/settings';

describe('kill cam overlay', () => {
  it('names the killer as text and marks the host while visible', () => {
    document.body.innerHTML = '<div id="app"></div>';
    const overlay = createKillCamOverlay(document);
    const host = document.getElementById('app')!;
    const element = host.querySelector<HTMLElement>('.killcam-overlay')!;
    expect(element.dataset.visible).toBe('false');
    overlay.show('<b>Eve</b>', 'Rifle');
    expect(element.dataset.visible).toBe('true');
    expect(element.textContent).toContain('Killed by <b>Eve</b>');
    expect(element.textContent).toContain('Rifle');
    expect(element.querySelector('b')).toBeNull();
    expect(host.dataset.killcam).toBe('true');
    expect(element.textContent).toContain('X to skip');
    overlay.setSkipKey('Space');
    expect(element.textContent).toContain('Space to skip');
    overlay.setSkipKey('');
    expect(element.textContent).not.toContain('to skip');
    overlay.hide();
    expect(element.dataset.visible).toBe('false');
    expect(host.dataset.killcam).toBeUndefined();
  });
});

describe('kill cam setting', () => {
  it('is on by default and remembers being turned off', () => {
    const entries = new Map<string, string>();
    const storage = {
      getItem: (key: string) => entries.get(key) ?? null,
      setItem: (key: string, value: string) => entries.set(key, value)
    } as unknown as Storage;
    expect(loadKillCamEnabled(undefined)).toBe(true);
    expect(loadKillCamEnabled(storage)).toBe(true);
    saveKillCamEnabled(false, storage);
    expect(loadKillCamEnabled(storage)).toBe(false);
    saveKillCamEnabled(true, storage);
    expect(loadKillCamEnabled(storage)).toBe(true);
  });
});
