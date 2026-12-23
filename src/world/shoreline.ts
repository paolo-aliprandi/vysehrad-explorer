import * as THREE from 'three';
import type { MultiPolygon } from 'polygon-clipping';
import {
  boats,
  elevation,
  orientedBounds,
  riverElevation,
  riverRegions,
  segmentDistance,
  terrainField,
  type Point,
} from './geo';
import { inside, indexPolygon } from './polygon';
import { polygonBoolean } from './polygons';
import { samplePolyline } from './surfaces';
import type { AddGeometry } from './architecture';

export const riverSurface: MultiPolygon = polygonBoolean(
  'union',
  ...riverRegions.map(
    (river): MultiPolygon => [
      [river.points, ...river.holes].map((ring) =>
        ring.map(([x, z]) => [x, z]),
      ),
    ],
  ),
);
const rings: Point[][] = riverSurface.flatMap((polygon) =>
  polygon.map((ring) => ring.map(([x, z]): Point => [x, z])),
);
rings.forEach(indexPolygon);
const water = (point: Point) =>
  rings.reduce((wet, ring) => (inside(point, ring) ? !wet : wet), false);

/** Distance to the bank, zero over the water. */
export function shoreDistance(point: Point) {
  if (water(point)) return 0;
  let nearest = Infinity;
  for (const ring of rings)
    for (let i = 1; i < ring.length; i++)
      nearest = Math.min(nearest, segmentDistance(point, ring[i - 1], ring[i]));
  return nearest;
}

const cell = 40;
const margin = 9;
const shoreCells = new Map<string, MultiPolygon>();
const shoreEdges = new Set<string>();
for (const ring of rings)
  for (const [x, z] of samplePolyline(ring, 4))
    for (const dx of [-margin, 0, margin])
      for (const dz of [-margin, 0, margin])
        shoreEdges.add(
          `${Math.floor((x + dx) / cell)},${Math.floor((z + dz) / cell)}`,
        );
const wetCells = new Map<string, boolean>();
/** Cells away from the bank are entirely wet or entirely dry. */
function openWater(x: number, z: number) {
  const key = `${Math.floor(x / cell)},${Math.floor(z / cell)}`;
  let wet = wetCells.get(key);
  if (wet === undefined) wetCells.set(key, (wet = water([x, z])));
  return wet;
}
function localRiver(x: number, z: number) {
  const col = Math.floor(x / cell),
    row = Math.floor(z / cell),
    key = `${col},${row}`;
  if (!shoreEdges.has(key)) return null;
  const existing = shoreCells.get(key);
  if (existing) return existing;
  const [x0, x1] = [col * cell - margin, (col + 1) * cell + margin];
  const [z0, z1] = [row * cell - margin, (row + 1) * cell + margin];
  const local = polygonBoolean('intersection', riverSurface, [
    [
      [
        [x0, z0],
        [x1, z0],
        [x1, z1],
        [x0, z1],
        [x0, z0],
      ],
    ],
  ]);
  shoreCells.set(key, local);
  return local;
}

/**
 * Trims ground to the drawn river and returns the embankment closing the cut
 * down to below the water.
 */
