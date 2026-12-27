/** Where a tab sits in the strip, in window coordinates. */
export interface Slot {
  left: number;
  width: number;
}

const centre = (slot: Slot) => slot.left + slot.width / 2;

/**
 * The position a dragged tab would be dropped at. `slots` are the tabs as they were when the
 * drag began, `from` is the dragged tab and `dx` is how far the pointer has moved since.
 * A tab takes the place of a neighbour once it covers more than half of it, that is once its
 * leading edge has passed the neighbour's centre.
 */
export function dropIndex(slots: readonly Slot[], from: number, dx: number): number {
  const dragged = slots[from];
  if (!dragged) return from;
  const left = dragged.left + dx;
  const right = left + dragged.width;

  let target = from;
  for (let index = from + 1; index < slots.length; index++) {
    if (right > centre(slots[index] as Slot)) target = index;
  }
  for (let index = from - 1; index >= 0; index--) {
    if (left < centre(slots[index] as Slot)) target = index;
  }
  return target;
}

/** How far a drag may move the tab: not past either end of the strip. */
export function clampDrag(slots: readonly Slot[], from: number, dx: number): number {
  const dragged = slots[from];
  const first = slots[0];
  const last = slots[slots.length - 1];
  if (!dragged || !first || !last) return 0;
  const min = first.left - dragged.left;
  const max = last.left + last.width - (dragged.left + dragged.width);
  return Math.min(Math.max(dx, min), max);
}

/**
 * How far the tab at `index` moves aside while the tab `from` hovers over position `to`:
 * the tabs in between shift by the width of the dragged tab.
 */
export function shiftFor(index: number, from: number, to: number, distance: number): number {
  if (from < to && index > from && index <= to) return -distance;
  if (to < from && index >= to && index < from) return distance;
  return 0;
}
