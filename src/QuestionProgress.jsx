import React, { useLayoutEffect, useRef } from 'react';
import { Check, X, RotateCcw } from 'lucide-react';
import { typeLabels } from './api';
import { questionGroups } from './practice-utils.mjs';
import { isSubjective } from '../server/questions.mjs';
export default function QuestionProgress({
  questions,
  records,
  index,
  busy,
  onNavigate,
  scrollPositionRef,
  onRestartType
}) {
  const list = useRef(null);
  useLayoutEffect(() => {
    const element = list.current;
    if (!element || !scrollPositionRef) return;
    const dialog = element.closest('dialog');
    const saved = Math.max(0, Number(scrollPositionRef.current) || 0);
    let frame = 0,
      pending = true;
    const isVisible = () => {
      if (!element.isConnected || !element.clientHeight || !element.getClientRects().length || dialog && !dialog.open) return false;
      const style = getComputedStyle(element);
      return style.visibility !== 'hidden' && ['auto', 'scroll'].includes(style.overflowY);
    };
    const save = () => {
      // Closing a dialog can zero scrollTop before child cleanup. Keep the last
      // visible position, and ignore mount-time scroll events until restored.
      if (!pending && isVisible()) scrollPositionRef.current = element.scrollTop;
    };
    const scheduleRestore = () => {
      if (!pending || frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        if (!isVisible()) return;
        element.scrollTop = saved;
        pending = false;
        scrollPositionRef.current = element.scrollTop;
      });
    };
    // Parent layout effects open the mobile dialog and measure the desktop
    // sidebar after this effect. Retain saved until the list is actually visible.
    if (isVisible()) element.scrollTop = saved;
    scheduleRestore();
    const observer = new ResizeObserver(scheduleRestore);
    observer.observe(element);
    element.addEventListener('scroll', save, {
      passive: true
    });
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      element.removeEventListener('scroll', save);
      save();
    };
  }, [scrollPositionRef]);
  const currentType = questions[index]?.type;
  return <div ref={list} className="question-type-groups" aria-label="按题型查看练习进度">
  {questionGroups(questions, records).map(group => <section className={'question-type-group ' + (group.type === currentType ? 'active-type' : '')} key={group.type}>
   <div className="question-group-heading">
     <h4>{typeLabels[group.type] || group.type}</h4>
     <small aria-label={`已答 ${group.answered} 题，共 ${group.total} 题`}>{group.answered}/{group.total}</small>
     {onRestartType && <button className="restart-type-button" disabled={busy} aria-label={'重新作答' + (typeLabels[group.type] || group.type)} title="重新开始这一题型，保留历史记录" onClick={() => onRestartType(group.type)}>
       <RotateCcw size={12} />
       <span>重做</span>
     </button>}
   </div>
   <div className="question-dots" id={'progress-' + group.type}>{group.items.map(({
          question: item,
          index: i
        }) => {
          const solved = records[item.id]?.result;
          const status = solved ? isSubjective(item.type) ? solved.aiGrading ? `AI ${solved.aiGrading.score} 分 · ${solved.correct ? '已掌握' : '需复习'}` : solved.correct ? '自评已掌握' : '自评需复习' : solved.correct ? '答对' : '答错' : '未作答';
          return <button key={item.id} className={(i === index ? 'current ' : '') + (solved ? solved.correct ? 'right' : 'wrong' : '')} disabled={busy} onClick={() => onNavigate(i)} aria-current={i === index ? 'step' : undefined} aria-label={`前往第 ${i + 1} 题 · ${typeLabels[item.type]} · ${status}`} title={`第 ${i + 1} 题 · ${status}`}>
            <span>{i + 1}</span>
            {solved && (solved.correct ? <Check size={10} aria-hidden="true" /> : <X size={10} aria-hidden="true" />)}
          </button>;
        })}</div>
  </section>)}
 </div>;
}
