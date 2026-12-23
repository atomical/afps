/**
 * Street plan, houses and cover for the default map. Integer random draws only, so the C++
 * twin (server/src/arena_layout.cpp) produces the same arena; keep both in sync.
 *
 * The arena is a grid of 6 m cells. Two streets run each way; every other cell is either a
 * house facing a street or a lot with cover. Solid things stay within COVER_REACH of their
 * cell centre, so there is always a way through between lots, and never on a street cell.
 */
export type CoverPiece = {
  file: string;
  /** Scene units from the arena centre. */
  x: number;
  y: number;
  quarterTurns: number;
  scale: number;
};

export interface ArenaLayout {
  gridRadius: number;
  isRoad: (x: number, y: number) => boolean;
  /** In pickup order: the first four carry health, the last two weapons. */
  houses: Array<[number, number]>;
  cover: CoverPiece[];
}

/** Scene units per cell; 6 m once the map scale (2.5) is applied. */
export const ARENA_TILE_SIZE = 2.4;
export const HOUSE_SCALE = 1.3;
const HOUSE_CHANCE_PERCENT = 52;
const MIN_HOUSES = 8;

export const TALL_FENCE_SCALE = 2.9; // 1.9 m: hides a standing player
export const LOW_FENCE_SCALE = 1.35; // 0.9 m: hides a crouched player, can be jumped
export const BARRIER_SCALE = 3; // 0.9 m
export const TREE_SCALE = 2.3; // foliage of the large tree starts above head height
export const PLANTER_SCALE = 2.2;

const FENCE = 'fence.glb';
const TREE_LARGE = 'tree-large.glb';
const TREE_SMALL = 'tree-small.glb';
const PLANTER = 'planter.glb';
const BARRIER = 'roads/construction-barrier.glb';

type TemplatePiece = readonly [file: string, x: number, y: number, quarterTurns: number, scale: number];

// Offsets in scene units (0.4 = 1 m). Gaps are either too narrow to enter or over 1.2 m wide.
const COVER_TEMPLATES: ReadonlyArray<readonly TemplatePiece[]> = [
  // Walled corner with a barrier across the open side.
  [
    [FENCE, 0, -0.62, 0, TALL_FENCE_SCALE],
    [FENCE, -0.62, 0.06, 1, TALL_FENCE_SCALE],
    [BARRIER, 0.44, 0.48, 1, BARRIER_SCALE]
  ],
  // Two walls to weave between.
  [
    [FENCE, -0.14, -0.52, 0, TALL_FENCE_SCALE],
    [FENCE, 0.14, 0.52, 0, TALL_FENCE_SCALE]
  ],
  // Trees around a planter.
  [
    [TREE_SMALL, -0.6, -0.5, 0, TREE_SCALE],
    [TREE_LARGE, 0.6, -0.56, 1, TREE_SCALE],
    [TREE_SMALL, 0.56, 0.56, 1, TREE_SCALE],
    [PLANTER, -0.36, 0.5, 0, PLANTER_SCALE]
  ],
  // Road works: a chest-high line and a flank.
  [
    [BARRIER, -0.4, -0.5, 1, BARRIER_SCALE],
    [BARRIER, 0.36, -0.5, 1, BARRIER_SCALE],
    [BARRIER, 0, 0.5, 1, BARRIER_SCALE],
    [TREE_LARGE, -0.68, 0.6, 0, TREE_SCALE]
  ],
  // Front garden: low fence, wall behind.
  [
    [FENCE, -0.27, -0.66, 0, LOW_FENCE_SCALE],
    [FENCE, 0.27, -0.66, 0, LOW_FENCE_SCALE],
    [FENCE, 0, 0.5, 0, TALL_FENCE_SCALE],
    [TREE_SMALL, -0.62, -0.06, 0, TREE_SCALE]
  ]
];

class LayoutRng {
  private state: number;

  constructor(seed: number) {
    // Mixed first, so that neighbouring seeds do not start with similar draws.
    let x = Math.imul((seed ^ 0x9e3779b9) >>> 0, 0x85ebca6b) >>> 0;
    x = (x ^ (x >>> 13)) >>> 0;
    x = Math.imul(x, 0xc2b2ae35) >>> 0;
    x = (x ^ (x >>> 16)) >>> 0;
    this.state = x === 0 ? 1 : x;
  }

  pick(count: number) {
    let x = this.state;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    x >>>= 0;
    this.state = x === 0 ? 1 : x;
    return this.state % count;
  }
}

const rotateOffset = (x: number, y: number, quarterTurns: number): [number, number] => {
  if (quarterTurns === 1) return [y, -x];
  if (quarterTurns === 2) return [-x, -y];
  if (quarterTurns === 3) return [-y, x];
  return [x, y];
};

const quadrantOf = (x: number, y: number) => (x < 0 ? 0 : 1) + (y < 0 ? 0 : 2);

