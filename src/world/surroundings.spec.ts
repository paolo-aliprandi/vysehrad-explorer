import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { riverElevation, type Feature, type Point } from './geo';
import { houseWalls, perimeterRoof, ridgeAcross } from './houses';
import { pavingSurfaces } from './paving';
import { railwayBridge, trackElevation } from './railway';
import {
  cutAtShoreline,
  outlandGeometry,
  outlandSurface,
  shoreDistance,
} from './shoreline';

const alone = () => false;
const rectangle = (width: number, depth: number): Point[] => [
  [0, 0],
  [width, 0],
  [width, depth],
  [0, depth],
  [0, 0],
];

describe('river', () => {
  it('runs unbroken past the edges of the surveyed terrain', () => {
    // Midstream points north, beside and south of the fortress.
    for (const point of [
      [-500, -600],
      [-440, 0],
      [-440, 200],
      [-330, 740],
    ] as Point[])
      expect(shoreDistance(point), String(point)).toBe(0);
    expect(shoreDistance([0, 0])).toBeGreaterThan(50);
  });

  it('trims ground to the bank and closes the cut below the water', () => {
    const plane = new THREE.PlaneGeometry(400, 200, 40, 20)
      .rotateX(-Math.PI / 2)
      .translate(-400, riverElevation + 2, 100);
    const bank = cutAtShoreline(plane);
    const position = plane.attributes.position,
      index = plane.index;
    if (!index) throw new Error('Trimmed ground lost its index.');
    expect(index.count).toBeGreaterThan(0);
    let submerged = 0;
    for (let i = 0; i < index.count; i += 3) {
      const middle = [0, 0];
      for (let k = 0; k < 3; k++) {
        middle[0] += position.getX(index.getX(i + k)) / 3;
        middle[1] += position.getZ(index.getX(i + k)) / 3;
      }
      if (shoreDistance(middle as Point) === 0) submerged++;
    }
    expect(submerged).toBe(0);
    bank.computeBoundingBox();
    expect(bank.boundingBox?.min.y).toBeLessThan(riverElevation);
    expect(bank.boundingBox?.max.y).toBeCloseTo(riverElevation + 2);
  });
});

it('samples exactly the distant ground that is drawn', () => {
  const geometry = outlandGeometry();
  const position = geometry.attributes.position,
    index = geometry.index;
  if (!index) throw new Error('Distant ground has no index.');
  let tested = 0;
  for (let i = 3; i < index.count; i += 3 * 97) {
    const at = [0, 1, 2].map((k) =>
      new THREE.Vector3().fromBufferAttribute(position, index.getX(i + k)),
    );
    const middle = at[0].clone().add(at[1]).add(at[2]).divideScalar(3);
    if (at[0].distanceTo(at[1]) < 1e-6) continue;
    expect(
      Math.abs(outlandSurface(middle.x, middle.z) - middle.y),
    ).toBeLessThan(0.02);
    tested++;
  }
  expect(tested).toBeGreaterThan(50);
});

it('carries the railway bridge level across the river without a step', () => {
  const { east, west } = railwayBridge;
  let previous = trackElevation(east);
  for (let i = 1; i <= 100; i++) {
    const level = trackElevation([
      east[0] + ((west[0] - east[0]) * i) / 100,
      east[1] + ((west[1] - east[1]) * i) / 100,
    ]);
    expect(Math.abs(level - previous)).toBeLessThan(0.1);
    expect(level).toBeGreaterThan(riverElevation + 7);
    previous = level;
  }
});

describe('houses', () => {
  it('turns the ridge along the street only between party walls', () => {
    const plot = rectangle(16, 12);
    expect(ridgeAcross(plot, alone)).toBe(false);
    const terraced = ([x]: Point) => x < 0 || x > 16;
    const deep = rectangle(12, 16);
    expect(ridgeAcross(plot, terraced)).toBe(false);
    expect(ridgeAcross(deep, ([, z]) => z < 0 || z > 16)).toBe(false);
    expect(ridgeAcross(plot, ([, z]) => z < 0 || z > 12)).toBe(true);
  });

  it('pitches a courtyard block inward from every wall without covering the yard', () => {
    const yard: Point[] = [
      [12, 12],
      [28, 12],
      [28, 28],
      [12, 28],
      [12, 12],
    ];
    const roof = perimeterRoof(rectangle(40, 40), [yard], 10, alone);
    if (!roof) throw new Error('The courtyard block has no pitched roof.');
    const ray = new THREE.Raycaster();
    const meshes = [roof.slopes, roof.deck].map(
      (geometry) =>
        new THREE.Mesh(
          geometry,
          new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }),
        ),
    );
    const hits = (x: number, z: number) => {
      ray.set(new THREE.Vector3(x, 50, z), new THREE.Vector3(0, -1, 0));
      return ray.intersectObjects(meshes);
    };
    expect(hits(20.3, 20.1)).toHaveLength(0);
    for (const [x, z] of [
      [1, 20.3],
      [20.3, 39],
      [6, 20.3],
      [11, 20.3],
    ])
      expect(hits(x, z).length).toBeGreaterThan(0);
    expect(hits(6, 20.3)[0].point.y).toBeGreaterThan(hits(1, 20.3)[0].point.y);
  });

  it('paints no windows behind a door or on a party wall', () => {
    const walls = houseWalls(rectangle(20, 12), [], {
      seed: 1,
      ground: 0,
      bottom: -1,
      top: 9.3,
      neighbour: ([x]) => x > 20,
      sample: () => 0,
      door: { face: [10, 0], width: 1.2, ground: 0, height: 2.3 },
    });
    const wall = new THREE.Mesh(
      walls.windows,
      new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }),
    );
    const painted = (origin: number[], direction: number[]) =>
      new THREE.Raycaster(
        new THREE.Vector3(...origin),
        new THREE.Vector3(...direction),
        0,
        3,
      ).intersectObject(wall).length > 0;
    expect(painted([10, 1.2, -2], [0, 0, 1])).toBe(false);
    expect(painted([10, 5, -2], [0, 0, 1])).toBe(true);
    expect(painted([2, 1.2, -2], [0, 0, 1])).toBe(true);
    expect(painted([22, 5, 6], [-1, 0, 0])).toBe(false);
  });
});

it('closes trapped grass slivers in the streets but not among fortress verges', () => {
  const loop = (id: number, x: number, z: number): Feature =>
    ({
      id,
      points: [
        [x, z],
        [x + 6, z],
        [x + 6, z + 5],
        [x, z + 5],
        [x, z],
      ],
      holes: [],
      tags: { highway: 'footway', width: '3.5' },
    }) as unknown as Feature;
  const covered = (feature: Feature) => {
    const [x, z] = feature.points[0];
    return pavingSurfaces([feature]).some(({ polygons }) =>
      polygons.some((polygon) => {
        const xs = polygon[0].map((p) => p[0]),
          zs = polygon[0].map((p) => p[1]);
        return (
          polygon.length === 1 &&
          Math.min(...xs) > x + 0.3 &&
          Math.max(...xs) < x + 5.7 &&
          Math.min(...zs) > z + 0.3 &&
          Math.max(...zs) < z + 4.7
        );
      }),
    );
  };
  expect(covered(loop(-9001, 420, -300))).toBe(true);
  expect(covered(loop(-9002, 0, 0))).toBe(false);
});
