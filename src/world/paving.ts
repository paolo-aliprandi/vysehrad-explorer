import * as THREE from 'three';
import type { MultiPolygon, Polygon, Pair } from 'polygon-clipping';
import { polygonBoolean } from './polygons';
import {
  casemateEntrance,
  casemateUphillExit,
  courtBankBoundary,
  featureElevation,
  features,
  center,
  inside,
  pathWidth,
  paths,
  projectRoute,
  rampartTerrace,
  onExposedRampartBank,
  upperPromenade,
  stairFlights,
  stairwellFootprint,
  retainedStreetCorridors,
  retainedStreetSurfaceElevation,
  rotundaStreet,
  naHradbachStreet,
  hillsideStreets,
  cathedralForecourt,
  cathedralApron,
  aveMariaCourtCuts,
  aveMariaFrontage,
  karlachBorderBeds,
  buildings,
  meters,
  retainedStreetWalls,
  wallThickness,
  type Feature,
  type Point,
  terrainField,
} from './geo';
import type { MaterialKind } from './materials';
import { outlandSurface } from './shoreline';
import { isMappedStair } from './stairs';
import { drapedPolygon, ribbonEdges, samplePolyline } from './surfaces';
import {
  leopoldSidewalks,
  leopoldInteriorPaving,
  cathedralPaving,
} from './reference-details';

type PavingKind = Extract<
  MaterialKind,
  'cobble' | 'gravel' | 'asphalt' | 'sett' | 'slab' | 'wood' | 'metal'
>;
export type PavingSurface = {
  feature: Feature;
  polygons: MultiPolygon;
  style: { kind: PavingKind; color: string };
};
export const upperPromenadePaving: Feature = {
  id: -51700613,
  points: upperPromenade,
  holes: [],
  tags: { highway: 'footway', surface: 'sett', bridge: 'yes', width: '3' },
};

/** The fortress keeps its individually surveyed verges. */
const amongVerges = (x: number, z: number) =>
  x > -350 && x < 250 && z > -130 && z < 250;

const parks = features.filter(
  (feature) =>
    ['park', 'garden'].includes(feature.tags.leisure ?? '') ||
    feature.tags.landuse === 'grass',
);
const isSidewalk = (feature: Feature) =>
  feature.tags.footway === 'sidewalk' ||
  [494921210, 494921219, 542667857].includes(feature.id);
const streetKinds = new Set([
  'pedestrian',
  'tertiary',
  'secondary',
  'residential',
  'living_street',
  'service',
]);
const streetRoadIds = new Set([
  4646722, 587280816, 5016653, 494921190, 370193785,
]);
const streetWallFootprints: MultiPolygon = retainedStreetWalls.flatMap(
  (wall) => {
    const edges = ribbonEdges(wall.points, (point) =>
      wallThickness(wall, point),
    );
    return edges
      .slice(1)
      .map(
        (edge, i): Polygon => [
          [
            [...edges[i].left],
            [...edge.left],
            [...edge.right],
            [...edges[i].right],
            [...edges[i].left],
          ],
        ],
      );
  },
);

function streetBuildings(feature: Feature) {
  return buildings.filter(
    (building) =>
      building.tags.historic !== 'city_gate' &&
      !meters(building.tags.min_height, 0) &&
      projectRoute(center(building.points), feature.points).distance < 22,
  );
}

const colors: Record<PavingKind, string> = {
  cobble: '#b2b5ae',
  gravel: '#b7ac93',
  asphalt: '#a3a4a0',
  sett: '#c6c3b8',
  slab: '#bdb8aa',
  wood: '#a58a66',
  metal: '#8b918e',
};
const surfaceKinds: Record<string, PavingKind> = {
  asphalt: 'asphalt',
  concrete: 'asphalt',
  'concrete:plates': 'slab',
  paving_stones: 'slab',
  'paving_stones:lanes': 'slab',
  wood: 'wood',
  metal: 'metal',
  unpaved: 'gravel',
  compacted: 'gravel',
  fine_gravel: 'gravel',
  gravel: 'gravel',
  ground: 'gravel',
  earth: 'gravel',
  dirt: 'gravel',
  grass: 'gravel',
  sand: 'gravel',
  pebblestone: 'gravel',
};
// Photographed cobbles that OpenStreetMap records as asphalt, or not at all.
const cobbledIds = new Set([
  370193790, 139507049, 494921203, 27762643, 1234076195,
]);
const onStreet = (feature: Feature) =>
  streetKinds.has(feature.tags.highway ?? '');
