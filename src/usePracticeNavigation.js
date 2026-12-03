import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { practiceKeyboardAction } from './navigation-utils.mjs';
import { createPracticeSlideMotion } from './practice-slide-motion.mjs';
import { attachPracticeSwipeHandlers, attachPracticeSwipeClickGuard } from './practice-swipe.mjs';
import { dragOffset, dragTarget } from './practice-drag.mjs';
const reduceMotionQuery = '(prefers-reduced-motion: reduce)';
const editable = 'input,textarea,select,[contenteditable]:not([contenteditable="false"]),[role="textbox"]';
const modalOpen = () => Boolean(document.querySelector('dialog[open],[role="dialog"][aria-modal="true"]'));
const asElement = target => target instanceof Element ? target : target?.parentElement;
// Whether part of el shows inside the window and every scrolling box around it.
function inView(el) {
  const rect = el.getBoundingClientRect();
  let top = 0,
    bottom = window.innerHeight;
  for (let box = el.parentElement; box && box !== document.body; box = box.parentElement) {
    if (!/(auto|scroll|hidden|clip)/.test(getComputedStyle(box).overflowY)) continue;
    const r = box.getBoundingClientRect();
    top = Math.max(top, r.top);
    bottom = Math.min(bottom, r.bottom);
  }
  return rect.height > 0 && rect.bottom > top + 1 && rect.top < bottom - 1;
}
export default function usePracticeNavigation(options) {
  const latest = useRef(options),
    surface = useRef(null),
    suppressClickUntil = useRef(0),
    // The option that holds focus only because it was clicked: Chrome focuses
    // buttons on click without showing it, and Enter there must still submit.
    clickedOption = useRef(null);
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
      // Options that can still be chosen: none once answered (they are disabled),
      // and then ↑/↓ go back to scrolling the page.
      const options = surface.current ? [...surface.current.querySelectorAll('.answer-option:not(:disabled)')] : [];
      const focusedOption = target?.closest('.answer-option');
      const vertical = event.key === 'ArrowDown' || event.key === 'ArrowUp';
      // A focused box that scrolls on its own (the 放大查看 image, a tall code
      // block) keeps ↑/↓ while it can still move that way.
      const box = vertical ? target?.closest('[tabindex]:not(.answer-option),pre') : null;
      if (box && surface.current?.contains(box) && /(auto|scroll)/.test(getComputedStyle(box).overflowY) && (event.key === 'ArrowDown' ? box.scrollTop + box.clientHeight < box.scrollHeight - 1 : box.scrollTop > 0)) targetKind = 'widget';
      // An option that keeps focus after ↑ scrolled the page back to the stem
      // no longer counts as the starting point: ↓ scrolls down to the options
      // again before stepping, instead of jumping straight past A.
      let optionIndex = options.indexOf(focusedOption);
      if (vertical && optionIndex >= 0 && !inView(focusedOption)) optionIndex = -1;
      if (event.key === 'Tab') clickedOption.current = null;
      let canEnterOptions = false;
      if (options.length && optionIndex < 0 && vertical) {
        // From outside, ↓ lands on the first option and ↑ on the last, but only
        // when that option is already in view — otherwise the arrow scrolls, so
        // a long stem or code block can still be read. ↑ only enters from below
        // the options (上一题/下一题); from the stem above it scrolls back up.
        const down = event.key === 'ArrowDown',
          entry = options[down ? 0 : options.length - 1],
          group = entry.parentElement,
          below = Boolean(target && !target.contains(group) && !group.contains(target) && group.compareDocumentPosition(target) & Node.DOCUMENT_POSITION_FOLLOWING);
        canEnterOptions = (down || below) && inView(entry);
      }
      const action = practiceKeyboardAction({
        ...latest.current,
        enabled: latest.current.enabled && !motion.current.isBusy(),
        optionCount: options.length,
        optionIndex,
        canEnterOptions,
        optionKeyboardFocused: Boolean(focusedOption) && focusedOption !== clickedOption.current,
        optionInView: !focusedOption || event.key !== 'Enter' || inView(focusedOption),
        optionSelected: Boolean(focusedOption?.classList.contains('selected')),
        multiple: latest.current.questionType === 'multiple',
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
      if (action === 'ignore') return;
      if (action === 'reveal-option') {
        focusedOption.scrollIntoView({
          block: 'nearest'
        });
        return;
      }
      if (action === 'option-next' || action === 'option-previous') {
        const step = action === 'option-next' ? 1 : -1;
        const next = optionIndex < 0 ? step > 0 ? 0 : options.length - 1 : optionIndex + step;
        clickedOption.current = null;
        options[next].focus();
        return;
      }
      invoke(action);
    }
    function onPointerDown(event) {
      clickedOption.current = asElement(event.target)?.closest('.answer-option') ?? null;
    }
    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('pointerdown', onPointerDown, true);
    const removeClickGuard = attachPracticeSwipeClickGuard(document, {
      getSurface: () => surface.current,
      getDeadline: () => suppressClickUntil.current,
      clearDeadline: () => {
        suppressClickUntil.current = 0;
      }
    });
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('pointerdown', onPointerDown, true);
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
