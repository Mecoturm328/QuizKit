import React, { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { CheckCircle2, ChevronDown, X } from 'lucide-react';
import './practice-accuracy.css';
export default function PracticeAccuracy({
  summary
}) {
  const id = useId();
  const buttonRef = useRef(null),
    panelRef = useRef(null),
    closeTimer = useRef(null),
    pinned = useRef(false);
  const [open, setOpen] = useState(false),
    [position, setPosition] = useState({
      left: 12,
      top: 12,
      placement: 'bottom'
    });
  const rate = value => value == null ? '—' : value + '%';
  function cancelClose() {
    clearTimeout(closeTimer.current);
  }
  function close() {
    cancelClose();
    pinned.current = false;
    setOpen(false);
  }
  function show() {
    cancelClose();
    setOpen(true);
  }
  function scheduleClose() {
    cancelClose();
    if (pinned.current || buttonRef.current?.matches(':focus-visible')) return;
    closeTimer.current = setTimeout(() => setOpen(false), 160);
  }
  useEffect(() => () => clearTimeout(closeTimer.current), []);
  useLayoutEffect(() => {
    if (!open) return;
    function place() {
      const trigger = buttonRef.current?.getBoundingClientRect(),
        panel = panelRef.current;
      if (!trigger || !panel) return;
      const width = panel.offsetWidth,
        height = panel.offsetHeight;
      const left = Math.max(12, Math.min(trigger.right - width, window.innerWidth - width - 12));
      const below = trigger.bottom + 8;
      const above = trigger.top - height - 8;
      const preferred = below + height <= window.innerHeight - 12 ? below : above >= 12 ? above : below;
      const top = Math.max(12, Math.min(preferred, window.innerHeight - height - 12));
      setPosition({
        left,
        top,
        placement: preferred === above ? 'top' : 'bottom'
      });
    }
    place();
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    return () => {
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
    };
  }, [open, summary.answered, summary.correct, summary.wrong]);
  useEffect(() => {
    if (!open) return;
    function dismiss(e) {
      if (e.type === 'keydown') {
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          close();
        }
        return;
      }
      if (!buttonRef.current?.contains(e.target) && !panelRef.current?.contains(e.target)) close();
    }
    document.addEventListener('pointerdown', dismiss);
    document.addEventListener('keydown', dismiss);
    return () => {
      document.removeEventListener('pointerdown', dismiss);
      document.removeEventListener('keydown', dismiss);
    };
  }, [open]);
  function blur(e) {
    if (buttonRef.current?.contains(e.relatedTarget) || panelRef.current?.contains(e.relatedTarget)) return;
    close();
  }
  return <>
  <button ref={buttonRef} type="button" className={'practice-accuracy-bubble ' + (open ? 'expanded' : '')} aria-expanded={open} aria-controls={open ? id : undefined} aria-label={`正确率 ${rate(summary.correctRate)}，${open ? '收起' : '查看'}答题统计`} onPointerEnter={e => {
      if (e.pointerType === 'mouse' || e.pointerType === 'pen') show();
    }} onPointerLeave={scheduleClose} onFocus={e => {
      if (e.currentTarget.matches(':focus-visible')) show();
    }} onBlur={blur} onClick={() => {
      if (pinned.current) close(); else {
        pinned.current = true;
        show();
      }
    }}>
    <CheckCircle2 size={14} aria-hidden="true" />
    <span>正确率</span>
    <strong aria-live="polite">{rate(summary.correctRate)}</strong>
    <ChevronDown size={13} aria-hidden="true" />
  </button>
  {open && createPortal(<section ref={panelRef} id={id} className="practice-accuracy-popover" data-placement={position.placement} style={{
      left: position.left,
      top: position.top
    }} role="region" aria-label="答题正确率详情" onPointerEnter={cancelClose} onPointerLeave={scheduleClose} onBlur={blur}>
   <div className="practice-accuracy-heading">
     <strong>答题统计</strong>
     <span>已答 {summary.answered} / {summary.total}</span>
   </div>
   <div className="practice-accuracy-stats">
    <div className="accuracy-correct">
      <span><CheckCircle2 size={14} aria-hidden="true" />正确</span>
      <strong>{summary.correct}<small>题</small></strong>
      <span>正确率 <b>{rate(summary.correctRate)}</b></span>
    </div>
    <div className="accuracy-wrong">
      <span><X size={14} aria-hidden="true" />错误</span>
      <strong>{summary.wrong}<small>题</small></strong>
      <span>错误率 <b>{rate(summary.wrongRate)}</b></span>
    </div>
   </div>
   <p className="practice-accuracy-note">按已答题目计算；主观题按 AI 评分（80 分及以上）或自评的掌握结果计入。{summary.answered === 0 ? '尚未作答，暂不计算正确率。' : ''}</p>
  </section>, buttonRef.current?.closest('dialog[open]') || document.body)}
 </>;
}