const inFortress = (feature: Feature) => amongVerges(...center(feature.points));

const footways = new Set(['footway', 'path', 'cycleway', 'pedestrian']);
const routeLength = (points: readonly Point[]) =>
  points
    .slice(1)
    .reduce(
      (total, [x, z], i) =>
        total + Math.hypot(x - points[i][0], z - points[i][1]),
      0,
    );
/** The surface shared by the surveyed walks an unsurveyed link joins. */
function linkedKind(feature: Feature): PavingKind | undefined {
  const { points, tags } = feature;
  if (
    tags.surface ||
    tags.area === 'yes' ||
    !footways.has(tags.highway ?? '') ||
    routeLength(points) > 40
  )
    return;
  const kinds = new Set<PavingKind>();
  for (const end of [points[0], points[points.length - 1]])
    for (const other of paths)
      if (
        other.id !== feature.id &&
        other.tags.surface &&
        !isSidewalk(other) &&
        footways.has(other.tags.highway ?? '') &&
        other.points.some(
          (point) => Math.hypot(point[0] - end[0], point[1] - end[1]) < 0.1,
        )
      )
        kinds.add(pavingKind(other));
  return kinds.size === 1 ? [...kinds][0] : undefined;
}

function pavingKind(feature: Feature): PavingKind {
  const { surface = '', highway = '' } = feature.tags;
  const mapped = surfaceKinds[surface];
  if (isSidewalk(feature))
    return mapped === 'asphalt'
      ? mapped
      : inFortress(feature)
        ? 'cobble'
        : (mapped ?? 'sett');
  if (cobbledIds.has(feature.id)) return 'cobble';
  if (mapped) return mapped;
  if (surface === 'sett' || surface === 'cobblestone')
    return onStreet(feature) || feature.tags.area === 'yes' ? 'cobble' : 'sett';
  if (surface === 'unhewn_cobblestone') return 'cobble';
  if (surface === 'paved' && inFortress(feature)) return 'sett';
  const linked = linkedKind(feature);
  if (linked) return linked;
  if (
    ['path', 'track'].includes(highway) ||
    (highway === 'footway' &&
      (projectRoute(casemateEntrance.point, feature.points).distance < 1 ||
        feature.points.some((point) => inside(point, courtBankBoundary)) ||
        parks.some((park) => inside(center(feature.points), park.points))))
  )
    return 'gravel';
  return inFortress(feature) ? 'cobble' : 'asphalt';
}

export function pavingStyle(feature: Feature): PavingSurface['style'] {
  const kind = pavingKind(feature);
  return { kind, color: colors[kind] };
}

function clearance(
  feature: Feature,
  point: Point,
  center: Point,
  centerHeight = featureElevation(feature, center),
) {
  if (feature.tags.highway === 'steps' || feature.tags.area === 'yes')
    return Infinity;
  if (
    ['footway', 'path', 'track'].includes(feature.tags.highway ?? '') &&
    !isSidewalk(feature) &&
    !feature.tags.tunnel &&
    !feature.tags.bridge &&
    onExposedRampartBank(point)
  )
    return -Infinity;
  const height = featureElevation(feature, point);
  const crossfall = streetKinds.has(feature.tags.highway ?? '') ? 0.08 : 0.3;
  let margin =
    0.16 +
    Math.hypot(point[0] - center[0], point[1] - center[1]) * crossfall -
    Math.abs(height - centerHeight);
  if (!feature.tags.tunnel && !feature.tags.bridge) {
    const terrace = rampartTerrace(point);
    if (terrace && height > terrace.level - 1.3) {
      const boundary = projectRoute(point, courtBankBoundary).distance;
      margin = Math.min(
        margin,
        inside(point, courtBankBoundary) ? boundary - 1.3 : -boundary - 1.3,
      );
    }
  }
  return margin;
}