export const planArena = (seed: number, arenaHalfSize: number): ArenaLayout => {
  const radius = Math.max(4, Math.min(Math.floor(arenaHalfSize / 6 - 0.5), 12));
  const size = radius * 2 + 1;
  const rng = new LayoutRng(seed >>> 0);
  const roads = new Uint8Array(size * size);
  const at = (x: number, y: number) => (y + radius) * size + (x + radius);
  const inside = (x: number, y: number) => Math.abs(x) <= radius && Math.abs(y) <= radius;
  const isRoad = (x: number, y: number) => inside(x, y) && roads[at(x, y)] === 1;

  const pickStreets = (): [number, number] => {
    const low = -(1 + rng.pick(radius - 1));
    const high = 1 + rng.pick(radius - 1);
    return high - low < 3 ? [low, high + 1] : [low, high];
  };
  const [west, east] = pickStreets();
  const [south, north] = pickStreets();
  // Every street may stop at its first or last crossing, which ends long views at a house.
  const layStreet = (first: number, last: number, mark: (along: number) => void) => {
    const cut = rng.pick(3);
    const from = cut === 1 ? first : -radius;
    const to = cut === 2 ? last : radius;
    for (let along = from; along <= to; along += 1) {
      mark(along);
    }
  };
  for (const x of [west, east]) {
    layStreet(south, north, (y) => {
      roads[at(x, y)] = 1;
    });
  }
  for (const y of [south, north]) {
    layStreet(west, east, (x) => {
      roads[at(x, y)] = 1;
    });
  }

  const besideRoad = (x: number, y: number) =>
    isRoad(x + 1, y) || isRoad(x - 1, y) || isRoad(x, y + 1) || isRoad(x, y - 1);
  const isHouse = new Uint8Array(size * size);
  const lots: Array<[number, number]> = [];
  for (let y = -radius; y <= radius; y += 1) {
    for (let x = -radius; x <= radius; x += 1) {
      if (isRoad(x, y)) {
        continue;
      }
      lots.push([x, y]);
      const roll = rng.pick(100);
      if (besideRoad(x, y) && roll < HOUSE_CHANCE_PERCENT) {
        isHouse[at(x, y)] = 1;
      }
    }
  }
  const streetLots = lots.filter(([x, y]) => besideRoad(x, y));
  for (let quadrant = 0; quadrant < 4; quadrant += 1) {
    const own = streetLots.filter(([x, y]) => quadrantOf(x, y) === quadrant);
    if (own.length > 0 && !own.some(([x, y]) => isHouse[at(x, y)] === 1)) {
      const [x, y] = own[rng.pick(own.length)]!;
      isHouse[at(x, y)] = 1;
    }
  }
  let houseCount = isHouse.reduce((sum, entry) => sum + entry, 0);
  for (const [x, y] of streetLots) {
    if (houseCount >= MIN_HOUSES) {
      break;
    }
    if (isHouse[at(x, y)] === 0) {
      isHouse[at(x, y)] = 1;
      houseCount += 1;
    }
  }

  const cover: CoverPiece[] = [];
  let previous = -1;
  for (const [x, y] of lots) {
    if (isHouse[at(x, y)] === 1) {
      continue;
    }
    let index = rng.pick(COVER_TEMPLATES.length);
    if (index === previous) {
      index = (index + 1) % COVER_TEMPLATES.length;
    }
    previous = index;
    const turns = rng.pick(4);
    for (const [file, offsetX, offsetY, quarterTurns, scale] of COVER_TEMPLATES[index]!) {
      const [dx, dy] = rotateOffset(offsetX, offsetY, turns);
      cover.push({
        file,
        x: x * ARENA_TILE_SIZE + dx,
        y: y * ARENA_TILE_SIZE + dy,
        quarterTurns: (quarterTurns + turns) & 3,
        scale
      });
    }
  }

  // One health house per quarter of the map, two weapon houses near the middle on opposite sides.
  const free = lots.filter(([x, y]) => isHouse[at(x, y)] === 1);
  const takeNearest = (
    targetX: number,
    targetY: number,
    allowed: (x: number, y: number) => boolean
  ): [number, number] | null => {
    let best = -1;
    let bestDistance = Number.POSITIVE_INFINITY;
    free.forEach(([x, y], index) => {
      const distance = (x - targetX) * (x - targetX) + (y - targetY) * (y - targetY);
      if (allowed(x, y) && distance < bestDistance) {
        best = index;
        bestDistance = distance;
      }
    });
    return best < 0 ? null : free.splice(best, 1)[0]!;
  };
  const anywhere = () => true;
  const health: Array<[number, number]> = [];
  const corner = radius - 1;
  for (let quadrant = 0; quadrant < 4; quadrant += 1) {
    const targetX = quadrant % 2 === 0 ? -corner : corner;
    const targetY = quadrant < 2 ? -corner : corner;
    const house =
      takeNearest(targetX, targetY, (x, y) => quadrantOf(x, y) === quadrant) ??
      takeNearest(targetX, targetY, anywhere);
    if (house) {
      health.push(house);
    }
  }
  const weapons: Array<[number, number]> = [];
  const first = takeNearest(0, 0, anywhere);
  if (first) {
    weapons.push(first);
    const second =
      takeNearest(0, 0, (x, y) => x * first[0] + y * first[1] <= 0) ?? takeNearest(0, 0, anywhere);
    if (second) {
      weapons.push(second);
    }
  }
  // Weapons are handed out from the end of the list.
  return { gridRadius: radius, isRoad, houses: [...health, ...free, ...weapons.reverse()], cover };
};