export function cutAtShoreline(source: THREE.BufferGeometry) {
  const index = source.index;
  const position = source.attributes.position;
  const count = index?.count ?? position.count;
  const names = Object.keys(source.attributes);
  const kept: number[] = [];
  const added = names.map((): number[] => []);
  const banks: number[] = [];
  let extra = 0,
    changed = false;
  for (let i = 0; i < count; i += 3) {
    const face = [0, 1, 2].map((k) => (index ? index.getX(i + k) : i + k));
    const [a, b, c] = face.map(
      (vertex): Point => [position.getX(vertex), position.getZ(vertex)],
    );
    const x = (a[0] + b[0] + c[0]) / 3,
      z = (a[1] + b[1] + c[1]) / 3;
    const large = [a, b, c].some(
      (p) => Math.hypot(p[0] - x, p[1] - z) > margin,
    );
    const river = large ? riverSurface : localRiver(x, z);
    if (!river) {
      if (openWater(x, z)) changed = true;
      else kept.push(...face);
      continue;
    }
    const reach = Math.max(
      ...[a, b, c].map((p) => Math.hypot(p[0] - x, p[1] - z)),
    );
    const crossing = river.some((polygon) =>
      polygon.some((ring) =>
        ring.some(
          (p, j) => j && segmentDistance([x, z], ring[j - 1], p) <= reach,
        ),
      ),
    );
    if (!crossing) {
      if (water([x, z])) changed = true;
      else kept.push(...face);
      continue;
    }
    const area = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
    if (Math.abs(area) < 1e-6) continue;
    const remaining = polygonBoolean(
      'difference',
      [[[a, b, c, a].map(([x, z]) => [x, z])]],
      river,
    );
    const size = (ring: [number, number][]) =>
      Math.abs(
        ring
          .slice(1)
          .reduce(
            (sum, p, j) => sum + ring[j][0] * p[1] - p[0] * ring[j][1],
            0,
          ),
      );
    if (
      remaining.length === 1 &&
      Math.abs(size(remaining[0][0]) - Math.abs(area)) <
        Math.abs(area) * 0.001 + 0.002
    ) {
      kept.push(...face);
      continue;
    }
    changed = true;
    const weights = ([x, z]: readonly number[]) => {
      const u =
        ((x - a[0]) * (c[1] - a[1]) - (z - a[1]) * (c[0] - a[0])) / area;
      const v =
        ((b[0] - a[0]) * (z - a[1]) - (b[1] - a[1]) * (x - a[0])) / area;
      return [1 - u - v, u, v];
    };
    const height = (point: readonly number[]) =>
      weights(point).reduce(
        (sum, weight, k) => sum + weight * position.getY(face[k]),
        0,
      );
    for (const polygon of remaining) {
      const outlines = polygon.map((ring) =>
        ring.slice(0, -1).map(([x, z]) => new THREE.Vector2(x, z)),
      );
      const points = outlines.flat();
      for (const triangle of THREE.ShapeUtils.triangulateShape(
        outlines[0],
        outlines.slice(1),
      )) {
        const [p, q, r] = triangle.map((vertex) => points[vertex]);
        const turn = (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x);
        for (const point of turn * area > 0 ? [p, q, r] : [p, r, q]) {
          const w = weights([point.x, point.y]);
          names.forEach((name, n) => {
            const attribute = source.attributes[name];
            for (let k = 0; k < attribute.itemSize; k++)
              added[n].push(
                w.reduce(
                  (sum, weight, corner) =>
                    sum + weight * attribute.getComponent(face[corner], k),
                  0,
                ),
              );
          });
          extra++;
        }
      }
      for (const ring of polygon)
        for (let j = 1; j < ring.length; j++) {
          const p = ring[j - 1],
            q = ring[j];
          const middle = weights([(p[0] + q[0]) / 2, (p[1] + q[1]) / 2]);
          const inset = Math.min(...middle) * Math.sqrt(Math.abs(area));
          if (inset < 0.01) continue;
          const bottom = riverElevation - 1.2;
          const py = height(p),
            qy = height(q);
          banks.push(p[0], py, p[1], q[0], qy, q[1], p[0], bottom, p[1]);
          banks.push(p[0], bottom, p[1], q[0], qy, q[1], q[0], bottom, q[1]);
        }
    }
  }
  if (!changed) return null;
  names.forEach((name, n) => {
    const attribute = source.attributes[name];
    const values = new Float32Array(
      attribute.count * attribute.itemSize + added[n].length,
    );
    for (let i = 0; i < attribute.count; i++)
      for (let k = 0; k < attribute.itemSize; k++)
        values[i * attribute.itemSize + k] = attribute.getComponent(i, k);
    values.set(added[n], attribute.count * attribute.itemSize);
    source.setAttribute(
      name,
      new THREE.BufferAttribute(values, attribute.itemSize),
    );
  });
  const start = position.count;
  for (let i = 0; i < extra; i++) kept.push(start + i);
  source.setIndex(kept);
  if (!banks.length) return null;
  const bank = new THREE.BufferGeometry();
  bank.setAttribute('position', new THREE.Float32BufferAttribute(banks, 3));
  bank.computeVertexNormals();
  return bank;
}

export function riverGeometry() {
  const shapes = riverSurface.map((polygon) => {
    const [outer, ...holes] = polygon.map((ring) =>
      ring.slice(0, -1).map(([x, z]) => new THREE.Vector2(x, -z)),
    );
    const shape = new THREE.Shape(outer);
    shape.holes = holes.map((ring) => new THREE.Path(ring));
    return shape;
  });
  return new THREE.ShapeGeometry(shapes).rotateX(-Math.PI / 2);
}