function boundedEdge(
  feature: Feature,
  center: Point,
  edge: Point,
  centerHeight = featureElevation(feature, center),
): Point {
  const length = Math.hypot(edge[0] - center[0], edge[1] - center[1]);
  const at = (distance: number): Point => [
    center[0] + ((edge[0] - center[0]) * distance) / length,
    center[1] + ((edge[1] - center[1]) * distance) / length,
  ];
  if (length < 1e-8) return center;
  if (
    clearance(feature, edge, center, centerHeight) >= 0 &&
    clearance(feature, at(length / 2), center, centerHeight) >= 0
  )
    return edge;
  let previous = 0;
  for (
    let distance = Math.min(0.4, length);
    ;
    distance = Math.min(distance + 0.4, length)
  ) {
    const point = at(distance);
    if (clearance(feature, point, center, centerHeight) < 0) {
      let low = previous,
        high = distance;
      for (let i = 0; i < 8; i++) {
        const middle = (low + high) / 2;
        if (clearance(feature, at(middle), center, centerHeight) >= 0)
          low = middle;
        else high = middle;
      }
      return at(low);
    }
    if (distance === length) return edge;
    previous = distance;
  }
}

export function pavingFootprint(feature: Feature): MultiPolygon {
  const width =
    feature.id === rotundaStreet.feature.id
      ? rotundaStreet.width
      : pathWidth(feature);
  if (feature.points.length < 2) return [];
  const corridor = retainedStreetCorridors.find(
    (corridor) => corridor.feature.id === feature.id,
  );
  if (corridor) return [[corridor.polygon.map(([x, z]) => [x, z])]];
  if (feature.id === rotundaStreet.feature.id)
    return [[rotundaStreet.pavingPolygon.map(([x, z]) => [x, z])]];
  if (feature.id === cathedralForecourt.feature.id)
    return [[cathedralForecourt.polygon.map(([x, z]) => [x, z])]];
  const hillside = hillsideStreets.find(
    (street) => street.feature.id === feature.id,
  );
  if (hillside) return [[hillside.pavingPolygon.map(([x, z]) => [x, z])]];
  if (feature.tags.area === 'yes') {
    return [
      [
        feature.points.map(([x, z]): Pair => [x, z]),
        ...feature.holes.map((ring) => ring.map(([x, z]): Pair => [x, z])),
      ],
    ];
  }
  const points = samplePolyline(feature.points, 2);
  const edges = ribbonEdges(points, width).map((edge, i) => {
    const height = featureElevation(feature, points[i]);
    const valid = clearance(feature, points[i], points[i], height) >= 0;
    return {
      left: valid
        ? boundedEdge(feature, points[i], edge.left, height)
        : points[i],
      right: valid
        ? boundedEdge(feature, points[i], edge.right, height)
        : points[i],
      valid,
    };
  });
  const pieces: Polygon[] = [];
  for (let i = 1; i < points.length; i++) {
    const a = edges[i - 1],
      b = edges[i];
    if (!a.valid || !b.valid) continue;
    const length = Math.hypot(
      points[i][0] - points[i - 1][0],
      points[i][1] - points[i - 1][1],
    );
    if (
      feature.tags.highway !== 'steps' &&
      Math.abs(
        featureElevation(feature, points[i]) -
          featureElevation(feature, points[i - 1]),
      ) /
        length >
        0.45
    )
      continue;
    if (
      Math.hypot(a.left[0] - a.right[0], a.left[1] - a.right[1]) < 0.7 ||
      Math.hypot(b.left[0] - b.right[0], b.left[1] - b.right[1]) < 0.7
    )
      continue;
    pieces.push([
      [[...a.left], [...b.left], [...b.right], [...a.right], [...a.left]],
    ]);
  }
  if (!pieces.length) return [];
  for (const endpoint of [0, points.length - 1]) {
    if (!edges[endpoint].valid) continue;
    const center = points[endpoint];
    const ring = Array.from(
      { length: 13 },
      (_, i): Point => [
        center[0] + (Math.cos((i * Math.PI) / 6) * width) / 2,
        center[1] + (Math.sin((i * Math.PI) / 6) * width) / 2,
      ],
    );
    if (ring.every((point) => clearance(feature, point, center) >= 0))
      pieces.push([ring.map(([x, z]) => [x, z])]);
  }
  let polygons = polygonBoolean('union', pieces);
  if (feature.id === 494921219)
    polygons = polygonBoolean('difference', polygons, [
      [stairwellFootprint.map(([x, z]): Pair => [x, z])],
    ]);
  return polygons;
}

