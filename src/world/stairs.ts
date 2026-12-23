import * as THREE from 'three';
import {
  casemateUphillExit,
  featureElevation,
  inRiver,
  onExposedRampartBank,
  pathWidth,
  paths,
  projectRoute,
  retainedStreetAreas,
  stairFlights,
  standingElevation,
  type Feature,
  type Point,
} from './geo';
import type { MaterialKind } from './materials';
import { makeFence } from './architecture';
import { onHillDetail } from './landscape';
import { ribbonEdges } from './surfaces';

/** A step is level; a hillside bench climbs from `from` to `level`. */
type Tread = { start: number; end: number; from: number; level: number };
export type MappedStair = {
  feature: Feature;
  width: number;
  length: number;
  low: number;
  treads: Tread[];
};

const lift = 0.055;
/** Risers stay climbable even where the survey smooths a steep bank. */
const minimumRiser = 0.1,
  maximumRiser = 0.2;

function along(points: readonly Point[], distance: number): Point {
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1],
      b = points[i];
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (distance <= length || i === points.length - 1) {
      const t = length ? Math.min(1, distance / length) : 0;
      return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
    }
    distance -= length;
  }
  return points[0];
}

export function mapStair(
  feature: Feature,
  ground = (point: Point) => featureElevation(feature, point),
): MappedStair | undefined {
  const width = pathWidth(feature);
  const first = ground(feature.points[0]),
    last = ground(feature.points[feature.points.length - 1]);
  const points = first <= last ? feature.points : [...feature.points].reverse();
  const low = Math.min(first, last),
    rise = Math.abs(last - first);
  // The survey records these as level ground, so they stay ordinary paving.
  if (rise < minimumRiser * 2) return;
  let length = 0;
  for (let i = 1; i < points.length; i++)
    length += Math.hypot(
      points[i][0] - points[i - 1][0],
      points[i][1] - points[i - 1][1],
    );
  const samples = Math.max(8, Math.ceil(length / 0.25));
  const profile: number[] = [];
  let crest = low;
  const edges = ribbonEdges(
    Array.from({ length: samples + 1 }, (_, i) =>
      along(points, (length * i) / samples),
    ),
    width,
  );
  for (const [i, edge] of edges.entries()) {
    const level = ground(along(points, (length * i) / samples));
    // Treads clear the uphill side of a crossfall so the bank stays outside.
    const uphill = Math.min(
      level + 0.6,
      Math.max(level, ground(edge.left), ground(edge.right)),
    );
    crest = Math.min(low + rise, Math.max(crest, uphill));
    // A flight cannot bridge a gully or tunnel through a bank.
    if (Math.abs(crest - level) > 2.2) return;
    profile.push(crest);
  }
  const mapped = Number(feature.tags.step_count) || rise / 0.165;
  const count = Math.max(
    Math.ceil(rise / maximumRiser),
    Math.round(Math.min(rise / minimumRiser, mapped)),
  );
  const riser = rise / count;
  const edgesAlong: number[] = [];
  for (let i = 1; i <= samples; i++)
    while (
      edgesAlong.length < count - 1 &&
      profile[i] > low + (edgesAlong.length + 1) * riser + 1e-6
    ) {
      const previous = profile[i - 1];
      const t =
        (low + (edgesAlong.length + 1) * riser - previous) /
        (profile[i] - previous);
      edgesAlong.push((length * (i - 1 + Math.max(0, t))) / samples);
    }
  while (edgesAlong.length < count - 1) edgesAlong.push(length);
  // Every tread keeps some depth, spread downhill so none sinks into the bank.
  const depth = Math.min(0.18, (length / count) * 0.7);
  for (let i = edgesAlong.length - 1; i >= 0; i--)
    edgesAlong[i] = Math.min(
      edgesAlong[i],
      (edgesAlong[i + 1] ?? length) - depth,
    );
  for (let i = 0; i < edgesAlong.length; i++)
    edgesAlong[i] = Math.max(
      edgesAlong[i],
      (i ? edgesAlong[i - 1] : 0) + depth,
    );
  const treads: Tread[] = [];
  let start = 0;
  for (const [i, end] of edgesAlong.entries()) {
    const level = low + (i + 1) * riser;
    treads.push({ start, end, from: level, level });
    start = end;
  }
  // Some flights cross a crest before their mapped end.
  const top = low + rise,
    spans = Math.max(1, Math.round(length - start));
  let from = top;
  for (let i = 1; i <= spans; i++) {
    const end = start + ((length - start) * i) / spans;
    const level = i < spans ? Math.max(top, ground(along(points, end))) : top;
    const previous = treads[treads.length - 1];
    if (i > 1 && from === top && level === top) previous.end = end;
    else
      treads.push({
        start: start + ((length - start) * (i - 1)) / spans,
        end,
        from,
        level,
      });
    from = level;
  }
  return {
    feature: { ...feature, points },
    width,
    length,
    low,
    treads,
  };
}

