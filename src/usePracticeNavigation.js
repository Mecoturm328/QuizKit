import { useCallback, useEffect, useRef, useState } from 'react';
import { practiceKeyboardAction } from './navigation-utils.mjs';
import { createPracticeSlideMotion } from './practice-slide-motion.mjs';
import { attachPracticeSwipeHandlers, attachPracticeSwipeClickGuard } from './practice-swipe.mjs';
const editable = 'input,textarea,select,[contenteditable]:not([contenteditable="false"]),[role="textbox"]';
const modalOpen = () => Boolean(document.querySelector('dialog[open],[role="dialog"][aria-modal="true"]'));
const asElement = target => target instanceof Element ? target : target?.parentElement;
export default function usePracticeNavigation(options) {
  const latest = useRef(options),
    surface = useRef(null),
    suppressClickUntil = useRef(0);
  latest.current = options;
  const [element, setElement] = useState(null),
    [transitioning, setTransitioning] = useState(false);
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
    const media = matchMedia('(prefers-reduced-motion: reduce)');
    const change = () => motion.current.update();
    media.addEventListener('change', change);
    return () => {
      media.removeEventListener('change', change);
      motion.current.destroy();
    };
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
        enabled: latest.current.enabled && !motion.current.isBusy()
      }),
      onAction: navigate,
      onRecognized: () => {
        suppressClickUntil.current = Date.now() + 450;
      }
    });
  }, [element]);
  return {
    surfaceProps: {
      ref: swipeRef,
      inert: transitioning || undefined,
      'data-slide-state': transitioning ? 'moving' : undefined
    },
    navigate,
    transitioning
  };
}