const cellSize = 24;
function cells(polygons: MultiPolygon) {
  const points = polygons.flat(2);
  if (!points.length) return [];
  const xs = points.map((p) => p[0]),
    zs = points.map((p) => p[1]),
    keys: string[] = [];
  for (
    let x = Math.floor(Math.min(...xs) / cellSize);
    x <= Math.floor(Math.max(...xs) / cellSize);
    x++
  )
    for (
      let z = Math.floor(Math.min(...zs) / cellSize);
      z <= Math.floor(Math.max(...zs) / cellSize);
      z++
    )
      keys.push(`${x},${z}`);
  return keys;
}
/** These run beneath the mosaic by Leopold Gate, which has its own kerb. */
const underMosaic = new Set([
  494921219, 183917802, 542667857, 542667859, 28811765, 28811766, 754190639,
]);
/** City sidewalks stand on a kerb; the fortress keeps its flush verges. */
const isKerbed = (feature: Feature) =>
  isSidewalk(feature) && !inFortress(feature) && !underMosaic.has(feature.id);
function priority(feature: Feature) {
  if (isKerbed(feature)) return 60;
  return feature.tags.area === 'yes'
    ? 90
    : pavingStyle(feature).kind === 'gravel'
      ? 10
      : ['footway', 'path', 'steps', 'track', 'cycleway'].includes(
            feature.tags.highway ?? '',
          )
        ? 20
        : 50;
}

function streetSidewalks(features: readonly Feature[]) {
  const index = new Map<string, Feature[]>();
  const additions = new Map<number, Polygon[]>();
  const cutouts = new Set<number>();
  for (const feature of features) {
    if (
      !streetKinds.has(feature.tags.highway ?? '') ||
      feature.tags.area === 'yes'
    )
      continue;
    for (const key of cells([[feature.points.map(([x, z]) => [x, z])]])) {
      const entries = index.get(key) ?? [];
      entries.push(feature);
      index.set(key, entries);
    }
  }
  for (const sidewalk of features.filter(isSidewalk)) {
    const points = samplePolyline(sidewalk.points, 2);
    const edges = ribbonEdges(points, pathWidth(sidewalk));
    const connections = points.map((point, i) => {
      const before = points[Math.max(0, i - 1)];
      const after = points[Math.min(points.length - 1, i + 1)];
      const length = Math.hypot(after[0] - before[0], after[1] - before[1]);
      if (!length) return undefined;
      const candidates = new Set<Feature>();
      const x = Math.floor(point[0] / cellSize);
      const z = Math.floor(point[1] / cellSize);
      for (let dx = -1; dx <= 1; dx++)
        for (let dz = -1; dz <= 1; dz++)
          for (const road of index.get(`${x + dx},${z + dz}`) ?? [])
            candidates.add(road);
      const nearest = [...candidates]
        .map((road) => ({ road, projection: projectRoute(point, road.points) }))
        .filter(
          ({ road, projection }) =>
            projection.distance < 9 &&
            Math.abs(
              ((after[0] - before[0]) * projection.normal[0] +
                (after[1] - before[1]) * projection.normal[1]) /
                length,
            ) < 0.35 &&
            Math.abs(
              featureElevation(road, point) - featureElevation(sidewalk, point),
            ) < 0.15,
        )
        .sort((a, b) => a.projection.distance - b.projection.distance)[0];
      if (!nearest) return undefined;
      const { road, projection } = nearest;
      if (clearance(road, projection.point, projection.point) < 0)
        return undefined;
      const edge = [edges[i].left, edges[i].right].sort(
        (a, b) =>
          Math.hypot(b[0] - projection.point[0], b[1] - projection.point[1]) -
          Math.hypot(a[0] - projection.point[0], a[1] - projection.point[1]),
      )[0];
      return {
        road,
        point: projection.point,
        edge: boundedEdge(road, projection.point, edge),
      };
    });
    for (let i = 1; i < connections.length; i++) {
      const a = connections[i - 1],
        b = connections[i];
      if (!a || !b || a.road.id !== b.road.id) continue;
      const pieces = additions.get(a.road.id) ?? [];
      pieces.push([
        [a.point, b.point, b.edge, a.edge, a.point].map(
          ([x, z]): Pair => [x, z],
        ),
      ]);
      additions.set(a.road.id, pieces);
      if (sidewalk.id === 494921219) cutouts.add(a.road.id);
    }
  }
  return { additions, cutouts };
}