const flights = paths.flatMap((feature) => {
  if (
    feature.tags.highway !== 'steps' ||
    feature.id === casemateUphillExit.stairs.id ||
    stairFlights.some((flight) => flight.feature.id === feature.id) ||
    (feature.tags.bridge && feature.points.some(inRiver))
  )
    return [];
  const stair = mapStair(feature);
  return stair ? [stair] : [];
});

const streets = ['pedestrian', 'service', 'residential', 'living_street'];
/** The street through the fortress has its own photographed profile. */
const surveyedStreets = new Set([
  4646722, 587280816, 5016653, 494921190, 494921191, 494921198, 494921210,
  370193785, 370193790, 139507049, 494921219, 183917802, 542667857, 542667859,
  28811765, 28811766, 754190639, 494921186, 1234076196,
]);
const steepest = 0.7;
const shortestRun = 8;
/**
 * Levels a path across a hillside too tilted for draped paving. Stretches that
 * would climb rock are left out whole, so no scraps of paving remain on it.
 */
export function mapBench(
  feature: Feature,
  linking = false,
  crossesRock = true,
): MappedStair[] | undefined {
  const { points } = feature;
  const width = pathWidth(feature);
  let length = 0;
  for (let i = 1; i < points.length; i++)
    length += Math.hypot(
      points[i][0] - points[i - 1][0],
      points[i][1] - points[i - 1][1],
    );
  const count = Math.max(2, Math.ceil(length));
  const spacing = length / count;
  const stops = Array.from({ length: count + 1 }, (_, i) =>
    along(points, spacing * i),
  );
  const ground = (point: Point) => featureElevation(feature, point);
  const crossfall = streets.includes(feature.tags.highway ?? '') ? 0.04 : 0.15;
  const centres = stops.map(ground);
  const exposed = stops.map((stop) => onExposedRampartBank(stop));
  let broken = 0;
  let levels = ribbonEdges(stops, width).map(({ left, right }, i) => {
    const level = centres[i];
    const sides = [ground(left), ground(right)];
    if (
      exposed[i] ||
      (i && Math.abs(level - centres[i - 1]) / spacing > 0.45) ||
      Math.max(...sides.map((side) => Math.abs(side - level))) >
        0.16 + width * crossfall
    )
      broken++;
    return i && i < count
      ? Math.min(level + 0.6, Math.max(level, ...sides))
      : level;
  });
  const nearby = points.every((point) => onHillDetail(...point));
  const share =
    feature.tags.footway === 'sidewalk' || !nearby
      ? 0.4
      : streets.includes(feature.tags.highway ?? '')
        ? 0.2
        : 0.08;
  if (!linking && broken < Math.max(2, count * share)) return;
  for (let pass = 0; pass < 3; pass++) {
    const before = levels;
    levels = before.map((level, i) =>
      i && i < count ? (before[i - 1] + level * 2 + before[i + 1]) / 4 : level,
    );
  }
  const passable = levels.map(
    (level, i) =>
      !i ||
      (Math.abs(level - levels[i - 1]) / spacing <= steepest &&
        (crossesRock || !(exposed[i] || exposed[i - 1]))),
  );
  const whole = passable.every(Boolean);
  if (!whole && !nearby) return;
  const runs: MappedStair[] = [];
  // Stubs of a path that mostly crosses bare rock would lead nowhere.
  if (!whole && exposed.filter(Boolean).length > count * 0.4) return runs;
  for (let first = 0; first < count; ) {
    let last = first;
    while (
      last < count &&
      passable[last + 1] &&
      (whole || !(exposed[last] || exposed[last + 1]))
    )
      last++;
    const run = (last - first) * spacing;
    // A stretch with a gap at both ends would be an island on the slope.
    if (whole || (run >= shortestRun && (!first || last === count))) {
      const from = first;
      const bends: Point[] = [];
      let distance = 0;
      for (let i = 1; i < points.length - 1; i++) {
        distance += Math.hypot(
          points[i][0] - points[i - 1][0],
          points[i][1] - points[i - 1][1],
        );
        if (
          distance > from * spacing + 1e-6 &&
          distance < last * spacing - 1e-6
        )
          bends.push(points[i]);
      }
      runs.push({
        feature: whole
          ? feature
          : { ...feature, points: [stops[from], ...bends, stops[last]] },
        width,
        length: run,
        low: levels[from],
        treads: levels.slice(from + 1, last + 1).map((level, i) => ({
          start: spacing * i,
          end: spacing * (i + 1),
          from: levels[from + i],
          level,
        })),
      });
    }
    first = Math.max(last, first + 1);
  }
  return runs;
}

