import { isSubjective } from '../server/questions.mjs';
export function newQuestion(type = 'single') {
  const options = type === 'blank' || isSubjective(type) ? [] : [{
    id: 'A',
    text: type === 'boolean' ? '正确' : ''
  }, {
    id: 'B',
    text: type === 'boolean' ? '错误' : ''
  }];
  const right = type === 'match' ? [{
    id: 'R1',
    text: ''
  }, {
    id: 'R2',
    text: ''
  }] : [];
  const answer = isSubjective(type) ? null : type === 'blank' ? [''] : type === 'multiple' ? [] : type === 'order' ? ['A', 'B'] : type === 'match' ? {
    A: 'R1',
    B: 'R2'
  } : 'A';
  return {
    type,
    prompt: '',
    promptImages: [],
    options,
    right,
    answer,
    referenceImages: [],
    explanation: '',
    tag: '未分类',
    difficulty: '适中'
  };
}
function nextId(items, prefix = '') {
  for (let i = 0;; i++) {
    const id = prefix ? prefix + (i + 1) : String.fromCharCode(65 + i);
    if (!items.some(o => o.id === id)) return id;
  }
}
export function addOption(q) {
  if (q.options.length >= 20) return q;
  const id = nextId(q.options),
    options = [...q.options, {
      id,
      text: ''
    }];
  if (q.type === 'order') return {
    ...q,
    options,
    answer: [...q.answer, id]
  };
  if (q.type === 'match') {
    const rid = nextId(q.right, 'R');
    return {
      ...q,
      options,
      right: [...q.right, {
        id: rid,
        text: ''
      }],
      answer: {
        ...q.answer,
        [id]: rid
      }
    };
  }
  return {
    ...q,
    options
  };
}
export function removeOption(q, id) {
  if (q.options.length <= 2) return q;
  const options = q.options.filter(o => o.id !== id);
  if (q.type === 'match') return {
    ...q,
    options,
    right: q.right.filter(o => o.id !== q.answer[id]),
    answer: Object.fromEntries(Object.entries(q.answer).filter(([key]) => key !== id))
  };
  return {
    ...q,
    options,
    answer: Array.isArray(q.answer) ? q.answer.filter(a => a !== id) : q.answer === id ? options[0].id : q.answer
  };
}
export function moveAnswer(q, index, step) {
  const answer = [...q.answer],
    to = index + step;
  if (to < 0 || to >= answer.length) return q;
  [answer[index], answer[to]] = [answer[to], answer[index]];
  return {
    ...q,
    answer
  };
}
export function connectAnswer(q, left, right) {
  const answer = {
      ...q.answer
    },
    other = Object.keys(answer).find(id => answer[id] === right);
  if (other && other !== left) answer[other] = answer[left];
  answer[left] = right;
  return {
    ...q,
    answer
  };
}
export function answerText(q) {
  if (isSubjective(q.type)) return '对照解析中的参考答案自行评价';
  const option = id => q.options.find(o => o.id === id)?.text || id;
  if (q.type === 'blank') return q.answer.map((a, i) => `第 ${i + 1} 空：${a.split('|').join(' / ')}`).join('；');
  if (q.type === 'match') return Object.entries(q.answer).map(([l, r]) => `${option(l)} → ${q.right.find(o => o.id === r)?.text || r}`).join('；');
  if (q.type === 'order') return q.answer.map(option).join(' → ');
  return (Array.isArray(q.answer) ? q.answer : [q.answer]).map(option).join('；');
}
