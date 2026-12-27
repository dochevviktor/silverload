import { describe, expect, it } from 'vitest';
import { clampDrag, dropIndex, shiftFor, type Slot } from './reorder';

/** Four tabs, 100 wide, 2 apart, starting at x = 50. */
const slots: Slot[] = [0, 1, 2, 3].map((index) => ({ left: 50 + index * 102, width: 100 }));

describe('dropIndex', () => {
  it('stays put for small movements', () => {
    expect(dropIndex(slots, 1, 0)).toBe(1);
    expect(dropIndex(slots, 1, 50)).toBe(1);
    expect(dropIndex(slots, 1, -50)).toBe(1);
  });

  it('takes a neighbour’s place once more than half of it is covered', () => {
    expect(dropIndex(slots, 1, 52)).toBe(1);
    expect(dropIndex(slots, 1, 53)).toBe(2);
    expect(dropIndex(slots, 1, -52)).toBe(1);
    expect(dropIndex(slots, 1, -53)).toBe(0);
  });

  it('reaches both ends, although a drag stops at the ends of the strip', () => {
    expect(dropIndex(slots, 0, clampDrag(slots, 0, 9999))).toBe(3);
    expect(dropIndex(slots, 3, clampDrag(slots, 3, -9999))).toBe(0);
    expect(dropIndex(slots, 2, clampDrag(slots, 2, 9999))).toBe(3);
  });

  it('handles tabs of different widths', () => {
    const uneven: Slot[] = [
      { left: 0, width: 200 },
      { left: 202, width: 60 },
      { left: 264, width: 120 },
    ];
    expect(dropIndex(uneven, 1, -100)).toBe(1);
    expect(dropIndex(uneven, 1, -103)).toBe(0);
    expect(dropIndex(uneven, 0, clampDrag(uneven, 0, 9999))).toBe(2);
  });

  it('can travel over several tabs', () => {
    expect(dropIndex(slots, 0, 320)).toBe(3);
    expect(dropIndex(slots, 3, -320)).toBe(0);
    expect(dropIndex(slots, 0, 210)).toBe(2);
  });

  it('copes with a position that does not exist', () => {
    expect(dropIndex(slots, 9, 100)).toBe(9);
    expect(dropIndex([], 0, 100)).toBe(0);
  });
});

describe('clampDrag', () => {
  it('keeps the dragged tab inside the strip', () => {
    expect(clampDrag(slots, 1, 10)).toBe(10);
    expect(clampDrag(slots, 1, -500)).toBe(-102);
    expect(clampDrag(slots, 1, 500)).toBe(204);
    expect(clampDrag(slots, 0, -5)).toBe(0);
    expect(clampDrag(slots, 3, 5)).toBe(0);
  });
});

describe('shiftFor', () => {
  it('moves the tabs in between out of the way', () => {
    // Dragging the first tab to the third position: the second and third move left.
    expect([0, 1, 2, 3].map((index) => shiftFor(index, 0, 2, 102))).toEqual([0, -102, -102, 0]);
    // Dragging the last tab to the second position: the second and third move right.
    expect([0, 1, 2, 3].map((index) => shiftFor(index, 3, 1, 102))).toEqual([0, 102, 102, 0]);
  });

  it('moves nothing while the tab hovers over its own place', () => {
    expect([0, 1, 2, 3].map((index) => shiftFor(index, 2, 2, 102))).toEqual([0, 0, 0, 0]);
  });
});
