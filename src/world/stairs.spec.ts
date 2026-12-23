import { describe, expect, it } from 'vitest';
import type { Feature, Point } from './geo';
import {
  mappedStairFloor,
  mappedStairs,
  mapStair,
  stairGeometry,
  walkingElevation,
} from './stairs';

const steps = (tags = {}): Feature => ({
  id: 1,
  points: [
    [0, 0],
    [10, 0],
  ],
  tags: { highway: 'steps', width: '2', ...tags },
  holes: [],
});

describe('mapped stairs', () => {
  it('climbs from the lower end in even risers', () => {
    const stair = mapStair(steps({ step_count: '20' }), ([x]) => 10 - x * 0.3)!;
    expect(stair.feature.points[0]).toEqual([10, 0]);
    expect(stair.treads).toHaveLength(20);
    let below = stair.low;
    for (const tread of stair.treads) {
      expect(tread.level - below).toBeCloseTo(0.15);
      below = tread.level;
    }
    expect(below).toBeCloseTo(10);
  });

  it('ignores an implausible step count and leaves level ground alone', () => {
    const stair = mapStair(steps({ step_count: '3' }), ([x]) => x * 0.3)!;
    expect(stair.treads).toHaveLength(15);
    expect(mapStair(steps(), ([x]) => x * 0.01)).toBeUndefined();
  });

  it('refuses to bridge a gully', () => {
    const gully = ([x]: Point) => (x > 3 && x < 7 ? -3 : x * 0.3);
    expect(mapStair(steps(), gully)).toBeUndefined();
  });

  it('keeps every real flight climbable and walked at its drawn height', () => {
    expect(mappedStairs.length).toBeGreaterThan(90);
    for (const stair of mappedStairs) {
      const flight = stair.feature.tags.highway === 'steps';
      let below = stair.low;
      for (const { from, level } of stair.treads) {
        if (flight) expect(from - below).toBeLessThanOrEqual(0.2 + 1e-6);
        below = level;
      }
      const [a, b] = stair.feature.points;
      const middle: Point = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
      const floor = mappedStairFloor(middle);
      expect(floor, `${stair.feature.id}`).toBeDefined();
      expect(walkingElevation(middle, floor)).toBeGreaterThanOrEqual(
        floor! - 1e-6,
      );
      for (const geometry of stairGeometry(stair)) {
        expect(geometry.attributes.position.array.every(Number.isFinite)).toBe(
          true,
        );
        geometry.dispose();
      }
    }
  });
});