const extent = { x: terrainField.maxX, z: terrainField.maxZ };
/** Ground continuing past the surveyed grid; illustrative beyond its edge. */
export function outlandElevation(x: number, z: number) {
  const edge: Point = [
    Math.max(-extent.x, Math.min(extent.x, x)),
    Math.max(-extent.z, Math.min(extent.z, z)),
  ];
  const level = elevation(...edge);
  const distance = Math.hypot(x - edge[0], z - edge[1]);
  if (!distance) return level;
  const settled = THREE.MathUtils.smoothstep(distance, 0, 1100);
  const rolling =
    24 + 9 * Math.sin(x * 0.0023 + 1.1) * Math.cos(z * 0.0019 - 0.4);
  const low = riverElevation + 1 + shoreDistance([x, z]) * 0.09;
  return THREE.MathUtils.lerp(
    level,
    Math.min(THREE.MathUtils.lerp(level, rolling, settled), low),
    THREE.MathUtils.smoothstep(distance, 0, 60),
  );
}

const outlandRows = [0, 12, 30, 60, 100, 160, 240, 350, 500, 700, 1000, 1500];
const outlandEdge = (() => {
  const edge: Point[] = [];
  for (let x = -extent.x; x < extent.x; x += 10) edge.push([x, -extent.z]);
  for (let z = -extent.z; z < extent.z; z += 10) edge.push([extent.x, z]);
  for (let x = extent.x; x > -extent.x; x -= 10) edge.push([x, extent.z]);
  for (let z = extent.z; z > -extent.z; z -= 10) edge.push([-extent.x, z]);
  return edge;
})();
const outlandPoint = ([x, z]: Point, distance: number): Point => [
  (x * (extent.x + distance)) / extent.x,
  (z * (extent.z + distance)) / extent.z,
];
const outlandHeights = new Map<number, number>();
function outlandVertex(row: number, column: number) {
  column %= outlandEdge.length;
  const [x, z] = outlandPoint(outlandEdge[column], outlandRows[row]);
  const key = row * outlandEdge.length + column;
  let y = outlandHeights.get(key);
  if (y === undefined) outlandHeights.set(key, (y = outlandElevation(x, z)));
  return { x, y, z };
}

/** Height of the drawn surrounding mesh, so roads and houses sit exactly on it. */
export function outlandSurface(x: number, z: number) {
  const distance = Math.max(Math.abs(x) - extent.x, Math.abs(z) - extent.z);
  if (distance <= 0) return elevation(x, z);
  const row = outlandRows.findIndex((far) => distance <= far);
  if (row < 0) return outlandElevation(x, z);
  const ex = (x * extent.x) / (extent.x + distance),
    ez = (z * extent.z) / (extent.z + distance);
  const width = (extent.x * 2) / 10,
    depth = (extent.z * 2) / 10;
  const along = Math.floor(
    Math.abs(z) - extent.z >= Math.abs(x) - extent.x
      ? z < 0
        ? (ex + extent.x) / 10
        : width + depth + (extent.x - ex) / 10
      : x > 0
        ? width + (ez + extent.z) / 10
        : width * 2 + depth + (extent.z - ez) / 10,
  );
  const a = outlandVertex(row - 1, along),
    b = outlandVertex(row - 1, along + 1),
    c = outlandVertex(row, along),
    d = outlandVertex(row, along + 1);
  const plane = (p: typeof a, q: typeof a, r: typeof a) => {
    const area = (q.x - p.x) * (r.z - p.z) - (r.x - p.x) * (q.z - p.z);
    const v = ((x - p.x) * (r.z - p.z) - (r.x - p.x) * (z - p.z)) / area,
      w = ((q.x - p.x) * (z - p.z) - (x - p.x) * (q.z - p.z)) / area;
    return {
      inside: v + w <= 1,
      height: p.y + v * (q.y - p.y) + w * (r.y - p.y),
    };
  };
  const near = plane(a, b, c);
  return near.inside ? near.height : plane(d, c, b).height;
}

export function outlandGeometry() {
  const vertices: number[] = [],
    indices: number[] = [];
  outlandRows.forEach((_, row) => {
    outlandEdge.forEach((_, column) => {
      const { x, y, z } = outlandVertex(row, column);
      vertices.push(x, y, z);
      if (!row) return;
      const next = (column + 1) % outlandEdge.length;
      const a = (row - 1) * outlandEdge.length + column,
        b = (row - 1) * outlandEdge.length + next,
        c = row * outlandEdge.length + column,
        d = row * outlandEdge.length + next;
      indices.push(a, b, c, b, d, c);
    });
  });
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute(
    'position',
    new THREE.Float32BufferAttribute(vertices, 3),
  );
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  return geometry;
}

