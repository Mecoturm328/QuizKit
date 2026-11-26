import React, { useLayoutEffect, useRef } from 'react';
import { X } from 'lucide-react';
export default function PracticeSheet({
  title,
  onClose,
  children,
  className = ''
}) {
  const ref = useRef(null);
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
  return <dialog ref={ref} className={'practice-sheet ' + className} aria-label={title} onCancel={e => {
    e.preventDefault();
    onClose();
  }} onClick={e => {
    if (e.target === e.currentTarget) onClose();
  }}>
  <div className="practice-sheet-header">
    <h2>{title}</h2>
    <button className="icon-button" aria-label="关闭面板" autoFocus onClick={onClose}>
      <X size={21} />
    </button>
  </div>
  <div className="practice-sheet-body">{children}</div>
 </dialog>;
}