const node = (point: Point) => point.map((value) => value.toFixed(1)).join();
const benches = (() => {
  const reached = new Set(
    flights.flatMap(({ feature }) => [
      node(feature.points[0]),
      node(feature.points[feature.points.length - 1]),
    ]),
  );
  const result = new Map<number, MappedStair[]>();
  const graded = new Set(
    retainedStreetAreas.flatMap((area) =>
      'feature' in area ? [area.feature.id] : [],
    ),
  );
  const links = paths.filter(
    ({ id, tags, points }) =>
      (['footway', 'path', 'cycleway'].includes(tags.highway ?? '') ||
        (streets.includes(tags.highway ?? '') &&
          points.every((point) => onHillDetail(...point)))) &&
      !surveyedStreets.has(id) &&
      points.length > 1 &&
      !graded.has(id) &&
      tags.area !== 'yes' &&
      !tags.bridge &&
      !tags.tunnel,
  );
  let candidates = links;
  for (;;) {
    const joined = candidates.filter(({ points }) =>
      points.some((point) => reached.has(node(point))),
    );
    if (!joined.length) break;
    candidates = candidates.filter((feature) => !joined.includes(feature));
    for (const feature of joined) {
      const runs = mapBench(feature);
      if (!runs) continue;
      result.set(feature.id, runs);
      for (const run of runs)
        for (const point of run.feature.points) reached.add(node(point));
    }
  }
  // Elsewhere only the rock below the ramparts stays free of new paths.
  for (const feature of candidates) {
    const runs = mapBench(feature, false, false);
    if (runs) result.set(feature.id, runs);
  }
  // Short landings between two flights would otherwise leave a gap.
  for (const feature of links) {
    const { points } = feature;
    if (
      result.has(feature.id) ||
      ![points[0], points[points.length - 1]].every((point) =>
        reached.has(node(point)),
      )
    )
      continue;
    const runs = mapBench(feature, true);
    if (runs?.length === 1 && runs[0].length < 12) result.set(feature.id, runs);
  }
  return result;
})();
/** Every mapped staircase and the benched paths that connect them. */
export const mappedStairs = [...flights, ...[...benches.values()].flat()];
const mappedStairIds = new Set([
  ...flights.map((stair) => stair.feature.id),
  ...benches.keys(),
]);
export const isMappedStair = (feature: Feature) =>
  mappedStairIds.has(feature.id);

