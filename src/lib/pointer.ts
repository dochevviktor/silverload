/**
 * Keeps pointer events coming to `element` for as long as the button is held, wherever the
 * pointer goes. Without it a drag would stop the moment the pointer left the element.
 */
export function capturePointer(element: Element, pointerId: number): void {
  try {
    element.setPointerCapture(pointerId);
  } catch {
    // The pointer is already gone, as can happen when a press is very short. Nothing is lost:
    // the drag then ends when the pointer leaves the element.
  }
}
