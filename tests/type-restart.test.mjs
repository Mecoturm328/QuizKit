import test from 'node:test';
import assert from 'node:assert/strict';
import { restartQuestionType, practiceSummary } from '../src/practice-utils.mjs';
test('按题型重做只清空所选类型的本轮作答，其他题型草稿与结果保留', () => {
  const questions = [{
    id: 's1',
    type: 'single'
  }, {
    id: 'b1',
    type: 'blank',
    blankCount: 2
  }, {
    id: 's2',
    type: 'single'
  }, {
    id: 'd1',
    type: 'drawing'
  }];
  const records = {
    s1: {
      answer: 'A',
      attemptId: 'old1',
      result: {
        correct: true
      },
      analysis: {
        text: '旧解析'
      }
    },
    b1: {
      answer: ['甲', '乙'],
      result: {
        correct: false
      }
    },
    s2: {
      answer: 'B',
      attemptId: 'old2',
      result: null
    },
    d1: {
      answer: '已画图',
      reference: {
        explanation: '参考图'
      }
    }
  };
  const before = structuredClone(records);
  let count = 0;
  const reset = restartQuestionType(questions, records, 'single', () => `new${++count}`);
  assert.deepEqual(reset.questionIds, ['s1', 's2']);
  assert.equal(reset.firstIndex, 0);
  assert.deepEqual(records, before, '不得改写原本的记录');
  assert.equal(reset.records.b1, records.b1);
  assert.equal(reset.records.d1, records.d1);
  for (const id of reset.questionIds) {
    assert.equal(reset.records[id].answer, null);
    assert.equal(reset.records[id].result, null);
    assert.equal(reset.records[id].analysis, null);
    assert.match(reset.records[id].attemptId, /^new/);
  }
  assert.equal(practiceSummary(questions, reset.records).answered, 1);
});
test('主观题重做收起参考答案，并重置多空题初始值；空类型不改变其他记录', () => {
  const questions = [{
    id: 'd',
    type: 'drawing'
  }, {
    id: 'b',
    type: 'blank',
    blankCount: 2
  }];
  const records = {
    d: {
      answer: '草稿',
      reference: {
        explanation: '答案'
      },
      result: {
        correct: true
      }
    },
    b: {
      answer: ['甲', '乙'],
      result: {
        correct: true
      }
    }
  };
  const subjective = restartQuestionType(questions, records, 'drawing', () => 'fresh');
  assert.equal(subjective.records.d.answer, '');
  assert.equal(subjective.records.d.reference, undefined);
  assert.equal(subjective.records.d.result, null);
  const blank = restartQuestionType(questions, records, 'blank', () => 'fresh');
  assert.equal(blank.firstIndex, 1);
  assert.deepEqual(blank.records.b.answer, ['', '']);
  const missing = restartQuestionType(questions, records, 'multiple');
  assert.equal(missing.firstIndex, -1);
  assert.deepEqual(missing.questionIds, []);
  assert.deepEqual(missing.records, records);
});
test('错题复习「全部重新作答」：type 为 null 时清空每一道题', () => {
  const questions = [{
    id: 's',
    type: 'single'
  }, {
    id: 'b',
    type: 'blank',
    blankCount: 2
  }];
  const records = {
    s: {
      answer: 'A',
      attemptId: 'old1',
      result: {
        correct: false
      }
    },
    b: {
      answer: ['甲', '乙'],
      attemptId: 'old2',
      result: {
        correct: true
      }
    }
  };
  const reset = restartQuestionType(questions, records, null, () => 'fresh');
  assert.deepEqual(reset.questionIds, ['s', 'b']);
  assert.equal(reset.firstIndex, 0);
  assert.equal(reset.records.s.result, null);
  assert.equal(reset.records.s.attemptId, 'fresh');
  assert.deepEqual(reset.records.b.answer, ['', '']);
  assert.equal(reset.records.b.result, null);
});
test('错题复习单题重答：等接口时先停住自动下一题，回来时题目换了就不动页面', async () => {
  const {
    readFileSync
  } = await import('node:fs');
  const source = readFileSync(new URL('../src/Practice.jsx', import.meta.url), 'utf8');
  const retry = source.slice(source.indexOf('async function retryQuestion()'), source.indexOf('async function revealReference()'));
  const wait = retry.indexOf("await api('/wrong/restart'");
  assert.ok(wait > 0, '错题复习的重答要先记下重置点');
  assert.ok(retry.lastIndexOf('setHoldAuto(true)', wait) > 0, '刚答对时 0.8 秒的自动下一题计时器不看 busy');
  assert.match(retry.slice(wait), /if \(shownQuestion\.current !== id\) return;/);
  assert.match(retry.slice(0, wait), /const id = q\.id;/);
  assert.match(retry, /questionIds: \[id\]/);
});