export function pavingSurfaces(features: readonly Feature[]): PavingSurface[] {
  const surfaces: PavingSurface[] = [];
  const index = new Map<string, PavingSurface[]>();
  const { additions, cutouts } = streetSidewalks(features);
  const ordered = features
    .filter(
      (feature) =>
        feature.id !== casemateUphillExit.stairs.id &&
        !isMappedStair(feature) &&
        !stairFlights.some((flight) => flight.feature.id === feature.id),
    )
    .sort(
      (a, b) =>
        priority(b) - priority(a) || pathWidth(b) - pathWidth(a) || a.id - b.id,
    );
  for (const feature of ordered) {
    let full = pavingFootprint(feature);
    const interior = leopoldInteriorPaving.roads.filter(
      (road) => road.feature.id === feature.id,
    );
    if (interior.length)
      full = polygonBoolean(
        'union',
        full,
        interior.flatMap((road) =>
          road.polygons.map(
            (polygon): Polygon => [polygon.map(([x, z]) => [x, z])],
          ),
        ),
      );
    if (leopoldSidewalks.streets.some((street) => street.id === feature.id))
      full = polygonBoolean(
        'union',
        full,
        leopoldSidewalks.runs.flatMap((run) =>
          run.roads
            .filter((road) => road.street.id === feature.id)
            .map((road): Polygon => [road.polygon.map(([x, z]) => [x, z])]),
        ),
      );
    const sidewalks = [...retainedStreetCorridors, ...hillsideStreets].some(
      (street) => street.feature.id === feature.id,
    )
      ? undefined
      : additions.get(feature.id);
    if (sidewalks?.length) full = polygonBoolean('union', full, sidewalks);
    if (feature.points.some(([x, z]) => x > 55 && x < 110 && z > 80 && z < 155))
      full = polygonBoolean(
        'difference',
        full,
        leopoldInteriorPaving.sidewalks.flatMap((side) => side.polygons),
      );
    if (feature.points.some(([x, z]) => x > -120 && x < 20 && z > 20 && z < 60))
      full = polygonBoolean('difference', full, karlachBorderBeds);
    if (
      feature.points.some(([x, z]) => x > -260 && x < 35 && z > -15 && z < 75)
    )
      full = polygonBoolean(
        'difference',
        full,
        cathedralPaving.sidewalks.flatMap((side) => side.polygons),
        [[cathedralApron.outer.map(([x, z]) => [x, z])]],
      );
    if (projectRoute(aveMariaFrontage.point, feature.points).distance < 20)
      full = polygonBoolean(
        'difference',
        full,
        aveMariaCourtCuts.map((cut) => [cut.map(([x, z]): Pair => [x, z])]),
      );
    if (cutouts.has(feature.id))
      full = polygonBoolean('difference', full, [
        [stairwellFootprint.map(([x, z]): Pair => [x, z])],
      ]);
    if (streetRoadIds.has(feature.id))
      full = polygonBoolean(
        'difference',
        full,
        streetBuildings(feature).map(
          (building): Polygon => [
            building.points.map(([x, z]) => [x, z]),
            ...building.holes.map((ring) => ring.map(([x, z]): Pair => [x, z])),
          ],
        ),
        streetWallFootprints,
      );
    const style = pavingStyle(feature);
    for (const key of cells(full)) {
      const [x, z] = key
        .split(',')
        .map(Number)
        .map((value) => value * cellSize);
      let polygons = polygonBoolean('intersection', full, [
        [
          [
            [x, z],
            [x + cellSize, z],
            [x + cellSize, z + cellSize],
            [x, z + cellSize],
            [x, z],
          ],
        ],
      ]);
      if (!polygons.length) continue;
      const entries = index.get(key) ?? [];
      for (const previous of entries) {
        const intersections = polygonBoolean(
          'intersection',
          polygons,
          previous.polygons,
        );
        const shared = intersections.filter((polygon) =>
          polygon
            .flat()
            .every(
              ([x, z]) =>
                Math.abs(
                  featureElevation(feature, [x, z]) -
                    featureElevation(previous.feature, [x, z]),
                ) < 0.15,
            ),
        );
        if (shared.length)
          polygons = polygonBoolean(
            'difference',
            polygons,
            ...(shared.length === intersections.length
              ? [previous.polygons]
              : [shared]),
          );
        if (!polygons.length) break;
      }
      if (!polygons.length) continue;
      const surface = { feature, polygons, style };
      surfaces.push(surface);
      entries.push(surface);
      index.set(key, entries);
    }
  }
  surfaces.push(...sliverPaving(surfaces));
  return surfaces;
}

