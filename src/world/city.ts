import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import surroundings from '../data/surroundings.json';
import {
  buildings,
  features,
  meters,
  pathWidth,
  paths,
  riverElevation,
  terrainField,
  type Point,
} from './geo';
import {
  footprintFill,
  houseWalls,
  levelRoof,
  neighbourIndex,
  perimeterRoof,
  ridgeAcross,
} from './houses';
import { inside, indexPolygon } from './polygon';
import { outlandSurface, shoreDistance } from './shoreline';
import { pathRibbon, samplePolyline } from './surfaces';
import {
  compactGeometry,
  prepareBatchGeometry,
  type MaterialKind,
  type Materials,
} from './materials';

type RoofBuilder = (
  points: Point[],
  base: number,
  height: number,
  kind: string,
  uphill?: Point,
  across?: boolean,
) => { surface: THREE.BufferGeometry; fascia: THREE.BufferGeometry };

const housePalette = ['#e2d6bb', '#d9cbbb', '#dcd8c9'];
const tiles = '#a8775c';
export const flatRoofColor = '#a5a196';
export const corniceColor = '#d8d0bc';

const outerHouses = surroundings.buildings
  .map((building) => ({
    id: building.id,
    points: building.points.map(([x, z]): Point => [x, z]),
    holes: [] as Point[][],
    tags: building.tags as Record<string, string | undefined>,
  }))
  .filter(({ points }) => {
    const middle = points.reduce(
      (sum, p) => [
        sum[0] + p[0] / points.length,
        sum[1] + p[1] / points.length,
      ],
      [0, 0],
    ) as Point;
    return (
      shoreDistance(middle) > 2 &&
      !buildings.some((building) => inside(middle, building.points))
    );
  });
/** Any building standing at a point, other than the one named. */
export const occupied = neighbourIndex([...buildings, ...outerHouses]);

/** Repeatable noise in 0…1, so scenery never moves between visits. */
const noise = (x: number, z: number) => {
  const value = Math.sin(x * 12.9898 + z * 78.233) * 43758.5453;
  return value - Math.floor(value);
};
const smooth = (x: number, z: number) =>
  0.5 +
  0.28 * Math.sin(x * 0.0061 + 0.8) * Math.cos(z * 0.0053) +
  0.22 * Math.sin(x * 0.013 - z * 0.0117);

const greens = [
  ...features
    .filter(
      ({ tags, points }) =>
        points.length >= 4 &&
        (tags.leisure === 'park' ||
          tags.leisure === 'garden' ||
          tags.landuse === 'forest' ||
          tags.natural === 'wood' ||
          tags.natural === 'scrub'),
    )
    .map(({ tags, points, holes }) => ({
      points,
      holes,
      wooded: Boolean(tags.natural || tags.landuse),
    })),
  ...surroundings.greens.map(({ points, wooded }) => ({
    points: points.map(([x, z]): Point => [x, z]),
    holes: [] as Point[][],
    wooded,
  })),
];

/** Marks ground taken by streets and tracks on a coarse grid. */
function corridors() {
  const taken = new Set<string>();
  const mark = (points: readonly Point[], reach: number) => {
    for (const [x, z] of samplePolyline(points, 2))
      for (let dx = -reach; dx <= reach; dx += 2)
        for (let dz = -reach; dz <= reach; dz += 2)
          taken.add(`${Math.round((x + dx) / 2)},${Math.round((z + dz) / 2)}`);
  };
  for (const path of paths) mark(path.points, pathWidth(path) / 2 + 1.6);
  for (const road of surroundings.roads)
    mark(
      road.points.map(([x, z]): Point => [x, z]),
      road.width / 2 + 1.6,
    );
  for (const rail of surroundings.rails)
    mark(
      rail.points.map(([x, z]): Point => [x, z]),
      4,
    );
  return ([x, z]: Point) =>
    taken.has(`${Math.round(x / 2)},${Math.round(z / 2)}`);
}

