export interface KillCamOverlay {
  show: (killer: string, weapon: string | null) => void;
  hide: () => void;
  /** Name of the key that skips, or an empty string when there is none. */
  setSkipKey: (key: string) => void;
}

export const createKillCamOverlay = (doc: Document, containerId = 'app'): KillCamOverlay => {
  const host = doc.getElementById(containerId) ?? doc.body;
  const element = doc.createElement('div');
  element.className = 'killcam-overlay';
  element.dataset.visible = 'false';
  const title = doc.createElement('div');
  title.className = 'killcam-title';
  title.textContent = 'Kill Cam';
  const caption = doc.createElement('div');
  caption.className = 'killcam-caption';
  const killerLine = doc.createElement('div');
  killerLine.className = 'killcam-killer';
  const weaponLine = doc.createElement('div');
  weaponLine.className = 'killcam-weapon';
  const hint = doc.createElement('div');
  hint.className = 'killcam-hint';
  const setSkipKey = (key: string) => {
    hint.textContent = key ? `${key} to skip` : '';
  };
  setSkipKey('X');
  caption.append(killerLine, weaponLine, hint);
  element.append(title, caption);
  host.appendChild(element);

  return {
    show: (killer, weapon) => {
      killerLine.textContent = `Killed by ${killer}`;
      weaponLine.textContent = weapon ?? '';
      element.dataset.visible = 'true';
      // Styles use this to hide the player's own health and ammo, which are not the killer's.
      host.dataset.killcam = 'true';
    },
    hide: () => {
      element.dataset.visible = 'false';
      delete host.dataset.killcam;
    },
    setSkipKey
  };
};
