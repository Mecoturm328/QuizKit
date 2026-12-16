import { isSubjective, types } from '../server/questions.mjs';
import { splitFences } from '../server/rich-text.mjs';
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
// type null: every question (错题复习的「全部重新作答」).
export function restartQuestionType(questions, records, type, newAttemptId = createAttemptId) {
  const nextRecords = {
      ...records
    },
    questionIds = [];
  let firstIndex = -1;
  for (const [index, question] of questions.entries()) {
    if (type !== null && question.type !== type) continue;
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

// The message 「发送题目并解析」 sends on the student's behalf. The server already
// puts the question and its answer in the AI's context; this adds what it
// cannot see: which question number this is for the student, what they chose
// and whether it was right, and — when options were shuffled — how the letters
// on their screen map to the original ones, so the explanation uses theirs.
export function analysisRequest(q, {
  number,
  result,
  answerText,
  shuffleOptions
}) {
  const objective = ['single', 'multiple', 'boolean'].includes(q.type);
  const lines = [`请用最简单易懂的话解析这道题（第 ${number} 题）：先一句话说答案和关键原因，再${objective ? '用一句话说每个选项为什么对或错' : '简要列出答案要点'}，最后一句提醒最容易错的地方。`];
  if (result && objective && answerText) lines.push(`我的作答是 ${answerText}，${result.correct ? '答对了' : '答错了'}。`);
  // 其他题型的作答可能很长：不贴进消息，服务端按 questionId 附上（ai-tools.mjs 的 attemptDetail）。
  else if (result && !objective) lines.push('请结合我的作答，指出遗漏或错误的地方。');
  if (shuffleOptions && objective && q.options?.some(o => q.optionLabels?.[o.id] && q.optionLabels[o.id] !== o.id)) {
    lines.push(`我这里的选项顺序和原题不同（${q.options.map(o => `${q.optionLabels[o.id]}=原${o.id}`).join('、')}），讲解时请用我这里的字母。`);
  }
  return lines.join('\n');
}

// 「引用当前题目」：输入框上方显示一枚引用标签，发送时在问题前加上这道题的出处。
// 只放题号和题干开头，不带答案；完整题目（含标准答案）由服务端按 questionId 附上。
// 题干开头取代码块之外的第一段文字，去掉【图N】标记，压成一行，过长截断。
export function quoteRequest(q, {
  number,
  limit = 36
}) {
  const first = splitFences(q?.prompt ?? '', {
    strict: true
  }).filter(segment => !('code' in segment)).map(segment => segment.text.replace(/【图\d+】/g, ' ').replace(/\s+/g, ' ').trim()).find(Boolean) ?? '';
  const excerpt = [...first].length > limit ? [...first].slice(0, limit).join('') + '…' : first.replace(/[：:。，,；;、]+$/u, '');
  const label = excerpt ? `第 ${number} 题 · ${excerpt}` : `第 ${number} 题`;
  return {
    label,
    prefix: excerpt ? `关于第 ${number} 题（${excerpt}）：` : `关于第 ${number} 题：`
  };
}

/**
 * 连续答对达到目标时的提示。错题集设成包含收藏题目时，收藏过的题不再算错题，但还留在
 * 错题集里，不能说「移出错题集」。
 */
export function removedNotice(bookmarked, includeBookmarked) {
  return bookmarked && includeBookmarked ? '已达到连续答对目标，不再算错题；因为已收藏，仍留在错题集里。' : '已达到连续答对目标，自动移出错题集。';
}

/**
 * 「答对自动下一题」（题库的设置）在哪些练习里生效：按题库练习、随机测验和错题复习。
 * 收藏复习、背题模式和主观题照旧不自动跳。
 */
export function autoNextApplies({
  enabled,
  mode,
  memorizing,
  subjective
}) {
  return Boolean(enabled) && (mode === 'all' || mode === 'wrong') && !memorizing && !subjective;
}

/**
 * 「重新作答」这一题：按题库练习（作答记录在服务端恢复）和错题复习可以；随机测验不行，
 * 那是一次性的测验成绩。重答只在页面上换一个新的作答编号，新作答照常计分、计入连续答对。
 */
// 手机底栏中间按钮的 key：同一道题里换状态（提交后变成「AI 解析」、进入背题）才换 key，
// 让它重新展开一次；切到别的题时 key 不变，按钮直接换内容，底栏不跟着动。state 是组件里
// 一个 ref 的值，会被更新；同样的输入重复调用返回同样的 key。
export function barAnimationKey(state, questionId, mode) {
  if (state.questionId === questionId && state.mode !== mode) state.key++;
  state.questionId = questionId;
  state.mode = mode;
  return state.key;
}
// 填空题输入框里按回车：还有空没填就跳到下一个没填的空（从当前这个往后找，找不到再从头），
// 都填好了就提交。返回 { submit: true } 或 { focus: 下标 }。
export function blankEnterAction(values, index) {
  const empty = i => !String(values[i] ?? '').trim();
  for (let step = 1; step < values.length; step++) {
    const i = (index + step) % values.length;
    if (empty(i)) return {
      focus: i
    };
  }
  return empty(index) ? {
    focus: index
  } : {
    submit: true
  };
}
// 填空框在手机键盘上的回车键文字：还有别的空没填显示「下一项」，否则显示「完成」（回车提交）。
export const blankEnterHint = (values, index) => values.some((v, i) => i !== index && !String(v ?? '').trim()) ? 'next' : 'done';
export function canRetryQuestion({
  mode,
  random,
  resumeBank
}) {
  return Boolean(resumeBank) || mode === 'wrong' && !random;
}