const cellSize = 16;
const cells = new Map<string, MappedStair[]>();
for (const stair of mappedStairs) {
  const xs = stair.feature.points.map((p) => p[0]),
    zs = stair.feature.points.map((p) => p[1]);
  const cell = (value: number) => Math.floor(value / cellSize);
  for (
    let x = cell(Math.min(...xs) - stair.width);
    x <= cell(Math.max(...xs) + stair.width);
    x++
  )
    for (
      let z = cell(Math.min(...zs) - stair.width);
      z <= cell(Math.max(...zs) + stair.width);
      z++
    ) {
      const entries = cells.get(`${x},${z}`) ?? [];
      entries.push(stair);
      cells.set(`${x},${z}`, entries);
    }
}

function treadLevel(stair: MappedStair, distance: number) {
  const tread =
    stair.treads.find((tread) => distance <= tread.end) ??
    stair.treads[stair.treads.length - 1];
  const t = Math.min(
    1,
    (distance - tread.start) / Math.max(1e-6, tread.end - tread.start),
  );
  return tread.from + (tread.level - tread.from) * t + lift;
}

function* stairsAt(point: Point) {
  for (const stair of cells.get(
    `${Math.floor(point[0] / cellSize)},${Math.floor(point[1] / cellSize)}`,
  ) ?? []) {
    const { points } = stair.feature;
    const { distance, along } = projectRoute(point, points);
    if (distance > stair.width / 2) continue;
    const beyond = (end: Point, next: Point) =>
      (point[0] - end[0]) * (next[0] - end[0]) +
        (point[1] - end[1]) * (next[1] - end[1]) <
      0;
    if (
      (along < 1e-6 && beyond(points[0], points[1])) ||
      (along > stair.length - 1e-6 &&
        beyond(points[points.length - 1], points[points.length - 2]))
    )
      continue;
    yield { distance, level: treadLevel(stair, along) };
  }
}

export function mappedStairFloor(point: Point, previousHeight = Infinity) {
  let reachable = -Infinity,
    lowest = Infinity;
  for (const { level } of stairsAt(point)) {
    lowest = Math.min(lowest, level);
    // Where flights meet, a walker stays on the one within a step's reach.
    if (level <= previousHeight + 0.4) reachable = Math.max(reachable, level);
  }
  if (reachable > -Infinity) return reachable;
  return lowest < Infinity ? lowest : undefined;
}

export function onStairCentre(point: Point, height: number) {
  for (const { distance, level } of stairsAt(point))
    if (distance < 0.5 && Math.abs(level - height) < 0.4) return true;
  return false;
}

/** Ground height for walking, including every mapped staircase. */
export function walkingElevation(point: Point, previousHeight = Infinity) {
  const ground = standingElevation(point, previousHeight);
  const stair = mappedStairFloor(point, previousHeight);
  // Stairs above a tunnel do not lift someone walking through it.
  return stair === undefined ||
    stair < ground ||
    stair > previousHeight + 2 ||
    stair - ground > 2
    ? ground
    : stair;
}

