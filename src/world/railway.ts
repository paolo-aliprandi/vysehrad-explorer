import * as THREE from 'three';
import surroundings from '../data/surroundings.json';
import { rawElevation, riverElevation, type Point } from './geo';
import { ribbonEdges, samplePolyline } from './surfaces';
import type { AddGeometry } from './architecture';

/** Mapped ends of Železniční most and the shore joint of its three river trusses. */
export const railwayBridge = {
  east: [-181.4, -351.9] as Point,
  joint: [-371.1, -307] as Point,
  west: [-605.1, -246.6] as Point,
  levels: [11, 12.1] as const,
};
const { east, joint, west, levels } = railwayBridge;
const riverSpan = Math.hypot(west[0] - joint[0], west[1] - joint[1]);
const viaduct = Math.hypot(joint[0] - east[0], joint[1] - east[1]);
const direction = (a: Point, b: Point, length: number): Point => [
  (b[0] - a[0]) / length,
  (b[1] - a[1]) / length,
];
const spanAxis = direction(joint, west, riverSpan);
const viaductAxis = direction(east, joint, viaduct);

function bridgeDistance(point: Point) {
  const along =
    (point[0] - joint[0]) * spanAxis[0] + (point[1] - joint[1]) * spanAxis[1];
  if (along >= 0) return viaduct + along;
  return (
    (point[0] - east[0]) * viaductAxis[0] +
    (point[1] - east[1]) * viaductAxis[1]
  );
}
const deck = (along: number) =>
  levels[0] +
  ((levels[1] - levels[0]) *
    Math.max(0, Math.min(viaduct + riverSpan, along))) /
    (viaduct + riverSpan);

/** Smoothed formation level, held level across street and river bridges. */
export function trackElevation(point: Point) {
  let ground = 0;
  for (const [dx, dz] of [
    [0, 0],
    [14, 0],
    [-14, 0],
    [0, 14],
    [0, -14],
  ])
    ground += rawElevation(point[0] + dx, point[1] + dz) / 5;
  const along = bridgeDistance(point);
  const beyond = Math.max(-along, along - viaduct - riverSpan, 0);
  const weight = 1 - THREE.MathUtils.smoothstep(beyond, 0, 90);
  return (
    Math.max(ground, rawElevation(...point)) * (1 - weight) +
    deck(along) * weight
  );
}

