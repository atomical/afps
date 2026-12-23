import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMatchClient, formatClock, type MatchPlayer } from '../../src/match/match';
import { createMatchOverlay } from '../../src/match/overlay';
import { formatPlace, rankPlayers } from '../../src/match/ranking';
import { MatchEndReason, MatchPhase, type MatchState } from '../../src/net/protocol';

const state = (overrides: Partial<MatchState> = {}): MatchState => ({
  type: 'MatchState',
  phase: MatchPhase.Live,
  serverTick: 1000,
  phaseEndTick: 1000 + 300 * 60,
  resetTick: 1000,
  killLimit: 20,
  timeLimitSeconds: 300,
  shortHanded: false,
  endReason: MatchEndReason.None,
  standings: [],
  ...overrides
});

const player = (id: string, kills: number, deaths = 0): MatchPlayer => ({
  id,
  name: id,
  kills,
  deaths,
  isLocal: id === 'me'
});

const standing = (clientId: string, place: number, kills: number, deaths = 0) => ({
  clientId,
  nickname: clientId.toUpperCase(),
  place,
  kills,
  deaths
});

const setup = () => {
  document.body.innerHTML = '<div id="app"></div>';
  let players = [player('me', 0)];
  const callbacks = { onResultsChange: vi.fn(), onResetTick: vi.fn(), onReset: vi.fn() };
  const match = createMatchClient({
    overlay: createMatchOverlay(document),
    getPlayers: () => players,
    resolvePlayerName: (id) => `name:${id}`,
    ...callbacks
  });
  match.setLocalClientId('me');
  const visible = (selector: string) => {
    const element = document.querySelector<HTMLElement>(selector)!;
    return element.dataset.visible === 'true' ? element.textContent : null;
  };
  return {
    match,
    ...callbacks,
    setPlayers: (next: MatchPlayer[]) => {
      players = next;
    },
    hud: () => visible('.match-hud'),
    clock: () => document.querySelector('.match-hud-clock')!.textContent,
    banner: () => visible('.match-banner'),
    results: () => visible('.match-results'),
    rows: () =>
      Array.from(document.querySelectorAll('.match-results tbody tr')).map((row) => row.textContent)
  };
};

describe('ranking', () => {
  it('ranks by kills, then fewer deaths, and shares places', () => {
    const ranked = rankPlayers([
      player('a', 5, 4),
      player('b', 5, 2),
      player('c', 7, 9),
      player('d', 5, 4)
    ]);
    expect(ranked.map(({ id, place }) => [id, place])).toEqual([
      ['c', 1],
      ['b', 2],
      ['a', 3],
      ['d', 3]
    ]);
  });

  it('writes places and clocks', () => {
    expect([1, 2, 3, 4, 11, 12, 13, 21, 102, 111].map(formatPlace)).toEqual([
      '1st',
      '2nd',
      '3rd',
      '4th',
      '11th',
      '12th',
      '13th',
      '21st',
      '102nd',
      '111th'
    ]);
    expect([0, 9, 60, 300].map(formatClock)).toEqual(['0:00', '0:09', '1:00', '5:00']);
  });
});