/** Closes grass slivers trapped between a street and its separate sidewalk. */
function sliverPaving(surfaces: readonly PavingSurface[]): PavingSurface[] {
  const corner = ([x, z]: Pair) => `${x.toFixed(2)},${z.toFixed(2)}`;
  const owners = new Map<string, PavingSurface>();
  let merged: MultiPolygon[] = [];
  for (const surface of surfaces) {
    const points = surface.polygons.flat(2);
    if (
      points.some(
        ([x, z]) =>
          Math.abs(x) > terrainField.maxX || Math.abs(z) > terrainField.maxZ,
      )
    )
      continue;
    for (const point of points) owners.set(corner(point), surface);
    merged.push(surface.polygons);
  }
  while (merged.length > 1) {
    const next: MultiPolygon[] = [];
    for (let i = 0; i < merged.length; i += 8)
      next.push(polygonBoolean('union', ...merged.slice(i, i + 8)));
    merged = next;
  }
  return (merged[0] ?? []).flatMap((polygon) =>
    polygon.slice(1).flatMap((ring) => {
      let area = 0,
        perimeter = 0;
      for (let i = 1; i < ring.length; i++) {
        const [a, b] = [ring[i - 1], ring[i]];
        area += (a[0] * b[1] - b[0] * a[1]) / 2;
        perimeter += Math.hypot(b[0] - a[0], b[1] - a[1]);
      }
      area = Math.abs(area);
      const surveyed = ring.some(([x, z]) => amongVerges(x, z));
      const owner = ring
        .map((point) => owners.get(corner(point)))
        .find(Boolean);
      if (
        surveyed ||
        !owner ||
        (area > 6 && (area > 25 || (2 * area) / perimeter > 0.8))
      )
        return [];
      const filling: Polygon = [ring];
      return [{ ...owner, polygons: [filling] }];
    }),
  );
}

const kerbHeight = 0.08;
/** The upright edge that keeps a raised sidewalk from floating. */
function kerbSide(
  ring: readonly Point[],
  height: (x: number, z: number) => number,
) {
  const vertices: number[] = [];
  const onSeam = (a: number, b: number) =>
    Math.abs(a - b) < 1e-6 &&
    Math.abs(a / cellSize - Math.round(a / cellSize)) < 1e-6;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i],
      b = ring[(i + 1) % ring.length];
    // Surfaces are cut into cells; only the real outline needs a kerb.
    if (onSeam(a[0], b[0]) || onSeam(a[1], b[1])) continue;
    const count = Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 2.5);
    const at = (t: number) => {
      const x = a[0] + (b[0] - a[0]) * t,
        z = a[1] + (b[1] - a[1]) * t;
      return [x, height(x, z) + 0.055, z];
    };
    for (let j = 0; j < count; j++) {
      const [ax, ay, az] = at(j / count),
        [bx, by, bz] = at((j + 1) / count);
      const [low, high] = [-0.1, kerbHeight];
      vertices.push(ax, ay + low, az, bx, by + low, bz, bx, by + high, bz);
      vertices.push(ax, ay + low, az, bx, by + high, bz, ax, ay + high, az);
    }
  }
  return vertices;
}

