export interface RankedScore {
  kills: number;
  deaths?: number;
}

const compareScores = (a: RankedScore, b: RankedScore) =>
  b.kills - a.kills || (a.deaths ?? 0) - (b.deaths ?? 0);

/** Best first: more kills, then fewer deaths. Level players share a place. Same rule as server/src/match.cpp. */
export const rankPlayers = <T extends RankedScore & { name: string }>(players: readonly T[]) =>
  [...players]
    .sort((a, b) => compareScores(a, b) || a.name.localeCompare(b.name))
    .map((player) => ({
      ...player,
      place: players.filter((other) => compareScores(other, player) < 0).length + 1
    }));

export const formatPlace = (place: number) => {
  const lastTwo = place % 100;
  const suffix =
    lastTwo >= 11 && lastTwo <= 13 ? 'th' : (['th', 'st', 'nd', 'rd'][place % 10] ?? 'th');
  return `${place}${suffix}`;
};
