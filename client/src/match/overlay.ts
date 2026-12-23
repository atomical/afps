export interface MatchHudView {
  label: string;
  clock: string;
  score: string;
  urgent: boolean;
}

export interface MatchResultRow {
  place: number;
  name: string;
  kills: number;
  deaths: number;
  isLocal: boolean;
}

export interface MatchResultsView {
  title: string;
  detail: string;
  rows: MatchResultRow[];
  footer: string;
}

export interface MatchOverlay {
  setHud: (view: MatchHudView | null) => void;
  setBanner: (text: string | null) => void;
  setResults: (view: MatchResultsView | null) => void;
}

/** Cheap to call every frame: the page is only touched when something changed. */
export const createMatchOverlay = (doc: Document, containerId = 'app'): MatchOverlay => {
  const host = doc.getElementById(containerId) ?? doc.body;
  const create = (tag: string, className: string, parent: HTMLElement) => {
    const element = doc.createElement(tag);
    element.className = className;
    parent.appendChild(element);
    return element;
  };
  const setText = (element: HTMLElement, text: string) => {
    if (element.textContent !== text) {
      element.textContent = text;
    }
  };
  const setVisible = (element: HTMLElement, visible: boolean) => {
    element.dataset.visible = visible ? 'true' : 'false';
  };

  const hud = create('div', 'match-hud', host);
  const label = create('div', 'match-hud-label', hud);
  const clock = create('div', 'match-hud-clock', hud);
  const score = create('div', 'match-hud-score', hud);
  const banner = create('div', 'match-banner', host);

  const results = create('div', 'match-results', host);
  const panel = create('div', 'match-results-panel', results);
  const title = create('div', 'match-results-title', panel);
  const detail = create('div', 'match-results-detail', panel);
  const table = create('table', 'match-results-table', panel);
  const headRow = create('tr', '', create('thead', '', table));
  for (const heading of ['', 'Player', 'Kills', 'Deaths']) {
    create('th', '', headRow).textContent = heading;
  }
  const body = create('tbody', '', table);
  const footer = create('div', 'match-results-footer', panel);
  let shownRows = '';

  for (const element of [hud, banner, results]) {
    setVisible(element, false);
  }

  return {
    setHud: (view) => {
      setVisible(hud, view !== null);
      if (view) {
        setText(label, view.label);
        setText(clock, view.clock);
        setText(score, view.score);
        hud.dataset.urgent = view.urgent ? 'true' : 'false';
      }
    },
    setBanner: (text) => {
      setVisible(banner, text !== null);
      if (text !== null) {
        setText(banner, text);
      }
    },
    setResults: (view) => {
      setVisible(results, view !== null);
      if (!view) {
        // Styles use this to hide what the results replace.
        delete host.dataset.matchResults;
        return;
      }
      host.dataset.matchResults = 'true';
      setText(title, view.title);
      setText(detail, view.detail);
      setText(footer, view.footer);
      const key = JSON.stringify(view.rows);
      if (key === shownRows) {
        return;
      }
      shownRows = key;
      body.textContent = '';
      for (const row of view.rows) {
        const element = create('tr', row.isLocal ? 'match-results-local' : '', body);
        for (const value of [row.place, row.name, row.kills, row.deaths]) {
          create('td', '', element).textContent = String(value);
        }
      }
    }
  };
};
