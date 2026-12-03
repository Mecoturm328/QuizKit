import { BookOpen, Layers, Loader2, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';

// Keeps a conditionally rendered popup mounted long enough to play its exit
// animation after `open` turns false. Returns [mounted, closing]. With reduced
// motion it unmounts at once, since there is nothing to wait for.
export function usePresence(open, duration = 150) {
  const [mounted, setMounted] = useState(open);
  const [closing, setClosing] = useState(false);
  useEffect(() => {
    if (open) {
      setMounted(true);
      setClosing(false);
      return undefined;
    }
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
      setMounted(false);
      return undefined;
    }
    setClosing(true);
    const timer = setTimeout(() => {
      setMounted(false);
      setClosing(false);
    }, duration);
    return () => clearTimeout(timer);
  }, [open, duration]);
  return [mounted || open, closing && !open];
}
export function Logo() {
  return <div className="brand">
    <span className="logo"><Layers size={25} /></span>
    <div className="brand-wordmark"><strong>QuizKit</strong></div>
  </div>;
}
export function Spinner({
  text = '加载中…'
}) {
  return <div className="loading"><Loader2 className="spin" size={22} />{text}</div>;
}
export function Empty({
  icon: Icon = BookOpen,
  title,
  detail,
  action
}) {
  return <div className="empty">
    <span className="empty-icon"><Icon size={30} /></span>
    <h3>{title}</h3>
    <p>{detail}</p>
    {action}
  </div>;
}
export function Toggle({
  value,
  onChange,
  label
}) {
  return <button type="button" className={'toggle ' + (value ? 'on' : '')} role="switch" aria-checked={value} aria-label={label} onClick={() => onChange(!value)}>
    <span />
  </button>;
}
export function Modal({
  title,
  onClose,
  children
}) {
  const ref = useRef();
  // Read at the first render, before a child's autoFocus moves focus inside.
  const opener = useRef(document.activeElement);
  // Parents usually pass an inline onClose, a new function every render; the
  // effects below must not re-run for it, or each re-run (a toast appearing,
  // say) would pull focus out of whatever field is being typed in.
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const node = ref.current;
    // A field inside that asked for focus (autoFocus) keeps it.
    if (!node.contains(document.activeElement)) node.focus();
    const handle = e => {
      if (e.key === 'Escape') close.current();
      if (e.key === 'Tab') {
        // Only what Tab can actually reach: a disabled last button would
        // otherwise let focus slip out behind the dialog.
        const els = [...node.querySelectorAll('button,input,select,textarea,a[href],[tabindex="0"]')].filter(el => !el.disabled && !el.closest('fieldset:disabled'));
        const first = els[0],
          last = els[els.length - 1];
        if (!node.contains(document.activeElement)) {
          e.preventDefault();
          (e.shiftKey ? last : first)?.focus();
        } else if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last?.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first?.focus();
        }
      }
    };
    document.addEventListener('keydown', handle);
    return () => {
      document.removeEventListener('keydown', handle);
      // Only when the dialog has really gone (StrictMode re-runs effects with
      // the dialog still on the page).
      if (!node.isConnected) opener.current?.focus();
    };
  }, []);
  return <div className="modal-scrim" onMouseDown={e => e.target === e.currentTarget && close.current()}>
    <section className="modal glass" ref={ref} tabIndex={-1} role="dialog" aria-modal="true" aria-label={title}>
      <div className="section-heading">
        <h2>{title}</h2>
        <button className="icon-button" aria-label="关闭" onClick={onClose}><X size={20} /></button>
      </div>
      {children}
    </section>
  </div>;
}