function distantHouse() {
  const [w, h, d, ridge] = [0.5, 1, 0.5, 1.28];
  const walls = new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0);
  const uv = walls.attributes.uv;
  for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i), uv.getY(i) * 1.25);
  walls.setIndex(
    Array.from(walls.index?.array ?? []).filter((_, i) => i < 12 || i >= 24),
  );
  const covering = new THREE.BufferGeometry();
  const vertices = [
    [-w, h, d],
    [w, h, d],
    [w, ridge, 0],
    [-w, h, d],
    [w, ridge, 0],
    [-w, ridge, 0],
    [w, h, -d],
    [-w, h, -d],
    [-w, ridge, 0],
    [w, h, -d],
    [-w, ridge, 0],
    [w, ridge, 0],
    [w, h, d],
    [w, h, -d],
    [w, ridge, 0],
    [-w, h, -d],
    [-w, h, d],
    [-w, ridge, 0],
  ];
  covering.setAttribute(
    'position',
    new THREE.Float32BufferAttribute(vertices.flat(), 3),
  );
  covering.computeVertexNormals();
  prepareBatchGeometry(covering, 'slate');
  return { walls, covering };
}

/**
 * The quarters around the hill: mapped houses, streets and greenery first,
 * then illustrative blocks and woodland fading into the haze.
 */
