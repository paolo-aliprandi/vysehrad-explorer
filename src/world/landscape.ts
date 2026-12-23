import * as THREE from 'three';
import surroundings from '../data/surroundings.json';
import {
  features,
  paths,
  inside,
  courtBankBoundary,
  featureElevation,
  onExposedRampartBank,
  type Feature,
  type Point,
} from './geo';
import { indexPolygon } from './polygon';
import { samplePolyline } from './surfaces';

export const hillDetail = {
  minX: -350,
  maxX: 325,
  minZ: -250,
  maxZ: 350,
  columns: 270,
  rows: 240,
};
export function onHillDetail(x: number, z: number) {
  return (
    x >= hillDetail.minX &&
    x <= hillDetail.maxX &&
    z >= hillDetail.minZ &&
    z <= hillDetail.maxZ
  );
}

export function splitSteepPath(
  points: readonly Point[],
  height: (point: Point) => number,
  exterior: (point: Point) => boolean,
) {
  const runs: Point[][] = [];
  let run: Point[] = [points[0]],
    removed = false;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1],
      b = points[i];
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const middle: Point = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    if (
      length > 0 &&
      exterior(middle) &&
      Math.abs(height(b) - height(a)) / length > 0.45
    ) {
      if (run.length > 1) runs.push(run);
      run = [b];
      removed = true;
    } else run.push(b);
  }
  if (run.length > 1) runs.push(run);
  return { runs, removed };
}

export function landscapePaths(feature: Feature): Feature[] {
  if (
    !['footway', 'path', 'track', 'cycleway'].includes(
      feature.tags.highway ?? '',
    ) ||
    feature.tags.tunnel ||
    feature.tags.bridge ||
    feature.points.length < 2
  )
    return [feature];
  const result = splitSteepPath(
    samplePolyline(feature.points, 2),
    (point) => featureElevation(feature, point),
    (point) => !inside(point, courtBankBoundary),
  );
  return result.removed
    ? result.runs.map((points) => ({ ...feature, points }))
    : [feature];
}
export const explorationPaths = paths.flatMap(landscapePaths);

/** Cuts triangles that straddle the rampart so rock meets it cleanly. */
function splitAtRampart(source: THREE.BufferGeometry) {
  const indices: number[] = source.index
    ? Array.from(source.index.array)
    : Array.from({ length: source.attributes.position.count }, (_, i) => i);
  const attributes = Object.entries(source.attributes).map(
    ([name, attribute]) => ({
      name,
      size: attribute.itemSize,
      values: Array.from(
        { length: attribute.count * attribute.itemSize },
        (_, i) =>
          attribute.getComponent(
            Math.floor(i / attribute.itemSize),
            i % attribute.itemSize,
          ),
      ),
    }),
  );
  const { values: positions } = attributes.find(
    ({ name }) => name === 'position',
  )!;
  const exposed = new Map<number, boolean>();
  const isExposed = (i: number) => {
    let known = exposed.get(i);
    if (known === undefined) {
      known = onExposedRampartBank([positions[i * 3], positions[i * 3 + 2]]);
      exposed.set(i, known);
    }
    return known;
  };
  const size = (a: number, b: number) =>
    Math.hypot(
      positions[a * 3] - positions[b * 3],
      positions[a * 3 + 2] - positions[b * 3 + 2],
    );
  const middles = new Map<string, number>();
  const middle = (a: number, b: number) => {
    const key = a < b ? `${a},${b}` : `${b},${a}`;
    let index = middles.get(key);
    if (index === undefined) {
      index = positions.length / 3;
      for (const { size, values } of attributes)
        for (let i = 0; i < size; i++)
          values.push((values[a * size + i] + values[b * size + i]) / 2);
      middles.set(key, index);
    }
    return index;
  };
  const result: number[] = [];
  const pending = indices;
  while (pending.length) {
    const c = pending.pop()!,
      b = pending.pop()!,
      a = pending.pop()!;
    const mixed =
      isExposed(a) !== isExposed(b) || isExposed(b) !== isExposed(c);
    const [ab, bc, ca] = [size(a, b), size(b, c), size(c, a)];
    const longest = Math.max(ab, bc, ca);
    if (!mixed || longest < 0.6) result.push(a, b, c);
    else if (longest === ab) {
      const m = middle(a, b);
      pending.push(a, m, c, m, b, c);
    } else if (longest === bc) {
      const m = middle(b, c);
      pending.push(a, b, m, a, m, c);
    } else {
      const m = middle(c, a);
      pending.push(a, b, m, m, b, c);
    }
  }
  if (!middles.size) return;
  for (const { name, size, values } of attributes)
    source.setAttribute(name, new THREE.Float32BufferAttribute(values, size));
  source.setIndex(result);
}