function strip(
  points: readonly Point[],
  width: number,
  level: (point: Point) => number,
  depth: number,
) {
  const edges = ribbonEdges(points, width);
  const vertices: number[] = [];
  const quad = (p: number[], q: number[], r: number[], s: number[]) =>
    vertices.push(...p, ...q, ...r, ...q, ...s, ...r);
  for (let i = 1; i < edges.length; i++) {
    const [a, b] = [edges[i - 1], edges[i]];
    const [ya, yb] = [level(points[i - 1]), level(points[i])];
    const at = (p: Point, y: number) => [p[0], y, p[1]];
    quad(at(a.left, ya), at(b.left, yb), at(a.right, ya), at(b.right, yb));
    quad(
      at(a.left, ya - depth),
      at(b.left, yb - depth),
      at(a.left, ya),
      at(b.left, yb),
    );
    quad(
      at(a.right, ya),
      at(b.right, yb),
      at(a.right, ya - depth),
      at(b.right, yb - depth),
    );
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute(
    'position',
    new THREE.Float32BufferAttribute(vertices, 3),
  );
  geometry.computeVertexNormals();
  return geometry;
}

/** A square steel member between two points. */
function member(a: THREE.Vector3, b: THREE.Vector3, size: number) {
  const length = a.distanceTo(b);
  const geometry = new THREE.BoxGeometry(size, length, size);
  geometry.applyQuaternion(
    new THREE.Quaternion().setFromUnitVectors(
      new THREE.Vector3(0, 1, 0),
      b.clone().sub(a).normalize(),
    ),
  );
  return geometry.translate((a.x + b.x) / 2, (a.y + b.y) / 2, (a.z + b.z) / 2);
}

export function makeRailway(add: AddGeometry) {
  for (const track of surroundings.rails) {
    const points = samplePolyline(
      track.points.map(([x, z]): Point => [x, z]),
      6,
    );
    if (points.length < 2) continue;
    add(
      track.bridge ? '#747b78' : '#8f887c',
      strip(
        points,
        track.bridge ? 3.6 : 3.8,
        (p) => trackElevation(p) + 0.32,
        track.bridge ? 0.7 : 1.4,
      ),
      'gravel',
    );
    for (const side of [-1, 1]) {
      const edges = ribbonEdges(points, 1.435);
      add(
        '#5f6362',
        strip(
          edges.map((edge) => (side < 0 ? edge.left : edge.right)),
          0.12,
          (p) => trackElevation(p) + 0.47,
          0.15,
        ),
        'metal',
      );
    }
  }
  const at = (along: number, across: number, y: number) => {
    const river = along >= viaduct;
    const origin = river ? joint : east,
      axis = river ? spanAxis : viaductAxis,
      u = river ? along - viaduct : along;
    return new THREE.Vector3(
      origin[0] + axis[0] * u - axis[1] * across,
      y,
      origin[1] + axis[1] * u + axis[0] * across,
    );
  };
  const steel = '#6f7d79';
  const beam = (
    a: [number, number, number],
    b: [number, number, number],
    size: number,
  ) => add(steel, member(at(...a), at(...b), size), 'metal');
  const pier = (
    along: number,
    top: number,
    length: number,
    width: number,
    bottom: number,
  ) => {
    const axis = along >= viaduct ? spanAxis : viaductAxis;
    const p = at(along, 0, 0);
    add(
      '#a9a18f',
      new THREE.BoxGeometry(length, top - bottom, width)
        .rotateY(-Math.atan2(axis[1], axis[0]))
        .translate(p.x, (top + bottom) / 2, p.z),
      'stone',
    );
  };
  const halfWidth = 4.6;
  // Eastern viaduct: plate girders on masonry piers.
  const bays = 8;
  for (let i = 0; i < bays; i++) {
    const [from, to] = [(viaduct * i) / bays, (viaduct * (i + 1)) / bays];
    for (const side of [-1, 1])
      for (const offset of [-0.35, -0.95])
        beam(
          [from, side * halfWidth, deck(from) + offset],
          [Math.min(to, viaduct - 0.01), side * halfWidth, deck(to) + offset],
          0.6,
        );
    if (i) {
      const p = at(from, 0, 0);
      const ground = rawElevation(p.x, p.z);
      if (deck(from) - ground > 2.5)
        pier(from, deck(from) - 1.1, 2.2, 9.6, ground - 1);
    }
  }
  // The public walkways hang outside both main girders.
  for (const side of [-1, 1]) {
    const walkway = [viaduct - 24, viaduct, viaduct + riverSpan].map(
      (along): Point => {
        const p = at(along, side * 6.3, 0);
        return [p.x, p.z];
      },
    );
    const samples = samplePolyline(walkway, 6);
    add(
      '#a08a6d',
      strip(samples, 2.4, (p) => deck(bridgeDistance(p)) + 0.35, 0.3),
      'wood',
    );
    const rail = samples.map((p): Point => {
      const q = at(bridgeDistance(p), side * 7.4, 0);
      return [q.x, q.z];
    });
    for (const height of [0.85, 1.4])
      add(
        steel,
        strip(rail, 0.07, (p) => deck(bridgeDistance(p)) + height, 0.07),
        'metal',
      );
    for (const p of rail)
      add(
        steel,
        new THREE.BoxGeometry(0.08, 1.1, 0.08).translate(
          p[0],
          deck(bridgeDistance(p)) + 0.85,
          p[1],
        ),
        'metal',
      );
  }
  // Three curved-chord lattice spans across the Vltava.
  const span = riverSpan / 3,
    panels = 10;
  for (let i = 0; i <= 3; i++) {
    const along = viaduct + i * span;
    pier(along, deck(along) - 0.9, 4, 13, riverElevation - 1.5);
    pier(along, deck(along) - 0.7, 5, 14, deck(along) - 1.5);
  }
  for (let i = 0; i < 3; i++) {
    const start = viaduct + i * span + 0.6,
      size = (span - 1.2) / panels;
    const bottom = (j: number) => deck(start + j * size) - 0.1;
    const top = (j: number) => {
      const t = (j / panels) * 2 - 1;
      return bottom(j) + 3.4 + 7.2 * (1 - t * t);
    };
    for (const side of [-1, 1]) {
      const v = side * halfWidth;
      for (let j = 0; j <= panels; j++) {
        const u = start + j * size;
        beam([u, v, bottom(j)], [u, v, top(j)], j % panels ? 0.28 : 0.6);
        if (j === panels) continue;
        const next = u + size;
        beam([u, v, bottom(j)], [next, v, bottom(j + 1)], 0.55);
        beam([u, v, top(j)], [next, v, top(j + 1)], 0.55);
        beam([u, v, bottom(j)], [next, v, top(j + 1)], 0.2);
        beam([u, v, top(j)], [next, v, bottom(j + 1)], 0.2);
      }
    }
    for (let j = 0; j <= panels; j++) {
      const u = start + j * size;
      beam([u, -halfWidth, bottom(j)], [u, halfWidth, bottom(j)], 0.4);
      if (top(j) - bottom(j) > 6.2)
        beam([u, -halfWidth, top(j)], [u, halfWidth, top(j)], 0.32);
    }
  }
}