export function* makeCity(
  materials: Materials,
  roof: RoofBuilder,
  mobile: boolean,
): Generator<string, THREE.Group> {
  const group = new THREE.Group();
  group.name = 'Surrounding city';
  const batches = new Map<string, THREE.BufferGeometry[]>();
  const add = (
    color: string,
    geometry: THREE.BufferGeometry,
    kind: MaterialKind,
  ) => {
    if (!geometry.attributes.position.count) return geometry.dispose();
    prepareBatchGeometry(geometry, kind);
    geometry.computeBoundingBox();
    const middle = new THREE.Vector3();
    geometry.boundingBox?.getCenter(middle);
    const key = `${kind}|${color}|${Math.floor(middle.x / 450)}|${Math.floor(middle.z / 450)}`;
    const batch = batches.get(key) ?? [];
    batch.push(geometry);
    batches.set(key, batch);
  };
  let completed = 0;
  for (const { id, points, holes, tags } of outerHouses) {
    if (completed++ % 24 === 0) yield 'Raising the surrounding city…';
    const levels = points.map((p) => outlandSurface(...p));
    const ground = (Math.min(...levels) * 2 + Math.max(...levels)) / 3;
    const xs = points.map((p) => p[0]),
      zs = points.map((p) => p[1]);
    const size =
      (Math.max(...xs) - Math.min(...xs)) * (Math.max(...zs) - Math.min(...zs));
    const flat =
      tags['roof:shape'] === 'flat' || (!tags['roof:shape'] && size > 2600);
    const total = meters(
      tags.height,
      meters(tags['building:levels'], size < 90 ? 1 : 4) * 3.1 + (flat ? 0 : 3),
    );
    const neighbour = (point: Point) => occupied(point, id);
    const wall = Math.max(2.4, flat ? total : total - 3);
    const top = ground + wall;
    const color = tags['building:colour']?.match(/^#[0-9a-f]{6}$/i)
      ? tags['building:colour']
      : housePalette[id % housePalette.length];
    const house = houseWalls(points, holes, {
      seed: id % 97,
      ground,
      bottom: Math.min(...levels) - 1,
      top,
      neighbour,
      sample: outlandSurface,
    });
    add(color, house.windows, 'facade');
    add(color, house.plain, 'plaster');
    add(corniceColor, house.cornice, 'plaster');
    if (!flat && footprintFill(points) > 0.8) {
      const covering = roof(
        points,
        top,
        Math.min(4, Math.sqrt(size) * 0.3),
        ['hipped', 'pyramidal'].includes(tags['roof:shape'] ?? '')
          ? (tags['roof:shape'] as string)
          : 'gabled',
        undefined,
        ridgeAcross(points, neighbour),
      );
      add(tiles, covering.surface, 'slate');
      add(color, covering.fascia, 'plaster');
      continue;
    }
    const perimeter = flat
      ? null
      : perimeterRoof(points, holes, top, neighbour);
    if (perimeter) {
      add(tiles, perimeter.slopes, 'slate');
      add(color, perimeter.gables, 'plaster');
      add(flatRoofColor, perimeter.deck, 'asphalt');
    } else add(flatRoofColor, levelRoof(points, holes, top - 0.5), 'asphalt');
  }
  yield 'Raising the surrounding city…';
  for (const road of surroundings.roads) {
    if (road.bridge) continue;
    add(
      '#b2b5ae',
      pathRibbon(
        road.points.map(([x, z]): Point => [x, z]),
        road.width,
        0.05 + (road.id % 5) * 0.012,
        outlandSurface,
      ),
      'cobble',
    );
  }

  yield 'Planting the surrounding hills…';
  const taken = corridors();
  const trees: Point[] = [];
  const spacing = mobile ? 15 : 9;
  greens.forEach(({ points, holes, wooded }, area) => {
    [points, ...holes].forEach(indexPolygon);
    const xs = points.map((p) => p[0]),
      zs = points.map((p) => p[1]);
    const step = wooded ? spacing * 0.85 : spacing * 1.35;
    for (let x = Math.min(...xs); x < Math.max(...xs); x += step)
      for (let z = Math.min(...zs); z < Math.max(...zs); z += step) {
        const point: Point = [
          x + (noise(x, z + area) - 0.5) * step,
          z + (noise(z, x - area) - 0.5) * step,
        ];
        // The explorable hill already has its own individually placed trees.
        if (
          point[0] > -335 &&
          point[0] < 290 &&
          point[1] > -225 &&
          point[1] < 345
        )
          continue;
        if (
          !inside(point, points) ||
          holes.some((hole) => inside(point, hole)) ||
          taken(point) ||
          occupied(point) ||
          occupied([point[0] + 3, point[1]]) ||
          occupied([point[0] - 3, point[1]]) ||
          shoreDistance(point) < 5
        )
          continue;
        trees.push(point);
      }
  });

  yield 'Raising the distant quarters…';
  const reach = mobile ? 380 : 620;
  const edge = { x: terrainField.maxX + 25, z: terrainField.maxZ + 25 };
  const houses: { point: Point; angle: number; size: THREE.Vector3 }[] = [];
  const district = 190;
  for (let cx = -edge.x - reach; cx <= edge.x + reach; cx += district)
    for (let cz = -edge.z - reach; cz <= edge.z + reach; cz += district) {
      const angle = (noise(cx * 0.01, cz * 0.01) - 0.5) * 0.7;
      const [ux, uz] = [Math.cos(angle), Math.sin(angle)];
      for (let row = -72; row <= 72; row += 36)
        for (let along = -84; along <= 84; along += 17) {
          const point: Point = [
            cx + along * ux - row * uz,
            cz + along * uz + row * ux,
          ];
          const [x, z] = point;
          if (Math.abs(x) < edge.x && Math.abs(z) < edge.z) continue;
          if (shoreDistance(point) < 38 || taken(point) || occupied(point))
            continue;
          if (greens.some((green) => inside(point, green.points))) continue;
          if (smooth(x, z) < 0.42) {
            for (const [dx, dz] of [
              [0, 0],
              [9, 13],
              [-8, 24],
            ])
              trees.push([
                x + dx + noise(x, z + dx) * 6,
                z + dz + noise(z, x + dz) * 6,
              ]);
            continue;
          }
          if (noise(x, z) < 0.08) continue;
          houses.push({
            point,
            angle: -angle,
            size: new THREE.Vector3(
              16.9,
              12.4 + Math.floor(noise(z, x) * 3) * 3.1,
              12.5,
            ),
          });
        }
    }
  const { walls, covering } = distantHouse();
  const block = new THREE.InstancedMesh(
    walls,
    materials.get('facade', '#ffffff'),
    houses.length,
  );
  const cover = new THREE.InstancedMesh(
    covering,
    materials.get('slate', '#ffffff'),
    houses.length,
  );
  const dummy = new THREE.Object3D(),
    tint = new THREE.Color();
  houses.forEach(({ point, angle, size }, i) => {
    const ground = Math.min(
      ...[-6, 6].flatMap((dx) =>
        [-6, 6].map((dz) => outlandSurface(point[0] + dx, point[1] + dz)),
      ),
    );
    dummy.position.set(point[0], ground - 0.4, point[1]);
    dummy.rotation.set(0, angle, 0);
    dummy.scale.copy(size);
    dummy.updateMatrix();
    block.setMatrixAt(i, dummy.matrix);
    cover.setMatrixAt(i, dummy.matrix);
    block.setColorAt(i, tint.set(housePalette[i % housePalette.length]));
    cover.setColorAt(
      i,
      tint.set(['#a8775c', '#a07158', '#ad8067', '#948a80'][(i * 7) % 4]),
    );
  });
  block.name = 'Distant houses';
  cover.name = 'Distant roofs';

  const crown = new THREE.IcosahedronGeometry(1, 1);
  const crownPoints = crown.attributes.position;
  for (let i = 0; i < crownPoints.count; i++) {
    const [x, y, z] = [
      crownPoints.getX(i),
      crownPoints.getY(i),
      crownPoints.getZ(i),
    ];
    const swell =
      1 +
      0.14 * Math.sin(x * 4.2 + y * 2.1) * Math.cos(z * 3.7 - y) +
      0.06 * Math.sin(y * 7 + x * 5);
    crownPoints.setXYZ(i, x * swell, y * swell, z * swell);
  }
  const roundCrown = compactGeometry(crown, mobile);
  roundCrown.computeVertexNormals();
  const canopy = new THREE.InstancedMesh(
    roundCrown,
    materials.get('foliage', '#ffffff'),
    trees.length,
  );
  const trunks = new THREE.InstancedMesh(
    prepareBatchGeometry(
      new THREE.CylinderGeometry(0.16, 0.34, 1, 5, 1, true).translate(
        0,
        0.5,
        0,
      ),
      'bark',
    ),
    materials.get('bark', '#827765'),
    trees.length,
  );
  trees.forEach(([x, z], i) => {
    const ground = Math.max(outlandSurface(x, z), riverElevation);
    const scale = 0.8 + noise(x, z) * 0.5;
    dummy.rotation.set(0, i * 2.4, 0);
    dummy.position.set(x, ground - 0.2, z);
    dummy.scale.set(1, 5 * scale, 1);
    dummy.updateMatrix();
    trunks.setMatrixAt(i, dummy.matrix);
    dummy.position.y = ground + 6.6 * scale;
    dummy.scale.set(4 * scale, 4.3 * scale, 3.7 * scale);
    dummy.updateMatrix();
    canopy.setMatrixAt(i, dummy.matrix);
    canopy.setColorAt(
      i,
      tint.set(
        ['#8c9969', '#a9a468', '#92a270', '#7b9468', '#8a9b70', '#b09c64'][
          Math.floor(noise(z, x) * 6)
        ],
      ),
    );
  });
  canopy.name = 'Surrounding tree crowns';
  trunks.name = 'Surrounding tree trunks';
  for (const mesh of [block, cover, canopy, trunks]) {
    mesh.instanceMatrix.needsUpdate = true;
    mesh.computeBoundingSphere();
    group.add(mesh);
  }
  for (const [key, geometries] of batches) {
    const [kind, color] = key.split('|') as [MaterialKind, string];
    const merged = mergeGeometries(geometries);
    if (!merged) throw new Error('Could not assemble the surrounding city.');
    geometries.forEach((geometry) => geometry.dispose());
    const mesh = new THREE.Mesh(
      compactGeometry(merged, mobile),
      materials.get(kind, color),
    );
    mesh.name = `City ${kind}`;
    group.add(mesh);
  }
  return group;
}