/** Removes the loose shards left where a path is cut out of a steep bank. */
export function dropFragments(vertices: readonly number[], minimum = 4) {
  const roots = new Map<string, string>();
  const root = (key: string): string => {
    let top = key;
    for (let next = roots.get(top); next && next !== top; next = roots.get(top))
      top = next;
    roots.set(key, top);
    return top;
  };
  const corner = (i: number) =>
    `${vertices[i].toFixed(2)},${vertices[i + 2].toFixed(2)}`;
  for (let i = 0; i < vertices.length; i += 9) {
    const first = root(corner(i));
    roots.set(root(corner(i + 3)), first);
    roots.set(root(corner(i + 6)), first);
  }
  const areas = new Map<string, number>();
  for (let i = 0; i < vertices.length; i += 9) {
    const [ax, , az, bx, , bz, cx, , cz] = vertices.slice(i, i + 9);
    const key = root(corner(i));
    const area = Math.abs((bx - ax) * (cz - az) - (cx - ax) * (bz - az)) / 2;
    areas.set(key, (areas.get(key) ?? 0) + area);
  }
  const kept: number[] = [];
  for (let i = 0; i < vertices.length; i += 9)
    if ((areas.get(root(corner(i))) ?? 0) >= minimum)
      kept.push(...vertices.slice(i, i + 9));
  return kept;
}

export function pavingGeometry(surface: PavingSurface) {
  const { feature } = surface;
  const road = [
    ...retainedStreetCorridors,
    rotundaStreet,
    naHradbachStreet,
    cathedralForecourt,
    ...hillsideStreets,
  ].find((area) => area.feature.id === feature.id);
  const kerb = isKerbed(feature) ? kerbHeight : 0;
  const height = road
    ? (x: number, z: number) => retainedStreetSurfaceElevation(road, [x, z])
    : (x: number, z: number) =>
        Math.abs(x) > terrainField.maxX || Math.abs(z) > terrainField.maxZ
          ? outlandSurface(x, z)
          : featureElevation(feature, [x, z]);
  let vertices: number[] = [],
    kept = 0,
    cut = 0;
  for (const polygon of surface.polygons) {
    const rings = polygon.map((ring) => ring.map(([x, z]): Point => [x, z]));
    const [keptBefore, cutBefore] = [kept, cut];
    const source = drapedPolygon(
      rings[0],
      0.055 + kerb,
      height,
      rings.slice(1),
      !!road,
      [
        494921190, 494921198, 494921210, 370193785, 494921191, 5016653,
        370193790, 139507049,
      ].includes(feature.id),
    );
    const positions = source.attributes.position;
    const a = new THREE.Vector3(),
      b = new THREE.Vector3(),
      c = new THREE.Vector3();
    const ab = new THREE.Vector3(),
      ac = new THREE.Vector3(),
      normal = new THREE.Vector3();
    for (let i = 0; i < positions.count; i += 3) {
      a.fromBufferAttribute(positions, i);
      b.fromBufferAttribute(positions, i + 1);
      c.fromBufferAttribute(positions, i + 2);
      normal.crossVectors(ab.subVectors(b, a), ac.subVectors(c, a));
      if (
        feature.tags.highway !== 'steps' &&
        Math.hypot(normal.x, normal.z) >
          Math.abs(normal.y) *
            (amongVerges((a.x + b.x + c.x) / 3, (a.z + b.z + c.z) / 3)
              ? 0.55
              : 1.2)
      ) {
        cut += Math.abs(normal.y) / 2;
        continue;
      }
      kept += Math.abs(normal.y) / 2;
      for (const point of [a, b, c]) vertices.push(point.x, point.y, point.z);
    }
    source.dispose();
    // A kerb round a mostly missing piece would stand alone.
    if (kerb && (cut - cutBefore) * 4 <= kept - keptBefore)
      for (const ring of rings) vertices.push(...kerbSide(ring, height));
  }
  // Nearly whole pieces also join their neighbours, however small they are.
  if (cut * 1.5 > kept && !onStreet(feature))
    vertices = dropFragments(vertices);
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute(
    'position',
    new THREE.Float32BufferAttribute(vertices, 3),
  );
  geometry.computeVertexNormals();
  return geometry;
}
