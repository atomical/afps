import { MatchEndReason, MatchPhase, type MatchState } from '../net/protocol';
import type { MatchOverlay, MatchResultsView } from './overlay';
import { formatPlace, rankPlayers } from './ranking';

const JOIN_BANNER_MS = 6000;
const START_BANNER_MS = 2500;
const URGENT_SECONDS = 10;
const MAX_RESULT_ROWS = 8;

export interface MatchPlayer {
  id: string;
  name: string;
  kills: number;
  deaths: number;
  isLocal: boolean;
}

export interface MatchClientOptions {
  overlay: MatchOverlay;
  getPlayers: () => MatchPlayer[];
  resolvePlayerName: (id: string) => string;
  /** Results were put up or taken down. */
  onResultsChange: (showing: boolean) => void;
  /** Tick the server clears everything and respawns everyone at. Usually announced before it happens. */
  onResetTick: (tick: number) => void;
  /** What is on screen has reached the reset. */
  onReset: () => void;
}

export const formatClock = (seconds: number) =>
  `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;

const describeLimits = ({ killLimit }: MatchState) =>
  killLimit > 0 ? `First to ${killLimit}` : 'Most kills wins';

export type MatchClient = ReturnType<typeof createMatchClient>;

/**
 * Shows the match the server is running. The server announces each phase once, reliably, with the tick it
 * ends at; everything on screen is worked out from that and the current server tick, so a client may join
 * at any moment and its clock cannot drift.
 */
export const createMatchClient = ({
  overlay,
  getPlayers,
  resolvePlayerName,
  onResultsChange,
  onResetTick,
  onReset
}: MatchClientOptions) => {
  let state: MatchState | null = null;
  let localId: string | null = null;
  let tickRate = 60;
  let banner: { text: string; until: number } | null = null;
  let lastReset = -1;

  const isResults = () => state?.phase === MatchPhase.Results;

  const secondsLeft = (tick: number | null) => {
    if (!state || state.phaseEndTick < 0) {
      return null;
    }
    // What is drawn runs a little behind the server, so it may still be before the phase began.
    const now = Math.max(tick ?? 0, state.serverTick);
    return Math.max(0, Math.ceil((state.phaseEndTick - now) / tickRate - 1e-6));
  };

  const buildResults = (current: MatchState, seconds: number | null): MatchResultsView => {
    const rows = current.standings.map((standing) => ({
      place: standing.place,
      name: standing.nickname || resolvePlayerName(standing.clientId),
      kills: standing.kills,
      deaths: standing.deaths,
      isLocal: standing.clientId === localId
    }));
    const winners = rows.filter((row) => row.place === 1);
    const winner = winners.length === 1 ? winners[0]! : null;
    const won = winner?.isLocal ? 'You win' : winner ? `${winner.name} wins` : 'Draw';
    let detail = '';
    if (current.endReason === MatchEndReason.KillLimit) {
      detail = `Reached ${current.killLimit} kills`;
    } else if (current.endReason === MatchEndReason.TimeLimit) {
      detail = 'Time is up';
    } else if (current.endReason === MatchEndReason.PlayersLeft) {
      detail = 'Everyone else left';
    }
    if (winners.length > 1) {
      detail += ` · ${winners.map((row) => row.name).join(', ')}`;
    } else if (winner && rows.some((row) => row !== winner && row.kills === winner.kills)) {
      detail += ' · level on kills, fewer deaths wins';
    }
    return {
      title: winners.length === 0 ? 'Match over' : won,
      detail,
      rows: rows.filter((row, index) => index < MAX_RESULT_ROWS || row.isLocal),
      footer: seconds === null ? '' : `Next match in ${seconds}`
    };
  };

  const render = (tick: number | null, nowMs: number) => {
    if (!state || state.phase === MatchPhase.Endless) {
      overlay.setHud(null);
      overlay.setBanner(null);
      overlay.setResults(null);
      return;
    }
    const seconds = secondsLeft(tick);
    if (isResults()) {
      overlay.setHud(null);
      overlay.setBanner(null);
      overlay.setResults(buildResults(state, seconds));
      return;
    }
    overlay.setResults(null);
    overlay.setBanner(banner && nowMs < banner.until ? banner.text : null);
    if (state.phase === MatchPhase.Waiting) {
      overlay.setHud({
        label: 'Waiting for players',
        clock: '',
        score: 'Practise while you wait',
        urgent: false
      });
      return;
    }
    if (state.phase === MatchPhase.Warmup) {
      overlay.setHud({
        label: 'Match starts in',
        clock: String(seconds ?? 0),
        score: `Warm-up · ${describeLimits(state)}`,
        urgent: (seconds ?? 0) <= 3
      });
      return;
    }
    const ranked = rankPlayers(getPlayers());
    const own = ranked.find((player) => player.isLocal);
    const rival = ranked.find((player) => !player.isLocal);
    let label = describeLimits(state);
    if (state.shortHanded) {
      label = 'Waiting for another player';
    } else if (own && ranked.length > 1) {
      const tied = ranked.some((player) => player !== own && player.place === own.place);
      label = `${tied ? 'Tied ' : ''}${formatPlace(own.place)} of ${ranked.length}`;
    }
    const scores = [`You ${own?.kills ?? 0}`];
    if (rival) {
      scores.push(`${rival.place < (own?.place ?? Infinity) ? 'Leader' : 'Next'} ${rival.kills}`);
    }
    if (state.killLimit > 0) {
      scores.push(`First to ${state.killLimit}`);
    }
    overlay.setHud({
      label,
      clock: seconds === null ? '' : formatClock(seconds),
      score: scores.join(' · '),
      urgent: seconds !== null && seconds <= URGENT_SECONDS
    });
  };

  return {
    isResults,
    setLocalClientId: (id: string | null) => {
      localId = id;
    },
    setTickRate: (rate: number) => {
      if (Number.isFinite(rate) && rate > 0) {
        tickRate = rate;
      }
    },
    apply: (next: MatchState, nowMs: number) => {
      const previous = state;
      const wasResults = isResults();
      state = next;
      if (next.phase === MatchPhase.Live && previous?.phase !== MatchPhase.Live) {
        const seconds = secondsLeft(null);
        const left = seconds === null ? '' : `, ${formatClock(seconds)} left`;
        banner = previous
          ? { text: `Go! ${describeLimits(next)}`, until: nowMs + START_BANNER_MS }
          : {
              text: `Match in progress: ${describeLimits(next).toLowerCase()}${left}`,
              until: nowMs + JOIN_BANNER_MS
            };
      } else if (next.phase !== MatchPhase.Live) {
        banner = null;
      }
      if (next.phase !== MatchPhase.Endless) {
        onResetTick(next.resetTick);
      }
      if (isResults() !== wasResults) {
        onResultsChange(isResults());
      }
      render(next.serverTick, nowMs);
    },
    /** Call before anything that happened at this tick is shown. */
    reachTick: (tick: number | null) => {
      if (state && state.phase !== MatchPhase.Endless && tick !== null) {
        if (tick >= state.resetTick && state.resetTick > lastReset) {
          lastReset = state.resetTick;
          onReset();
        }
      }
    },
    update: render,
    /** Forgets the match, for a new connection. */
    clear: () => {
      const wasResults = isResults();
      state = null;
      localId = null;
      banner = null;
      lastReset = -1;
      if (wasResults) {
        onResultsChange(false);
      }
      render(null, 0);
    }
  };
};
