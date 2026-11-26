import { isSubjective, types } from '../server/questions.mjs';
import { newAttemptId as createAttemptId } from './uuid.mjs';
// Fisher–Yates: shuffle a copy while preserving each option's stable answer ID.
export function shuffled(items, random = Math.random) {
  const result = [...items];
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}
export function prepareQuestion(question, shuffleOptions, random = Math.random) {
  const options = shuffleOptions ? shuffled(question.options, random) : [...question.options];
  const right = shuffleOptions && question.type === 'match' ? shuffled(question.right, random) : [...question.right];
  return {
    ...question,
    options,
    right,
    optionLabels: Object.fromEntries(options.map((o, i) => [o.id, String.fromCharCode(65 + i)]))
  };
}
export function initialAnswer(q) {
  return isSubjective(q.type) ? '' : q.type === 'order' ? q.options.map(o => o.id) : q.type === 'blank' ? Array(q.blankCount || 1).fill('') : q.type === 'multiple' ? [] : q.type === 'match' ? {} : null;
}

// Existing accounts keep manual confirmation unless explicitly disabled.
export function shouldSubmitOnSelect(type, confirmBeforeSubmit = true) {
  return confirmBeforeSubmit === false && (type === 'single' || type === 'boolean');
}
export function practiceSummary(questions, records) {
  let correct = 0,
    wrong = 0;
  for (const q of questions || []) {
    const result = records[q.id]?.result;
    if (result?.correct === true) correct++; else if (result?.correct === false) wrong++;
  }
  const total = questions?.length || 0,
    answered = correct + wrong;
  const correctRate = answered ? Math.round(correct / answered * 1000) / 10 : null;
  return {
    total,
    answered,
    correct,
    wrong,
    unanswered: total - answered,
    correctRate,
    wrongRate: answered ? Math.round((100 - correctRate) * 10) / 10 : null
  };
}
export function questionGroups(questions, records) {
  const grouped = new Map();
  (questions || []).forEach((question, index) => {
    if (!grouped.has(question.type)) grouped.set(question.type, []);
    grouped.get(question.type).push({
      question,
      index
    });
  });
  return [...types, ...[...grouped.keys()].filter(type => !types.includes(type))].filter(type => grouped.has(type)).map(type => {
    const items = grouped.get(type);
    return {
      type,
      items,
      ...practiceSummary(items.map(item => item.question), records)
    };
  });
}

// Start a new attempt for one type; keep every other type's draft and result.
export function restartQuestionType(questions, records, type, newAttemptId = createAttemptId) {
  const nextRecords = {
      ...records
    },
    questionIds = [];
  let firstIndex = -1;
  for (const [index, question] of questions.entries()) {
    if (question.type !== type) continue;
    if (firstIndex < 0) firstIndex = index;
    questionIds.push(question.id);
    nextRecords[question.id] = {
      answer: initialAnswer(question),
      attemptId: newAttemptId(),
      result: null,
      analysis: null
    };
  }
  return {
    records: nextRecords,
    questionIds,
    firstIndex
  };
}
