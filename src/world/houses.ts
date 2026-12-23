import * as THREE from 'three';
import { orientedBounds, type Point } from './geo';
import { inside, indexPolygon } from './polygon';

type Vertex = [number, number, number];
type Door = { face: Point; width: number; ground: number; height: number };
export type NeighbourTest = (point: Point) => boolean;

const bay = 3.4;
const storey = 3.1;

const signedArea = (ring: readonly Point[]) =>
  ring.reduce((sum, a, i) => {
    const b = ring[(i + 1) % ring.length];
    return sum + a[0] * b[1] - b[0] * a[1];
  }, 0) / 2;

function open(ring: readonly Point[]) {
  return ring.filter((p, i) => {
    const q = ring[(i + 1) % ring.length];
    return Math.hypot(p[0] - q[0], p[1] - q[1]) > 0.02;
  });
}

/** Rings wound so the building always lies to the left of each edge. */
function wound(points: readonly Point[], holes: readonly Point[][]) {
  return [points, ...holes].map((source, i) => {
    const ring = open(source);
    const positive = signedArea(ring) > 0;
    return positive === (i === 0) ? ring : ring.reverse();
  });
}

function surface(vertices: number[], uvs?: number[]) {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute(
    'position',
    new THREE.Float32BufferAttribute(vertices, 3),
  );
  if (uvs)
    geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geometry.computeVertexNormals();
  return geometry;
}

const quad = (target: number[], a: Vertex, b: Vertex, c: Vertex, d: Vertex) =>
  target.push(...a, ...b, ...c, ...a, ...c, ...d);

/** Share of the footprint's oriented bounds that it actually covers. */
export function footprintFill(points: readonly Point[]) {
  const frame = orientedBounds(points);
  return Math.abs(signedArea(open(points))) / (frame.width * frame.depth);
}

/** A party wall is shared with a neighbour, so it has no windows or eaves. */
export function partyWall(a: Point, b: Point, neighbour: NeighbourTest) {
  const dx = b[0] - a[0],
    dz = b[1] - a[1],
    length = Math.hypot(dx, dz);
  return [0.25, 0.5, 0.75].every((t) =>
    neighbour([
      a[0] + dx * t + (dz / length) * 0.35,
      a[1] + dz * t - (dx / length) * 0.35,
    ]),
  );
}

/** Terraced houses run their ridge along the street, between party walls. */
export function ridgeAcross(
  points: readonly Point[],
  neighbour: NeighbourTest,
) {
  const frame = orientedBounds(points);
  if (frame.width > 26 || frame.width < frame.depth * 1.08) return false;
  const shared = [0, 0],
    total = [0, 0];
  const [ring] = wound(points, []);
  ring.forEach((a, i) => {
    const b = ring[(i + 1) % ring.length];
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const along = Math.abs(
      ((b[0] - a[0]) * frame.axis[0] + (b[1] - a[1]) * frame.axis[1]) / length,
    );
    const side = along > 0.7 ? 0 : 1;
    total[side] += length;
    if (partyWall(a, b, neighbour)) shared[side] += length;
  });
  const share = (side: number) => shared[side] / (total[side] || 1);
  return share(0) >= 0.4 && share(0) > share(1);
}

