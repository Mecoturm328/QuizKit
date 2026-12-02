import { practiceSwipeAction } from './navigation-utils.mjs';
import { dragIntent, dragRelease } from './practice-drag.mjs';
const editable = 'input,textarea,select,[contenteditable]:not([contenteditable="false"]),[role="textbox"]';
const excluded = editable + ',a,summary,details,.order-item,.matching,.reference-zoom,img,[data-no-swipe]';
const asElement = target => target?.nodeType === 1 ? target : target?.parentElement;
// Only movement this recent (ms) counts towards a flick on release.
const FLICK_WINDOW = 100;

// Native listeners are kept outside React so the production event sequence can
// be tested directly without a browser, a fake hook or synthetic React events.
//
// Two modes. Without `drag`, a swipe is judged when the finger lifts and then
// switches the question (onAction). With `drag` (phones, motion allowed) the
// card follows the finger: once the touch is clearly sideways, drag.start()
// and drag.move(dx) report it on every move, and drag.end(action) says on
// release whether to switch (action) or spring back (null); drag.cancel()
// when the gesture is taken away (another finger, a dialog, touchcancel).
export function attachPracticeSwipeHandlers(element, {
  getOptions,
  onAction,
  onRecognized = () => {},
  drag = null,
  document: doc = globalThis.document,
  window: viewport = globalThis.window,
  now = Date.now
}) {
  let gesture = null;
  const allowed = () => {
    const options = getOptions();
    return options.isMobile && options.enabled && !doc.querySelector('dialog[open],[role="dialog"][aria-modal="true"]');
  };
  function abandon() {
    if (gesture?.dragging) drag?.cancel();
    gesture = null;
  }
  function start(event) {
    abandon();
    const target = asElement(event.target),
      control = target?.closest('button,[role="button"]');
    if (!allowed() || event.touches.length !== 1 || target?.closest(excluded) || control && !control.matches('.answer-option')) return;
    if (asElement(doc.activeElement)?.closest(editable)) return;
    const point = event.touches[0];
    if (point.clientX < 20 || point.clientX > viewport.innerWidth - 20) return;
    gesture = {
      id: point.identifier,
      x: point.clientX,
      y: point.clientY,
      time: now(),
      recognized: false,
      intent: null,
      dragging: false,
      last: {
        x: point.clientX,
        time: now()
      },
      velocity: 0
    };
  }
  function dragMove(event, point, dx, dy) {
    if (!gesture.intent) gesture.intent = dragIntent({
      dx,
      dy
    });
    if (gesture.intent === 'scroll') {
      gesture = null;
      return;
    }
    if (gesture.intent !== 'drag') return;
    if (!gesture.dragging) {
      gesture.dragging = true;
      gesture.recognized = true;
      onRecognized();
      drag.start();
    }
    // Velocity over the latest move, smoothed, for telling a flick apart.
    const time = now(),
      elapsed = Math.max(1, time - gesture.last.time);
    gesture.velocity = gesture.velocity * 0.4 + (point.clientX - gesture.last.x) / elapsed * 0.6;
    gesture.last = {
      x: point.clientX,
      time
    };
    if (event.cancelable) event.preventDefault();
    drag.move(dx);
  }
  function update(event) {
    if (!gesture) return;
    if (!allowed() || event.touches.length !== 1) {
      abandon();
      return;
    }
    const point = [...event.touches].find(t => t.identifier === gesture.id);
    if (!point) {
      abandon();
      return;
    }
    const dx = point.clientX - gesture.x,
      dy = point.clientY - gesture.y;
    if (drag) {
      dragMove(event, point, dx, dy);
      return;
    }
    // Once a vertical scroll begins, it cannot turn into navigation mid-gesture.
    if (!gesture.recognized && Math.abs(dy) > 18 && Math.abs(dy) > Math.abs(dx)) {
      gesture = null;
      return;
    }
    const direction = practiceSwipeAction({
      dx,
      dy,
      duration: now() - gesture.time,
      canPrevious: true,
      canNext: true
    });
    if (direction) {
      gesture.recognized = true;
      onRecognized();
      if (event.cancelable) event.preventDefault();
    } else if (gesture.recognized && event.cancelable) event.preventDefault();
  }
  function end(event) {
    if (!gesture) return;
    const current = gesture;
    gesture = null;
    const point = [...event.changedTouches].find(t => t.identifier === current.id);
    if (!point) return;
    const dx = point.clientX - current.x,
      dy = point.clientY - current.y,
      duration = now() - current.time;
    if (drag) {
      if (!current.dragging) return;
      if (event.cancelable) event.preventDefault();
      onRecognized();
      const options = getOptions();
      // A finger that rested before lifting has no speed left, however fast it
      // moved before the pause: without this a pull, a hesitation and a
      // release meant as "never mind" still counted as a flick.
      const elapsed = Math.max(1, now() - current.last.time);
      const velocity = elapsed > FLICK_WINDOW ? 0 : current.velocity * 0.4 + (point.clientX - current.last.x) / elapsed * 0.6;
      drag.end(allowed() && event.touches.length === 0 ? dragRelease({
        dx,
        velocity,
        width: element.clientWidth || viewport.innerWidth,
        canPrevious: options.canPrevious,
        canNext: options.canNext
      }) : null);
      return;
    }
    const horizontal = practiceSwipeAction({
      dx,
      dy,
      duration,
      canPrevious: true,
      canNext: true
    });
    if (current.recognized || horizontal) {
      onRecognized();
      if (event.cancelable) event.preventDefault();
    }
    const options = getOptions();
    const action = practiceSwipeAction({
      dx,
      dy,
      duration,
      singleTouch: event.touches.length === 0,
      enabled: allowed(),
      canPrevious: options.canPrevious,
      canNext: options.canNext
    });
    if (action) onAction(action);
  }
  function cancel() {
    abandon();
  }
  element.addEventListener('touchstart', start, {
    passive: true
  });
  element.addEventListener('touchmove', update, {
    passive: false
  });
  element.addEventListener('touchend', end, {
    passive: false
  });
  element.addEventListener('touchcancel', cancel, {
    passive: true
  });
  return () => {
    abandon();
    element.removeEventListener('touchstart', start);
    element.removeEventListener('touchmove', update);
    element.removeEventListener('touchend', end);
    element.removeEventListener('touchcancel', cancel);
  };
}

// Keep this guard for the entire practice session, across question DOM changes.
export function attachPracticeSwipeClickGuard(doc, {
  getSurface,
  getDeadline,
  clearDeadline,
  now = Date.now
}) {
  function suppress(event) {
    if (now() > getDeadline() || event.detail === 0 || !getSurface()?.contains(event.target)) return;
    clearDeadline();
    event.preventDefault();
    event.stopImmediatePropagation();
  }
  doc.addEventListener('click', suppress, true);
  return () => doc.removeEventListener('click', suppress, true);
}
