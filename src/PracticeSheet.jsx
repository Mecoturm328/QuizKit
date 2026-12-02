import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
const SIZE_PREFIX = 'quizkit:sheet-size:';
// Length of the collapse played before a phone sheet closes (styles.css sheet-collapse).
export const SHEET_CLOSE_MS = 200;

// Per-viewer convenience only, so a browser that refuses storage (private
// windows, blocked site data) just falls back to the default size.
function readSize(key) {
  try {
    const saved = JSON.parse(localStorage.getItem(SIZE_PREFIX + key) || 'null');
    return saved && saved.width > 0 && saved.height > 0 ? saved : null;
  } catch {
    return null;
  }
}
function writeSize(key, size) {
  try {
    localStorage.setItem(SIZE_PREFIX + key, JSON.stringify(size));
  } catch {
    /* storage unavailable; the panel simply opens at its default size next time */
  }
}
export default function PracticeSheet({
  title,
  onClose,
  children,
  className = '',
  resizeKey = ''
}) {
  const ref = useRef(null);
  // Phone sheets stretch up when they open and collapse before they close.
  // Closing from inside the sheet (×, Esc / back, the backdrop) plays the
  // collapse first; the desktop panel and reduced motion close at once.
  const [closing, setClosing] = useState(false);
  const closeTimer = useRef(null);
  useEffect(() => () => clearTimeout(closeTimer.current), []);
  function requestClose() {
    if (closing) return;
    const animated = !resizeKey && !matchMedia('(prefers-reduced-motion: reduce)').matches && matchMedia('(max-width: 760px)').matches;
    if (!animated) {
      onClose();
      return;
    }
    setClosing(true);
    closeTimer.current = setTimeout(onClose, SHEET_CLOSE_MS);
  }
  useLayoutEffect(() => {
    const dialog = ref.current,
      previousOverflow = document.documentElement.style.overflow;
    document.documentElement.style.overflow = 'hidden';
    dialog.showModal();
    return () => {
      dialog.close();
      document.documentElement.style.overflow = previousOverflow;
    };
  }, []);

  // Restore the size the user dragged the panel to last time, then keep it up
  // to date. The restore has to happen before the first paint, and the first
  // ResizeObserver callbacks are ignored so that a panel the user has never
  // resized does not get its automatic size written down as a preference.
  useLayoutEffect(() => {
    if (!resizeKey) return undefined;
    const dialog = ref.current;
    const fit = (value, available) => Math.max(280, Math.min(value, available - 32));
    const saved = readSize(resizeKey);
    if (saved) {
      dialog.style.width = fit(saved.width, window.innerWidth) + 'px';
      dialog.style.height = fit(saved.height, window.innerHeight) + 'px';
    }
    // observe() always delivers one callback for the current size. Skip exactly
    // that one, so a panel the user has never dragged does not get its
    // automatic (viewport-relative) size written down as a preference. A
    // requestAnimationFrame guard does NOT work here: animation-frame callbacks
    // run before resize-observer delivery in the same frame, so the flag would
    // already be open when the first observation arrives.
    let bootstrap = true;
    const observer = new ResizeObserver(() => {
      if (bootstrap) {
        bootstrap = false;
        return;
      }
      if (dialog.offsetWidth && dialog.offsetHeight) writeSize(resizeKey, {
        width: Math.round(dialog.offsetWidth),
        height: Math.round(dialog.offsetHeight)
      });
    });
    observer.observe(dialog);
    return () => observer.disconnect();
  }, [resizeKey]);
  return <dialog ref={ref} className={'practice-sheet ' + (resizeKey ? 'practice-sheet-resizable ' : '') + (closing ? 'closing ' : '') + className} aria-label={title} inert={closing || undefined} onCancel={e => {
    e.preventDefault();
    requestClose();
  }} onClick={e => {
    // A click whose target is the dialog itself is usually the backdrop, but
    // finishing a drag on the CSS resize grabber produces exactly the same
    // event. Tell them apart by the pointer position: only a press outside the
    // dialog's own box is a backdrop click. detail === 0 means the "click" came
    // from the keyboard, where the coordinates are meaningless.
    if (e.target !== e.currentTarget || e.detail === 0) return;
    const box = e.currentTarget.getBoundingClientRect();
    if (e.clientX < box.left || e.clientX > box.right || e.clientY < box.top || e.clientY > box.bottom) requestClose();
  }}>
  <div className="practice-sheet-header">
    <h2>{title}</h2>
    <button className="icon-button" aria-label="关闭面板" autoFocus onClick={requestClose}>
      <X size={21} />
    </button>
  </div>
  <div className="practice-sheet-body">{children}</div>
 </dialog>;
}
