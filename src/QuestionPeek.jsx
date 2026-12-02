import React from 'react';
import { Check, X } from 'lucide-react';
import QuestionPrompt from './QuestionPrompt';
import { typeLabels } from './api';

// What the previous or next question looks like, shown beside the current card
// while a finger drags it on a phone. It mirrors the top of the real card —
// tags, number, prompt, options with any saved result — so that when the drag
// switches the question, the real card replaces it without a visible jump.
// Read-only: inert, hidden from assistive technology, no handlers.
export default function QuestionPeek({
  question: q,
  number,
  record,
  side,
  memorizing
}) {
  if (!q) return null;
  const answer = record?.answer,
    result = memorizing ? null : record?.result;
  const choice = ['single', 'multiple', 'boolean'].includes(q.type);
  return <div className="swipe-peek" data-side={side} aria-hidden="true" inert>
    <section className={'quiz-card glass question-type-' + q.type}>
      <div className="quiz-toolbar"><div className="question-tags">
        <span className="tag">{typeLabels[q.type]}</span>
        <span className="tag neutral">{q.difficulty}</span>
        <span>{q.tag}</span>
      </div></div>
      <div className="question-index">QUESTION {String(number).padStart(2, '0')}</div>
      <QuestionPrompt question={q} />
      {choice && <div className={'answer-options ' + (q.type === 'boolean' ? 'boolean-options' : '')}>{q.options.map(o => {
          const selected = Array.isArray(answer) ? answer.includes(o.id) : answer === o.id;
          const correct = result && (Array.isArray(result.answer) ? result.answer.includes(o.id) : result.answer === o.id);
          return <div key={o.id} className={'answer-option ' + (selected && !result ? 'selected ' : '') + (result ? correct ? 'correct' : selected ? 'incorrect' : 'muted' : '')}>
            <span className={'option-letter ' + (q.type === 'multiple' ? 'square' : '')}>
              {result && correct ? <Check size={18} /> : result && selected ? <X size={18} /> : q.optionLabels?.[o.id] ?? o.id}
            </span>
            <span>{o.text}</span>
          </div>;
        })}</div>}
    </section>
  </div>;
}