export function splitRockySlopes(source: THREE.BufferGeometry) {
  splitAtRampart(source);
  const positions = source.attributes.position,
    indices = source.index;
  const grass: number[] = [],
    stone: number[] = [];
  const a = new THREE.Vector3(),
    b = new THREE.Vector3(),
    c = new THREE.Vector3();
  const ab = new THREE.Vector3(),
    ac = new THREE.Vector3(),
    normal = new THREE.Vector3();
  for (let i = 0; i < (indices?.count ?? positions.count); i += 3) {
    const triangle = [0, 1, 2].map((offset) =>
      indices ? indices.getX(i + offset) : i + offset,
    );
    a.fromBufferAttribute(positions, triangle[0]);
    b.fromBufferAttribute(positions, triangle[1]);
    c.fromBufferAttribute(positions, triangle[2]);
    normal.crossVectors(ab.subVectors(b, a), ac.subVectors(c, a));
    const slope =
      Math.hypot(normal.x, normal.z) / Math.max(0.00001, Math.abs(normal.y));
    const exterior = !inside(
      [(a.x + b.x + c.x) / 3, (a.z + b.z + c.z) / 3],
      courtBankBoundary,
    );
    const exposed =
      exterior &&
      onExposedRampartBank([(a.x + b.x + c.x) / 3, (a.z + b.z + c.z) / 3]);
    // Gentler slopes blend towards rock through the ground's vertex colours.
    (exposed || slope > 1.1 ? stone : grass).push(...triangle);
  }
  if (!stone.length) return { ground: source, rock: null };
  const rocky = source.clone();
  rocky.setIndex(stone);
  const rock = rocky.toNonIndexed();
  rocky.dispose();
  source.setIndex(grass);
  return { ground: source, rock };
}

type Cover = { points: readonly Point[]; holes: Point[][]; color: THREE.Color };
const lawn = new THREE.Color('#8c9f63'),
  graves = new THREE.Color('#7f8c62'),
  woodland = new THREE.Color('#7f9360');
const lowland = new THREE.Color('#b9b793'),
  upland = new THREE.Color('#9fb670'),
  scree = new THREE.Color('#a8a28f');
const covers = new Map<string, Cover[]>();
for (const feature of [
  ...features.filter(
    ({ tags, points }) =>
      points.length >= 4 &&
      (tags.leisure === 'park' ||
        tags.leisure === 'garden' ||
        tags.landuse === 'grass' ||
        tags.landuse === 'cemetery' ||
        tags.natural === 'wood' ||
        tags.natural === 'scrub'),
  ),
  ...surroundings.greens.map((green) => ({
    points: green.points.map(([x, z]): Point => [x, z]),
    holes: [],
    tags: { natural: green.wooded ? 'wood' : 'park' } as Feature['tags'],
  })),
]) {
  const { points, holes, tags } = feature;
  [points, ...holes].forEach(indexPolygon);
  const cover = {
    points,
    holes,
    color:
      tags.landuse === 'cemetery'
        ? graves
        : tags.natural === 'wood' || tags.natural === 'scrub'
          ? woodland
          : lawn,
  };
  const xs = points.map((p) => p[0]),
    zs = points.map((p) => p[1]);
  for (
    let col = Math.floor(Math.min(...xs) / 40);
    col <= Math.floor(Math.max(...xs) / 40);
    col++
  )
    for (
      let row = Math.floor(Math.min(...zs) / 40);
      row <= Math.floor(Math.max(...zs) / 40);
      row++
    ) {
      const key = `${col},${row}`;
      const cell = covers.get(key) ?? [];
      cell.unshift(cover);
      covers.set(key, cell);
    }
}

/** Colours and smoothly shades ground vertices so grid triangles never show. */
export function shadeGround(
  geometry: THREE.BufferGeometry,
  sample: (x: number, z: number) => number,
) {
  const positions = geometry.attributes.position;
  const existing = geometry.getAttribute('normal');
  const colors = new Float32Array(positions.count * 3),
    normals = new Float32Array(positions.count * 3);
  const color = new THREE.Color(),
    normal = new THREE.Vector3();
  const reach = 2.5;
  // Neighbouring grid vertices share most of their slope samples.
  const levels = new Map<number, number>();
  const level = (x: number, z: number) => {
    const key = Math.round(x * 100) * 1e6 + Math.round(z * 100);
    let y = levels.get(key);
    if (y === undefined) levels.set(key, (y = sample(x, z)));
    return y;
  };
  for (let i = 0; i < positions.count; i++) {
    const x = positions.getX(i),
      y = positions.getY(i),
      z = positions.getZ(i);
    const dx = (level(x + reach, z) - level(x - reach, z)) / (2 * reach),
      dz = (level(x, z + reach) - level(x, z - reach)) / (2 * reach);
    normal.set(-dx, 1, -dz).normalize();
    if (existing && Math.abs(existing.getY(i)) < 0.2)
      normal.fromBufferAttribute(existing, i);
    normals.set([normal.x, normal.y, normal.z], i * 3);
    color.copy(lowland).lerp(upland, THREE.MathUtils.smoothstep(y, 12, 34));
    const point: Point = [x, z];
    const cover = covers
      .get(`${Math.floor(x / 40)},${Math.floor(z / 40)}`)
      ?.find(
        (area) =>
          inside(point, area.points) &&
          !area.holes.some((hole) => inside(point, hole)),
      );
    if (cover) color.copy(cover.color);
    color.lerp(
      scree,
      0.85 * THREE.MathUtils.smoothstep(Math.hypot(dx, dz), 0.55, 1.15),
    );
    color.multiplyScalar(
      0.96 +
        0.03 * Math.sin(x * 0.035 + z * 0.045) +
        0.02 * Math.sin(x * 0.11 - z * 0.083),
    );
    colors.set([color.r, color.g, color.b], i * 3);
  }
  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geometry.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
}
