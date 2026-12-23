import * as THREE from 'three';
import { expect, it, vi } from 'vitest';
import { Materials } from './materials';
import { outlandSurface } from './shoreline';
import { makePragueSkyline } from './skyline';

it('buries the rim of the distant castle hill in the surrounding ground', () => {
  const materials = new Materials();
  const get = vi
    .spyOn(materials, 'get')
    .mockImplementation(
      () => new THREE.MeshToonMaterial({ side: THREE.DoubleSide }),
    );
  const skyline = makePragueSkyline(materials);
  skyline.updateMatrixWorld(true);
  const bounds = new THREE.Box3();
  const corner = new THREE.Vector3();
  let rim = 0;
  skyline.traverse((object) => {
    if (!(object instanceof THREE.Mesh)) return;
    const position = object.geometry.attributes.position;
    for (let i = 0; i < position.count; i++) {
      corner.fromBufferAttribute(position, i).applyMatrix4(object.matrixWorld);
      bounds.expandByPoint(corner);
    }
  });
  skyline.traverse((object) => {
    if (!(object instanceof THREE.Mesh)) return;
    const position = object.geometry.attributes.position;
    for (let i = 0; i < position.count; i++) {
      corner.fromBufferAttribute(position, i).applyMatrix4(object.matrixWorld);
      if (corner.y > bounds.min.y + 1) continue;
      rim++;
      expect(corner.y).toBeLessThan(outlandSurface(corner.x, corner.z) - 1);
    }
  });
  expect(rim).toBeGreaterThan(20);
  expect(bounds.max.y).toBeGreaterThan(100);
  get.mockRestore();
});
