// The phone's question card follows the finger: these are the pure rules for
// how far it moves and whether letting go switches the question. Kept apart
// from the DOM so they can be tested in Node.

// Movement must be this many pixels, and clearly sideways, before the card
// starts following; below that a touch is still a tap or a vertical scroll.
export const DRAG_SLOP = 10;
// Gap between the current card and the neighbour sliding in beside it.
export const DRAG_GAP = 16;

// Decide what a moving touch is. 'drag' locks it to the card for the rest of
// the gesture; 'scroll' hands it to the page for good; null waits for more.
export function dragIntent({
  dx,
  dy
}) {
  const ax = Math.abs(dx),
    ay = Math.abs(dy);
  if (ax < DRAG_SLOP && ay < DRAG_SLOP) return null;
  if (ax > ay * 1.2 && ax >= DRAG_SLOP) return 'drag';
  if (ay >= DRAG_SLOP) return 'scroll';
  return null;
}

// How far the card moves for a finger movement of dx. Past the first or last
// question there is nothing to reveal, so it gives way only a little (a
// rubber band), which tells the student there is no further question.
export function dragOffset(dx, {
  canPrevious,
  canNext,
  width = 375
}) {
  if (!Number.isFinite(dx)) return 0;
  const blocked = dx > 0 && !canPrevious || dx < 0 && !canNext;
  if (!blocked) return dx;
  const limit = width * 0.18;
  return Math.sign(dx) * limit * (1 - Math.exp(-Math.abs(dx) / (limit * 2.5)));
}

// Letting go switches the question when the card went past a quarter of its
// width, or when it was flicked (fast enough over a short distance). Anything
// else springs back. A flick against the direction already dragged does not
// count: pulling far right and flicking left should not jump to "next".
export function dragRelease({
  dx,
  velocity = 0,
  width = 375,
  canPrevious,
  canNext
}) {
  if (!Number.isFinite(dx) || !Number.isFinite(velocity)) return null;
  const far = Math.abs(dx) > width * 0.25;
  const flick = Math.abs(dx) > 36 && Math.abs(velocity) > 0.45 && Math.sign(velocity) === Math.sign(dx);
  if (!far && !flick) return null;
  if (dx < 0) return canNext ? 'next' : null;
  return canPrevious ? 'previous' : null;
}

// Where the card ends when the question switches: one card width plus the gap,
// away from the direction of travel.
export function dragTarget(action, width) {
  if (action === 'next') return -(width + DRAG_GAP);
  if (action === 'previous') return width + DRAG_GAP;
  return 0;
}
