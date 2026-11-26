import React, { useEffect, useState } from 'react';
import { Check, Loader2 } from 'lucide-react';
import { api } from './api';
import ReferenceContent from './ReferenceContent';
import { isSubjective } from '../server/questions.mjs';

// Keyed by question/revision by the caller; never writes practice records or drafts.
export default function StudyAnswer({
  question: q,
  shuffleOptions
}) {
  const [data, setData] = useState(null),
    [error, setError] = useState(''),
    [retry, setRetry] = useState(0);
  useEffect(() => {
    let live = true;
    setData(null);
    setError('');
    api('/questions/' + q.id + '/study', {
      method: 'POST',
      body: {
        revision: q.revision
      }
    }).then(value => {
      if (live) setData(value);
    }).catch(e => {
      if (live) setError(e.message);
    });
    return () => {
      live = false;
    };
  }, [q.id, q.revision, retry]);
  if (error) return <div className="study-answer-error" role="alert">
    <p>{error}</p>
    <button className="secondary" onClick={() => setRetry(n => n + 1)}>重新加载答案</button>
  </div>;
  if (!data) return <div className="loading" role="status"><Loader2 className="spin" size={20} />正在加载答案与解析…</div>;
  const option = id => `${q.optionLabels[id] || id}. ${q.options.find(o => o.id === id)?.text || id}`;
  return <section className="study-answer" aria-label="背题答案与解析">
  {!isSubjective(q.type) && <><h3>正确答案</h3>
   {['single', 'multiple', 'boolean'].includes(q.type) && <div className="study-options">{q.options.map(o => {
          const correct = Array.isArray(data.answer) ? data.answer.includes(o.id) : data.answer === o.id;
          return <div key={o.id} className={'study-option ' + (correct ? 'correct' : '')}>
            <span>{option(o.id)}</span>
            {correct && <strong><Check size={16} />正确</strong>}
          </div>;
        })}</div>}
   {q.type === 'blank' && <ol className="study-answer-list">
     {data.answer.map((a, i) => <li key={i}>第 {i + 1} 空：{a.split('|').join(' / ')}</li>)}
   </ol>}
   {q.type === 'order' && <ol className="study-answer-list">
     {data.answer.map(id => <li key={id}>{option(id)}</li>)}
   </ol>}
   {q.type === 'match' && <ul className="study-answer-list">
     {Object.entries(data.answer).map(([left, right]) => <li key={left}>{option(left)} → {q.right.find(o => o.id === right)?.text || right}</li>)}
   </ul>}
  </>}
  <ReferenceContent reference={data} />
  {!data.explanation && <p className="muted-text">本题暂无解析。</p>}
  {shuffleOptions && ['single', 'multiple', 'boolean'].includes(q.type) && <p className="study-option-key">正确答案已对应当前选项顺序。解析中的字母沿用原题：{q.options.map(o => `${q.optionLabels[o.id]}（原 ${o.id}）`).join('、')}。</p>}
 </section>;
}