const crosses = (a: Point, b: Point, c: Point, d: Point) => {
  const turn = (p: Point, q: Point, r: Point) =>
    (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  return (
    turn(a, b, c) * turn(a, b, d) < -1e-9 &&
    turn(c, d, a) * turn(c, d, b) < -1e-9
  );
};

/**
 * Pitched eaves following every wall of an angled or courtyard footprint, with
 * gable ends against its neighbours. Null when the plan is too intricate.
 */
export function perimeterRoof(
  points: readonly Point[],
  holes: readonly Point[][],
  base: number,
  neighbour: NeighbourTest,
) {
  const rings = wound(points, holes);
  const party = rings.map((ring) =>
    ring.map((a, i) => partyWall(a, ring[(i + 1) % ring.length], neighbour)),
  );
  const outline = [...rings[0], rings[0][0]];
  for (const depth of [4.4, 3.4, 2.5, 1.7, 1.1]) {
    const inset = rings.map((ring, r) =>
      ring.map((p, i): Point => {
        const before = (i + ring.length - 1) % ring.length;
        const normal = (a: Point, b: Point): Point => {
          const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
          return [-(b[1] - a[1]) / length, (b[0] - a[0]) / length];
        };
        const m = normal(ring[before], p),
          n = normal(p, ring[(i + 1) % ring.length]);
        const u = party[r][before] ? 0 : depth,
          v = party[r][i] ? 0 : depth;
        const turn = m[0] * n[1] - m[1] * n[0];
        if (Math.abs(turn) < 0.2) {
          const reach = Math.max(u, v);
          return [p[0] + n[0] * reach, p[1] + n[1] * reach];
        }
        return [
          p[0] + (u * n[1] - v * m[1]) / turn,
          p[1] + (v * m[0] - u * n[0]) / turn,
        ];
      }),
    );
    const edges = inset.flatMap((ring) =>
      ring.map((a, i) => [a, ring[(i + 1) % ring.length]] as const),
    );
    const forward = inset.every((ring, r) =>
      ring.every((a, i) => {
        const j = (i + 1) % ring.length,
          p = rings[r][i],
          q = rings[r][j];
        return (
          (ring[j][0] - a[0]) * (q[0] - p[0]) +
            (ring[j][1] - a[1]) * (q[1] - p[1]) >
            0 && Math.hypot(a[0] - p[0], a[1] - p[1]) < depth * 2.6
        );
      }),
    );
    if (
      !forward ||
      edges.some(([a, b], i) =>
        edges.slice(i + 1).some(([c, d]) => crosses(a, b, c, d)),
      ) ||
      inset[0].some((p) => {
        const middle = inset[0].reduce(
          (sum, q) => [sum[0] + q[0], sum[1] + q[1]] as Point,
          [0, 0] as Point,
        );
        const nudge = 0.02;
        const x = p[0] + (middle[0] / inset[0].length - p[0]) * nudge,
          z = p[1] + (middle[1] / inset[0].length - p[1]) * nudge;
        return !inside(p, outline) && !inside([x, z], outline);
      })
    )
      continue;
    const top = base + depth * 0.8;
    const slopes: number[] = [],
      gables: number[] = [],
      deck: number[] = [];
    rings.forEach((ring, r) =>
      ring.forEach((a, i) => {
        const j = (i + 1) % ring.length,
          b = ring[j];
        quad(
          party[r][i] ? gables : slopes,
          [a[0], base, a[1]],
          [inset[r][i][0], top, inset[r][i][1]],
          [inset[r][j][0], top, inset[r][j][1]],
          [b[0], base, b[1]],
        );
      }),
    );
    const outlines = inset.map((ring) =>
      ring.map(([x, z]) => new THREE.Vector2(x, z)),
    );
    const flat = inset.flat();
    for (const [a, b, c] of THREE.ShapeUtils.triangulateShape(
      outlines[0],
      outlines.slice(1),
    ))
      for (const k of [a, c, b]) deck.push(flat[k][0], top, flat[k][1]);
    return {
      slopes: surface(slopes),
      gables: surface(gables),
      deck: surface(deck),
      height: depth * 0.8,
    };
  }
  return null;
}

/** Level roof covering, recessed behind a parapet. */
export function levelRoof(
  points: readonly Point[],
  holes: readonly Point[][],
  level: number,
) {
  const rings = wound(points, holes);
  const outlines = rings.map((ring) =>
    ring.map(([x, z]) => new THREE.Vector2(x, z)),
  );
  const flat = rings.flat();
  const vertices: number[] = [];
  for (const [a, b, c] of THREE.ShapeUtils.triangulateShape(
    outlines[0],
    outlines.slice(1),
  ))
    for (const k of [a, c, b]) vertices.push(flat[k][0], level, flat[k][1]);
  return surface(vertices);
}

/**
 * Walls with one painted window bay per texture cell, blank along party walls
 * and below ground, plus a projecting cornice.
 */
export function houseWalls(
  points: readonly Point[],
  holes: readonly Point[][],
  options: {
    seed: number;
    ground: number;
    bottom: number;
    top: number;
    neighbour: NeighbourTest;
    sample: (x: number, z: number) => number;
    door?: Door;
  },
) {
  const { seed, ground, bottom, top, neighbour, sample, door } = options;
  const floors = Math.max(1, Math.round((top - ground) / storey));
  const height = (top - ground) / floors;
  const windows: number[] = [],
    uvs: number[] = [],
    plain: number[] = [],
    cornice: number[] = [];
  wound(points, holes).forEach((ring, r) =>
    ring.forEach((a, i) => {
      const b = ring[(i + 1) % ring.length];
      const dx = b[0] - a[0],
        dz = b[1] - a[1],
        length = Math.hypot(dx, dz);
      const at = (t: number, y: number, out = 0): Vertex => [
        a[0] + dx * t + (dz / length) * out,
        y,
        a[1] + dz * t - (dx / length) * out,
      ];
      const wall = (t0: number, t1: number, y0: number, y1: number) => {
        if (y1 - y0 > 0.001)
          quad(plain, at(t0, y0), at(t0, y1), at(t1, y1), at(t1, y0));
      };
      const shared = partyWall(a, b, neighbour);
      if (!shared) {
        const [low, high] = [top - 0.32, top + 0.04];
        quad(
          cornice,
          at(0, low),
          at(0, low, 0.22),
          at(1, low, 0.22),
          at(1, low),
        );
        quad(
          cornice,
          at(0, low, 0.22),
          at(0, high, 0.22),
          at(1, high, 0.22),
          at(1, low, 0.22),
        );
        quad(
          cornice,
          at(0, high, 0.22),
          at(0, high),
          at(1, high),
          at(1, high, 0.22),
        );
      }
      if (length < 2.3 || height < 2.2 || shared) {
        wall(0, 1, bottom, top);
        return;
      }
      const soil = Math.max(
        ...[0, 0.5, 1].map((t) => {
          const [x, , z] = at(t, 0, 0.3);
          return sample(x, z);
        }),
      );
      const first = Math.min(
        floors,
        Math.ceil((soil - 0.45 - ground) / height),
      );
      const bays = Math.max(1, Math.round(length / bay));
      const doorAlong = door
        ? ((door.face[0] - a[0]) * dx + (door.face[1] - a[1]) * dz) / length
        : 0;
      const doorHere =
        door &&
        Math.abs((door.face[0] - a[0]) * dz - (door.face[1] - a[1]) * dx) /
          length <
          0.1 &&
        doorAlong > 0 &&
        doorAlong < length;
      const start = ground + first * height;
      wall(0, 1, bottom, start);
      const offset = Math.abs(seed + i * 7 + r * 3) % 4;
      const paint = (
        from: number,
        to: number,
        floor: number,
        upper: number,
      ) => {
        if (from === to || floor === upper) return;
        const [t0, t1] = [from / bays, to / bays];
        const [y0, y1] = [ground + floor * height, ground + upper * height];
        quad(windows, at(t0, y0), at(t0, y1), at(t1, y1), at(t1, y0));
        // Ring edges keep the house on their left, so u runs right to left.
        const [u0, u1] = [(offset - from) / 4, (offset - to) / 4];
        const [v0, v1] = [floor / 4, upper / 4];
        uvs.push(u0, v0, u0, v1, u1, v1, u0, v0, u1, v1, u1, v0);
      };
      if (!doorHere) {
        paint(0, bays, first, floors);
        return;
      }
      const reach = door.width / 2 + 0.75;
      const cell = length / bays;
      const left = Math.max(0, Math.floor((doorAlong - reach) / cell + 0.2)),
        right = Math.min(bays, Math.ceil((doorAlong + reach) / cell - 0.2));
      const above = Math.max(
        first,
        Math.min(
          floors,
          Math.ceil((door.ground + door.height - 0.6 - ground) / height),
        ),
      );
      paint(0, left, first, floors);
      paint(right, bays, first, floors);
      paint(left, right, above, floors);
      wall(left / bays, right / bays, start, ground + above * height);
    }),
  );
  return {
    windows: surface(windows, uvs),
    plain: surface(plain),
    cornice: surface(cornice),
  };
}

/** Finds whether a point is inside any other indexed footprint. */
export function neighbourIndex(
  footprints: readonly {
    id: number;
    points: readonly Point[];
    holes: readonly Point[][];
  }[],
) {
  const cells = new Map<string, (typeof footprints)[number][]>();
  for (const footprint of footprints) {
    [footprint.points, ...footprint.holes].forEach(indexPolygon);
    const xs = footprint.points.map((p) => p[0]),
      zs = footprint.points.map((p) => p[1]);
    for (
      let col = Math.floor(Math.min(...xs) / 30);
      col <= Math.floor(Math.max(...xs) / 30);
      col++
    )
      for (
        let row = Math.floor(Math.min(...zs) / 30);
        row <= Math.floor(Math.max(...zs) / 30);
        row++
      ) {
        const key = `${col},${row}`;
        const cell = cells.get(key) ?? [];
        cell.push(footprint);
        cells.set(key, cell);
      }
  }
  return (point: Point, except?: number) =>
    (
      cells.get(`${Math.floor(point[0] / 30)},${Math.floor(point[1] / 30)}`) ??
      []
    ).some(
      ({ id, points, holes }) =>
        id !== except &&
        inside(point, points) &&
        !holes.some((hole) => inside(point, hole)),
    );
}
