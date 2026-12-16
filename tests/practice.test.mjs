import test from 'node:test';
import assert from 'node:assert/strict';
import { shuffled, prepareQuestion, initialAnswer, shouldSubmitOnSelect, practiceSummary, analysisRequest, quoteRequest, removedNotice, autoNextApplies, canRetryQuestion } from '../src/practice-utils.mjs';
import { grade } from '../server/questions.mjs';
import { seedBanks } from '../server/seed.mjs';
test('随机排列不修改原数据，不丢失或重复项目', () => {
  const source = ['A', 'B', 'C', 'D'];
  const result = shuffled(source, () => 0);
  assert.deepEqual(source, ['A', 'B', 'C', 'D']);
  assert.deepEqual(result, ['B', 'C', 'D', 'A']);
  assert.deepEqual([...result].sort(), source);
});
test('选项重新标注后仍用稳定 ID 判分', () => {
  const original = {
    ...seedBanks[0].questions[0],
    right: []
  };
  const q = prepareQuestion(original, true, () => 0);
  assert.equal(q.optionLabels.A, 'D');
  assert.equal(q.options[3].text, 'DISTINCT');
  assert.equal(grade(original, q.options[3].id), true);
  assert.equal(original.options[0].id, 'A');
});
test('关闭乱序保留原顺序；各题型初始答案互不共享', () => {
  const source = {
    ...seedBanks[0].questions[1],
    right: []
  };
  const q = prepareQuestion(source, false);
  assert.deepEqual(q.options, source.options);
  const a = initialAnswer(q);
  a.push('A');
  assert.deepEqual(initialAnswer(q), []);
  assert.deepEqual(initialAnswer({
    type: 'blank',
    blankCount: 2
  }), ['', '']);
});
test('连线右侧与排序初始顺序按配置打乱，正确映射不变', () => {
  const match = seedBanks[0].questions[5];
  const prepared = prepareQuestion(match, true, () => 0);
  assert.notDeepEqual(prepared.right, match.right);
  assert.equal(grade(match, match.answer), true);
  const order = {
    ...seedBanks[0].questions[4],
    right: []
  };
  const shuffledOrder = prepareQuestion(order, true, () => 0);
  assert.deepEqual(initialAnswer(shuffledOrder), shuffledOrder.options.map(o => o.id));
  assert.equal(grade(order, order.answer), true);
});
test('关闭确认只让单选和是非题直接提交，旧设置保留手动确认', () => {
  for (const type of ['single', 'boolean', 'multiple', 'blank', 'order', 'match']) {
    assert.equal(shouldSubmitOnSelect(type), false);
    assert.equal(shouldSubmitOnSelect(type, true), false);
    assert.equal(shouldSubmitOnSelect(type, false), ['single', 'boolean'].includes(type));
  }
});
test('练习统计按题目最近结果计数，未作答不计入正确率与错误率', () => {
  const questions = [{
    id: 'a'
  }, {
    id: 'b'
  }, {
    id: 'c'
  }, {
    id: 'd'
  }];
  assert.deepEqual(practiceSummary(questions, {}), {
    total: 4,
    answered: 0,
    correct: 0,
    wrong: 0,
    unanswered: 4,
    correctRate: null,
    wrongRate: null
  });
  const records = {
    a: {
      result: {
        correct: true
      }
    },
    b: {
      result: {
        correct: false
      }
    },
    c: {
      result: {
        correct: true
      }
    },
    deleted: {
      result: {
        correct: true
      }
    }
  };
  assert.deepEqual(practiceSummary(questions, records), {
    total: 4,
    answered: 3,
    correct: 2,
    wrong: 1,
    unanswered: 1,
    correctRate: 66.7,
    wrongRate: 33.3
  });
  records.b.result.correct = true;
  assert.equal(practiceSummary(questions, records).correct, 3);
  assert.equal(practiceSummary(questions, records).wrongRate, 0);
  assert.equal(practiceSummary([], records).correctRate, null);
});
test('「发送题目并解析」：带上题号、我的作答与对错，乱序时附字母对照', () => {
  const q = {
    type: 'single',
    options: [{
      id: 'A',
      text: '甲'
    }, {
      id: 'B',
      text: '乙'
    }, {
      id: 'C',
      text: '丙'
    }],
    optionLabels: {
      A: 'B',
      B: 'C',
      C: 'A'
    }
  };
  const message = analysisRequest(q, {
    number: 3,
    result: {
      correct: false
    },
    answerText: 'A. 丙',
    shuffleOptions: true
  });
  assert.match(message, /第 3 题/);
  assert.match(message, /每个选项为什么对或错/);
  assert.match(message, /^请用最简单易懂的话解析这道题/);
  assert.match(message, /先一句话说答案和关键原因/);
  assert.match(message, /我的作答是 A\. 丙，答错了。/);
  assert.match(message, /A=原C/, '学生屏幕上的 A 对应原题的 C');
  assert.match(message, /讲解时请用我这里的字母/);
});
test('「发送题目并解析」：没乱序不加对照；没作答不编造作答；主观题问答案要点', () => {
  const q = {
    type: 'single',
    options: [{
      id: 'A',
      text: '甲'
    }, {
      id: 'B',
      text: '乙'
    }],
    optionLabels: {
      A: 'A',
      B: 'B'
    }
  };
  assert.doesNotMatch(analysisRequest(q, {
    number: 1,
    result: {
      correct: true
    },
    answerText: 'A. 甲',
    shuffleOptions: true
  }), /原题不同/, '字母没变就不必对照');
  assert.doesNotMatch(analysisRequest(q, {
    number: 1,
    result: null,
    answerText: '',
    shuffleOptions: false
  }), /我的作答/);
  const essay = analysisRequest({
    type: 'short'
  }, {
    number: 2,
    result: {
      correct: true
    },
    answerText: '很长的作答',
    shuffleOptions: true
  });
  assert.match(essay, /答案要点/);
  assert.match(essay, /结合我的作答/, '其他题型请 AI 对照服务端附上的作答讲解');
  assert.doesNotMatch(essay, /很长的作答|对照/, '作答本身不贴进消息');
});
test('quoteRequest：只引用题号和题干开头，跳过代码和【图N】，不带答案', () => {
  const fence = '```';
  const q = {
    type: 'single',
    prompt: `【图1】下列代码的运行结果是：\n${fence}java\nclass A {}\n${fence}`,
    answer: 'A',
    explanation: '秘密解析'
  };
  const quote = quoteRequest(q, {
    number: 93
  });
  assert.equal(quote.label, '第 93 题 · 下列代码的运行结果是');
  assert.equal(quote.prefix, '关于第 93 题（下列代码的运行结果是）：');
  assert.doesNotMatch(quote.prefix + quote.label, /class A|秘密|【图/);
  const long = quoteRequest({
    prompt: '甲'.repeat(60)
  }, {
    number: 1
  });
  assert.equal([...long.label.split(' · ')[1]].length, 37, '过长截断并加省略号');
  assert.ok(long.prefix.endsWith('…）：'));
  assert.equal(quoteRequest({
    prompt: `${fence}java\nint x;\n${fence}`
  }, {
    number: 2
  }).prefix, '关于第 2 题：', '题干只有代码时只写题号');
});
test('连续答对达到目标：错题集包含收藏题目且这题已收藏时，不说「移出错题集」', () => {
  assert.equal(removedNotice(false, false), '已达到连续答对目标，自动移出错题集。');
  assert.equal(removedNotice(true, false), '已达到连续答对目标，自动移出错题集。');
  assert.equal(removedNotice(false, true), '已达到连续答对目标，自动移出错题集。');
  assert.match(removedNotice(true, true), /仍留在错题集里/);
  assert.doesNotMatch(removedNotice(true, true), /移出错题集/);
});
test('答对自动下一题：按题库练习、随机测验和错题复习都生效；收藏复习、背题和主观题不跳', () => {
  const base = {
    enabled: true,
    memorizing: false,
    subjective: false
  };
  assert.equal(autoNextApplies({
    ...base,
    mode: 'all'
  }), true);
  assert.equal(autoNextApplies({
    ...base,
    mode: 'wrong'
  }), true, '错题集复习也自动下一题');
  assert.equal(autoNextApplies({
    ...base,
    mode: 'bookmarked'
  }), false);
  assert.equal(autoNextApplies({
    ...base,
    mode: 'wrong',
    enabled: false
  }), false, '跟随题库的开关');
  assert.equal(autoNextApplies({
    ...base,
    mode: 'wrong',
    memorizing: true
  }), false);
  assert.equal(autoNextApplies({
    ...base,
    mode: 'wrong',
    subjective: true
  }), false);
});
test('单题重新作答：按题库练习和错题复习可以，随机测验和收藏复习不行', () => {
  assert.equal(canRetryQuestion({
    mode: 'all',
    random: false,
    resumeBank: 'bank-1'
  }), true);
  assert.equal(canRetryQuestion({
    mode: 'wrong',
    random: undefined,
    resumeBank: false
  }), true, '错题集里可以重答');
  assert.equal(canRetryQuestion({
    mode: 'all',
    random: true,
    resumeBank: false
  }), false, '随机测验是一次性的成绩');
  assert.equal(canRetryQuestion({
    mode: 'bookmarked',
    random: undefined,
    resumeBank: false
  }), false);
});