export function stairGeometry(stair: MappedStair) {
  const treads: number[] = [],
    risers: number[] = [];
  const { points } = stair.feature;
  const quad = (output: number[], ...corners: number[][]) => {
    for (const index of [0, 1, 2, 0, 2, 3]) output.push(...corners[index]);
  };
  const bends: number[] = [];
  let distance = 0;
  for (let i = 1; i < points.length - 1; i++) {
    distance += Math.hypot(
      points[i][0] - points[i - 1][0],
      points[i][1] - points[i - 1][1],
    );
    bends.push(distance);
  }
  // Neighbouring treads share an edge, so bends cannot open wedges.
  const runs = stair.treads.map(({ start, end }) => [
    start,
    ...bends.filter((bend) => bend > start + 0.05 && bend < end - 0.05),
    end,
  ]);
  const outline = ribbonEdges(
    [0, ...runs.flatMap((run) => run.slice(1))].map((stop) =>
      along(points, stop),
    ),
    stair.width,
  );
  let below = stair.low,
    first = 0;
  for (const [index, tread] of stair.treads.entries()) {
    const stops = runs[index];
    const edges = outline.slice(first, first + stops.length);
    first += stops.length - 1;
    const top = (index: number) =>
      treadLevel(
        { ...stair, treads: [tread] },
        Math.min(tread.end, stops[index]),
      );
    const ground = Math.min(
      ...edges.flatMap(({ left, right }) =>
        [left, right].map((point) => featureElevation(stair.feature, point)),
      ),
    );
    const bottom = Math.min(below, ground) - 0.25;
    const at = ([x, z]: Point, y: number) => [x, y, z];
    if (tread.from === tread.level || !tread.start)
      quad(
        risers,
        at(edges[0].left, bottom),
        at(edges[0].right, bottom),
        at(edges[0].right, top(0)),
        at(edges[0].left, top(0)),
      );
    for (let i = 1; i < edges.length; i++) {
      const a = edges[i - 1],
        b = edges[i];
      quad(
        treads,
        at(a.left, top(i - 1)),
        at(a.right, top(i - 1)),
        at(b.right, top(i)),
        at(b.left, top(i)),
      );
      quad(
        risers,
        at(b.left, bottom),
        at(a.left, bottom),
        at(a.left, top(i - 1)),
        at(b.left, top(i)),
      );
      quad(
        risers,
        at(a.right, bottom),
        at(b.right, bottom),
        at(b.right, top(i)),
        at(a.right, top(i - 1)),
      );
    }
    below = tread.level;
  }
  return [treads, risers].map((vertices) => {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute(
      'position',
      new THREE.Float32BufferAttribute(vertices, 3),
    );
    geometry.computeVertexNormals();
    return geometry;
  });
}

export function makeStairs(
  add: (
    color: string,
    geometry: THREE.BufferGeometry,
    kind?: MaterialKind,
  ) => void,
  pathStyle: (feature: Feature) => { color: string; kind: MaterialKind },
) {
  for (const stair of mappedStairs) {
    const [treads, risers] = stairGeometry(stair);
    const { highway, surface } = stair.feature.tags;
    if (highway !== 'steps') {
      const { color, kind } = pathStyle(stair.feature);
      add(color, treads, kind);
      add('#9a8f7a', risers, 'stone');
      continue;
    }
    const kind: MaterialKind =
      surface === 'wood' ? 'wood' : surface === 'metal' ? 'metal' : 'stone';
    add(
      kind === 'wood' ? '#a58a66' : kind === 'metal' ? '#8b918e' : '#c1b59e',
      treads,
      kind,
    );
    add(
      kind === 'wood' ? '#7d6547' : kind === 'metal' ? '#6a706d' : '#9a8f7a',
      risers,
      kind,
    );
    if (stair.feature.tags.handrail === 'yes' && stair.length > 2)
      for (const side of ['left', 'right'] as const) {
        const stops = Math.max(2, Math.ceil(stair.length / 1.5));
        const rail = ribbonEdges(
          Array.from({ length: stops + 1 }, (_, i) =>
            along(stair.feature.points, (stair.length * i) / stops),
          ),
          stair.width - 0.1,
        ).map((edge) => edge[side]);
        makeFence(rail, 0.9, add, (x, z) => {
          const { along: distance } = projectRoute(
            [x, z],
            stair.feature.points,
          );
          return treadLevel(stair, distance);
        });
      }
  }
}
