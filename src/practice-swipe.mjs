import { practiceSwipeAction } from './navigation-utils.mjs';
const editable = 'input,textarea,select,[contenteditable]:not([contenteditable="false"]),[role="textbox"]';
const excluded = editable + ',a,summary,details,.order-item,.matching,.reference-zoom,img,[data-no-swipe]';
const asElement = target => target?.nodeType === 1 ? target : target?.parentElement;

// Native listeners are kept outside React so the production event sequence can
// be tested directly without a browser, a fake hook or synthetic React events.
export function attachPracticeSwipeHandlers(element, {
  getOptions,
  onAction,
  onRecognized = () => {},
  document: doc = globalThis.document,
  window: viewport = globalThis.window,
  now = Date.now
}) {
  let gesture = null;
  const allowed = () => {
    const options = getOptions();
    return options.isMobile && options.enabled && !doc.querySelector('dialog[open],[role="dialog"][aria-modal="true"]');
  };
  function start(event) {
    gesture = null;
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
      recognized: false
    };
  }
  function update(event) {
    if (!gesture) return;
    if (!allowed() || event.touches.length !== 1) {
      gesture = null;
      return;
    }
    const point = [...event.touches].find(t => t.identifier === gesture.id);
    if (!point) {
      gesture = null;
      return;
    }
    const dx = point.clientX - gesture.x,
      dy = point.clientY - gesture.y;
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
    gesture = null;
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
    gesture = null;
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
