import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { practiceKeyboardAction } from './navigation-utils.mjs';
import { createPracticeSlideMotion } from './practice-slide-motion.mjs';
import { attachPracticeSwipeHandlers, attachPracticeSwipeClickGuard } from './practice-swipe.mjs';
import { dragOffset, dragTarget } from './practice-drag.mjs';
const reduceMotionQuery = '(prefers-reduced-motion: reduce)';
const editable = 'input,textarea,select,[contenteditable]:not([contenteditable="false"]),[role="textbox"]';
const modalOpen = () => Boolean(document.querySelector('dialog[open],[role="dialog"][aria-modal="true"]'));
const asElement = target => target instanceof Element ? target : target?.parentElement;
export default function usePracticeNavigation(options) {
  const latest = useRef(options),
    surface = useRef(null),
    suppressClickUntil = useRef(0);
  latest.current = options;
  const [element, setElement] = useState(null),
    [transitioning, setTransitioning] = useState(false),
    // Phones: while a finger drags the card, the previous and next questions
    // are rendered beside it (Practice reads `peeking`).
    [peeking, setPeeking] = useState(false),
    [reducedMotion, setReducedMotion] = useState(() => typeof matchMedia === 'function' && matchMedia(reduceMotionQuery).matches);
  const dragState = useRef(null);
  const motion = useRef(null);
  if (!motion.current) motion.current = createPracticeSlideMotion({
    getState: () => ({
      ...latest.current,
      blocked: latest.current.blocked || modalOpen()
    }),
    onNavigate: action => invoke(action),
    onBusy: value => {
      setTransitioning(value);
      if (value) latest.current.onNavigationStart?.();
    },
    reducedMotion: () => matchMedia('(prefers-reduced-motion: reduce)').matches
  });
  const swipeRef = useCallback(node => {
    surface.current = node;
    motion.current.setSurface(node);
    setElement(node);
  }, []);
  const navigate = useCallback(action => motion.current.navigate(action), []);
  useEffect(() => {
    motion.current.update();
  });
  useEffect(() => {
    const media = matchMedia(reduceMotionQuery);
    const change = () => {
      setReducedMotion(media.matches);
      motion.current.update();
    };
    media.addEventListener('change', change);
    return () => {
      media.removeEventListener('change', change);
      motion.current.destroy();
    };
  }, []);
  // The card and its neighbours move together through one CSS variable on the
  // layout (--drag); writing it directly keeps a re-render off every touchmove.
  const layer = () => surface.current?.parentElement ?? null;
  function resetDrag() {
    const state = dragState.current;
    if (state?.timer) clearTimeout(state.timer);
    dragState.current = null;
    const node = layer();
    if (node) {
      node.classList.remove('swipe-dragging', 'swipe-settling');
      node.style.removeProperty('--drag');
      node.style.removeProperty('--peek-height');
      node.style.removeProperty('--peek-top');
    }
    setPeeking(false);
    setTransitioning(false);
  }
  function settleDrag(action) {
    const state = dragState.current,
      node = layer();
    if (!state || !node) {
      resetDrag();
      return;
    }
    state.settling = true;
    setTransitioning(true);
    node.classList.add('swipe-settling');
    node.style.setProperty('--drag', dragTarget(action, state.width) + 'px');
    let done = false;
    const finish = () => {
      if (done || dragState.current !== state) return;
      done = true;
      node.removeEventListener('transitionend', onEnd);
      // Something else may have moved on while the card settled (an answer's
      // auto-advance, a jump from the progress sheet, a dialog): switching now
      // would skip a question or act behind the dialog.
      const options = latest.current;
      const stillHere = options.questionId === state.questionId && options.enabled && !options.blocked && !modalOpen();
      if (!action || !stillHere) {
        resetDrag();
        return;
      }
      // Switch the question; the layout effect below resets the drag in the
      // same commit that renders the new card, so the neighbour that slid in
      // is replaced by the real card without a visible jump.
      state.awaiting = state.questionId;
      invoke(action);
      state.timer = setTimeout(resetDrag, 700);
    };
    const onEnd = event => {
      if (event.target === surface.current && event.propertyName === 'transform') finish();
    };
    node.addEventListener('transitionend', onEnd);
    state.timer = setTimeout(finish, 360);
  }
  const drag = useRef({
    start() {
      const node = layer(),
        current = surface.current;
      if (!node || !current) return;
      dragState.current = {
        width: current.clientWidth,
        questionId: latest.current.questionId,
        settling: false,
        awaiting: null,
        timer: null
      };
      // A drag is navigation: hold the auto-advance after a correct answer so
      // its timer cannot switch the question underneath the finger.
      latest.current.onNavigationStart?.();
      node.style.setProperty('--peek-height', current.clientHeight + 'px');
      // The card may sit below some padding of the layout; the neighbours line up with it.
      node.style.setProperty('--peek-top', current.offsetTop + 'px');
      node.style.setProperty('--drag', '0px');
      node.classList.add('swipe-dragging');
      setPeeking(true);
    },
    move(dx) {
      const state = dragState.current,
        node = layer();
      if (!state || state.settling || !node) return;
      node.style.setProperty('--drag', dragOffset(dx, {
        canPrevious: latest.current.canPrevious,
        canNext: latest.current.canNext,
        width: state.width
      }) + 'px');
    },
    end(action) {
      if (!dragState.current || dragState.current.settling) return;
      settleDrag(action);
    },
    cancel() {
      if (!dragState.current || dragState.current.settling) return;
      settleDrag(null);
    }
  });
  useLayoutEffect(() => {
    const state = dragState.current;
    // The awaited switch has rendered, or the question changed some other way
    // mid-drag: either way the card and its neighbours go back to rest.
    if (state && latest.current.questionId !== (state.awaiting ?? state.questionId)) resetDrag();
  }, [options.questionId]);
  useEffect(() => () => {
    if (dragState.current?.timer) clearTimeout(dragState.current.timer);
  }, []);
  function invoke(action) {
    if (action === 'previous') latest.current.onPrevious(); else if (action === 'next') latest.current.onNext(); else if (action === 'submit') latest.current.onSubmit();
  }
  useEffect(() => {
    function onKeyDown(event) {
      const target = asElement(event.target),
        inside = surface.current?.contains(target);
      let targetKind = 'plain';
      // A code block only takes the arrow keys when it really scrolls sideways;
      // otherwise focusing it must not cost the student Enter or arrow navigation.
      const code = target?.closest('.code-block pre');
      if (code) targetKind = (event.key === 'ArrowLeft' || event.key === 'ArrowRight') && code.scrollWidth > code.clientWidth + 1 ? 'widget' : 'plain'; else if (target?.closest('.order-item,.matching,[role="slider"],[role="listbox"]')) targetKind = 'widget'; else if (target?.closest(editable)) targetKind = inside && target.matches('.blank-fields input') ? 'blank-input' : 'editable'; else if (target?.closest('button,a,summary,[role="button"]')) targetKind = !inside ? 'outside-control' : target.closest('.answer-option') ? 'answer-option' : 'control';
      const action = practiceKeyboardAction({
        ...latest.current,
        enabled: latest.current.enabled && !motion.current.isBusy(),
        key: event.key,
        keyCode: event.keyCode,
        repeat: event.repeat,
        isComposing: event.isComposing,
        defaultPrevented: event.defaultPrevented,
        altKey: event.altKey,
        ctrlKey: event.ctrlKey,
        metaKey: event.metaKey,
        shiftKey: event.shiftKey,
        targetKind,
        modalOpen: modalOpen()
      });
      if (!action) return;
      event.preventDefault();
      invoke(action);
    }
    document.addEventListener('keydown', onKeyDown);
    const removeClickGuard = attachPracticeSwipeClickGuard(document, {
      getSurface: () => surface.current,
      getDeadline: () => suppressClickUntil.current,
      clearDeadline: () => {
        suppressClickUntil.current = 0;
      }
    });
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      removeClickGuard();
    };
  }, []);
  useEffect(() => {
    if (!element) return;
    return attachPracticeSwipeHandlers(element, {
      getOptions: () => ({
        ...latest.current,
        enabled: latest.current.enabled && !motion.current.isBusy() && !dragState.current?.settling
      }),
      onAction: navigate,
      onRecognized: () => {
        suppressClickUntil.current = Date.now() + 450;
      },
      // Following the finger is motion; with reduced motion a swipe switches
      // the question on release, as before.
      drag: reducedMotion ? null : drag.current
    });
  }, [element, reducedMotion]);
  return {
    surfaceProps: {
      ref: swipeRef,
      inert: transitioning || undefined,
      'data-slide-state': transitioning ? 'moving' : undefined
    },
    navigate,
    transitioning,
    peeking
  };
}