/** Stone coping along the embankment inside the surveyed terrain. */
export function quayCoping() {
  const vertices: number[] = [];
  for (const ring of rings) {
    const samples = samplePolyline(ring, 5);
    for (let i = 1; i < samples.length; i++) {
      const [a, b] = [samples[i - 1], samples[i]];
      if (
        [a, b].some(
          ([x, z]) => Math.abs(x) > extent.x - 1 || Math.abs(z) > extent.z - 1,
        )
      )
        continue;
      const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (length < 0.05) continue;
      let nx = -(b[1] - a[1]) / length,
        nz = (b[0] - a[0]) / length;
      if (water([(a[0] + b[0]) / 2 + nx * 0.3, (a[1] + b[1]) / 2 + nz * 0.3])) {
        nx = -nx;
        nz = -nz;
      }
      const level = (p: Point) => elevation(...p) + 0.22;
      const at = (p: Point, out: number, y: number) => [
        p[0] + nx * out,
        y,
        p[1] + nz * out,
      ];
      const quad = (p: number[], q: number[], r: number[], s: number[]) =>
        vertices.push(...p, ...q, ...r, ...q, ...s, ...r);
      const [ya, yb] = [level(a), level(b)];
      quad(at(a, -0.12, ya), at(b, -0.12, yb), at(a, 0.6, ya), at(b, 0.6, yb));
      quad(
        at(a, -0.12, ya - 0.5),
        at(b, -0.12, yb - 0.5),
        at(a, -0.12, ya),
        at(b, -0.12, yb),
      );
      quad(
        at(a, 0.6, ya),
        at(b, 0.6, yb),
        at(a, 0.6, ya - 0.5),
        at(b, 0.6, yb - 0.5),
      );
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute(
    'position',
    new THREE.Float32BufferAttribute(vertices, 3),
  );
  geometry.computeVertexNormals();
  return geometry;
}

export function makeBoats(add: AddGeometry) {
  for (const boat of boats) {
    const frame = orientedBounds(boat.points);
    const hotel = boat.id === 135159169;
    const outline = (scale: number) =>
      new THREE.Shape(
        boat.points.map(
          ([x, z]) =>
            new THREE.Vector2(
              frame.center[0] + (x - frame.center[0]) * scale,
              -(frame.center[1] + (z - frame.center[1]) * scale),
            ),
        ),
      );
    const layer = (scale: number, bottom: number, depth: number) =>
      new THREE.ExtrudeGeometry(outline(scale), { depth, bevelEnabled: false })
        .rotateX(-Math.PI / 2)
        .translate(0, riverElevation + bottom, 0);
    const placed = (
      width: number,
      height: number,
      depth: number,
      along: number,
      y: number,
      across: number,
    ) =>
      new THREE.BoxGeometry(width, height, depth)
        .translate(along, y, across)
        .rotateY(frame.angle)
        .translate(frame.center[0], riverElevation, frame.center[1]);
    add(hotel ? '#e8e4d8' : '#4b5a5c', layer(1, -0.7, 1.9), 'metal');
    add('#a58c6c', layer(0.97, 1.2, 0.06), 'wood');
    const decks = hotel ? 2 : 1;
    const length = frame.width * 0.78,
      width = frame.depth * 0.68;
    for (let deck = 0; deck < decks; deck++) {
      const y = 1.26 + deck * 2.7;
      const [l, w] = [length - deck * 4, width - deck * 0.8];
      add('#ece6d6', placed(l, 2.6, w, 0, y + 1.3, 0), 'plaster');
      const windows = Math.max(2, Math.floor(l / 2.6));
      for (const side of [-1, 1])
        for (let i = 0; i < windows; i++)
          add(
            '#4e656d',
            placed(
              1.5,
              1.05,
              0.06,
              (-l / 2 + ((i + 0.5) * l) / windows) * 0.96,
              y + 1.55,
              side * (w / 2 + 0.03),
            ),
            'glass',
          );
      add('#8b938f', placed(l + 0.7, 0.14, w + 0.7, 0, y + 2.67, 0), 'metal');
    }
    for (const side of [-1, 1])
      add(
        '#d9d4c4',
        placed(length, 0.07, 0.07, 0, 2.2, side * frame.depth * 0.44),
        'metal',
      );
  }
}