describe('match client', () => {
  let t: ReturnType<typeof setup>;
  beforeEach(() => {
    t = setup();
  });

  it('shows nothing until told, and nothing in endless mode', () => {
    t.match.update(5, 0);
    expect(t.hud()).toBeNull();
    t.match.apply(state({ phase: MatchPhase.Endless, phaseEndTick: -1, resetTick: 0 }), 0);
    t.match.update(5, 0);
    expect(t.hud()).toBeNull();
    expect(t.results()).toBeNull();
    expect(t.onResetTick).not.toHaveBeenCalled();
  });

  it('takes the clock from the server tick, not from local time', () => {
    t.match.apply(state(), 0);
    expect(t.clock()).toBe('5:00');
    // Drawing runs a little behind the server.
    t.match.update(994, 10);
    expect(t.clock()).toBe('5:00');
    t.match.update(1000 + 60 * 60, 0);
    expect(t.clock()).toBe('4:00');
    // An hour of local time without a server tick changes nothing.
    t.match.update(1000 + 60 * 60, 3_600_000);
    expect(t.clock()).toBe('4:00');
    t.match.update(1000 + 299.5 * 60, 0);
    expect(t.clock()).toBe('0:01');
    t.match.update(1000 + 400 * 60, 0);
    expect(t.clock()).toBe('0:00');
  });

  it('shows the player their place and the score to beat', () => {
    t.match.apply(state(), 0);
    t.setPlayers([player('me', 5), player('a', 7), player('b', 2)]);
    t.match.update(1000, 0);
    expect(t.hud()).toContain('2nd of 3');
    expect(t.hud()).toContain('You 5 · Leader 7 · First to 20');
    t.setPlayers([player('me', 7), player('a', 7), player('b', 2)]);
    t.match.update(1000, 0);
    expect(t.hud()).toContain('Tied 1st of 3');
    t.setPlayers([player('me', 8), player('a', 7), player('b', 2)]);
    t.match.update(1000, 0);
    expect(t.hud()).toContain('1st of 3');
    expect(t.hud()).toContain('You 8 · Next 7');
  });

  it('tells a late joiner about the match under way, for a while', () => {
    t.match.apply(state({ serverTick: 1000 + 108 * 60 }), 500);
    expect(t.banner()).toBe('Match in progress: first to 20, 3:12 left');
    t.match.update(1000 + 120 * 60, 7000);
    expect(t.banner()).toBeNull();
  });

  it('counts down the warm-up and announces the start', () => {
    t.match.apply(state({ phase: MatchPhase.Waiting, phaseEndTick: -1, resetTick: 0 }), 0);
    expect(t.hud()).toContain('Waiting for players');
    t.match.apply(
      state({ phase: MatchPhase.Warmup, serverTick: 400, phaseEndTick: 1000, resetTick: 1000 }),
      0
    );
    expect(t.clock()).toBe('10');
    t.match.update(700, 0);
    expect(t.clock()).toBe('5');
    expect(t.banner()).toBeNull();
    t.match.apply(state(), 100);
    expect(t.banner()).toBe('Go! First to 20');
  });

  it('says why the clock changed when the others have left', () => {
    t.match.apply(state({ shortHanded: true, phaseEndTick: 1000 + 15 * 60 }), 0);
    expect(t.hud()).toContain('Waiting for another player');
    expect(t.clock()).toBe('0:15');
  });

  it('shows the results with the winner and hides the rest', () => {
    t.match.apply(state(), 0);
    t.match.apply(
      state({
        phase: MatchPhase.Results,
        serverTick: 5000,
        phaseEndTick: 5720,
        resetTick: 5720,
        endReason: MatchEndReason.KillLimit,
        standings: [standing('eve', 1, 20, 3), standing('me', 2, 11, 9)]
      }),
      0
    );
    expect(t.match.isResults()).toBe(true);
    expect(t.onResultsChange).toHaveBeenLastCalledWith(true);
    expect(t.results()).toContain('EVE wins');
    expect(t.results()).toContain('Reached 20 kills');
    expect(t.results()).toContain('Next match in 12');
    expect(t.rows()).toEqual(['1EVE203', '2ME119']);
    expect(document.querySelector('.match-results-local')?.textContent).toContain('ME');
    expect(t.hud()).toBeNull();
    expect(t.banner()).toBeNull();
    t.match.update(5000 + 7 * 60, 0);
    expect(t.results()).toContain('Next match in 5');

    t.match.apply(
      state({ phase: MatchPhase.Warmup, serverTick: 5720, phaseEndTick: 6320, resetTick: 6320 }),
      0
    );
    expect(t.results()).toBeNull();
    expect(t.onResultsChange).toHaveBeenLastCalledWith(false);
  });

  it('words wins, draws and tie-breaks', () => {
    const finish = (endReason: MatchEndReason, standings: MatchState['standings']) => {
      t.match.apply(state({ phase: MatchPhase.Results, endReason, standings }), 0);
      return t.results();
    };
    expect(finish(MatchEndReason.PlayersLeft, [standing('me', 1, 2)])).toContain(
      'You winEveryone else left'
    );
    expect(
      finish(MatchEndReason.TimeLimit, [
        standing('me', 1, 4),
        standing('a', 1, 4),
        standing('b', 3, 1)
      ])
    ).toContain('DrawTime is up · ME, A');
    expect(
      finish(MatchEndReason.TimeLimit, [standing('a', 1, 4, 1), standing('me', 2, 4, 2)])
    ).toContain('level on kills, fewer deaths wins');
    expect(finish(MatchEndReason.TimeLimit, [])).toContain('Match over');
  });

  it('keeps the own row in long results, and names unknown players', () => {
    const standings = Array.from({ length: 12 }, (_, i) => standing(`p${i}`, i + 1, 12 - i));
    standings.push(standing('me', 13, 0));
    standings[0]!.nickname = '';
    t.match.apply(state({ phase: MatchPhase.Results, standings }), 0);
    expect(t.rows()).toHaveLength(9);
    expect(t.rows()[0]).toContain('name:p0');
    expect(t.rows().at(-1)).toContain('ME');
  });

  it('never treats player names as markup', () => {
    const evil = { ...standing('a', 1, 1), nickname: '<img src=x>' };
    t.match.apply(state({ phase: MatchPhase.Results, standings: [evil] }), 0);
    expect(document.querySelector('.match-results img')).toBeNull();
    expect(t.results()).toContain('<img src=x> wins');
  });

  it('announces the reset ahead of time and applies it once, when it is on screen', () => {
    t.match.apply(
      state({ phase: MatchPhase.Warmup, serverTick: 400, phaseEndTick: 1000, resetTick: 1000 }),
      0
    );
    expect(t.onResetTick).toHaveBeenLastCalledWith(1000);
    t.match.reachTick(999);
    expect(t.onReset).not.toHaveBeenCalled();
    t.match.reachTick(1000);
    t.match.apply(state(), 0);
    t.match.reachTick(1001);
    expect(t.onReset).toHaveBeenCalledTimes(1);
  });

  it('does not reset for a warm-up that was called off', () => {
    t.match.apply(state({ resetTick: 100 }), 0);
    t.match.reachTick(200);
    t.match.apply(state({ phase: MatchPhase.Warmup, resetTick: 1000, phaseEndTick: 1000 }), 0);
    t.match.apply(state({ phase: MatchPhase.Waiting, resetTick: 100, phaseEndTick: -1 }), 0);
    t.match.reachTick(1100);
    expect(t.onReset).toHaveBeenCalledTimes(1);
  });

  it('forgets everything on a new connection', () => {
    t.match.apply(state({ phase: MatchPhase.Results, resetTick: 9000 }), 0);
    t.match.clear();
    expect(t.onResultsChange).toHaveBeenLastCalledWith(false);
    expect(t.results()).toBeNull();
    expect(t.match.isResults()).toBe(false);
    // The server may have restarted, with ticks from zero.
    t.match.apply(state({ serverTick: 50, resetTick: 40 }), 0);
    t.match.reachTick(50);
    expect(t.onReset).toHaveBeenCalledTimes(1);
  });
});
