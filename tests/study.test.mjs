import test from 'node:test';
import assert from 'node:assert/strict';
import { questionGroups, practiceSummary } from '../src/practice-utils.mjs';
import { types } from '../server/questions.mjs';
test('混合与随机题目按题型分组，保留原始跳题索引，不重复或漏题', () => {
  const questions = [{
    id: 'a',
    type: 'short'
  }, {
    id: 'b',
    type: 'single'
  }, {
    id: 'c',
    type: 'short'
  }, {
    id: 'd',
    type: 'drawing'
  }, {
    id: 'e',
    type: 'single'
  }];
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
    d: {
      reference: {
        explanation: '已查看但未自评'
      }
    },
    removed: {
      result: {
        correct: true
      }
    }
  };
  const groups = questionGroups(questions, records);
  assert.deepEqual(groups.map(g => g.type), ['single', 'short', 'drawing']);
  assert.deepEqual(groups.map(g => g.items.map(i => i.index)), [[1, 4], [0, 2], [3]]);
  assert.equal(groups.reduce((sum, g) => sum + g.total, 0), 5);
  assert.equal(groups.reduce((sum, g) => sum + g.answered, 0), practiceSummary(questions, records).answered);
  assert.equal(groups[0].wrong, 1);
  assert.equal(groups[1].correct, 1);
  assert.equal(groups[2].unanswered, 1);
  for (const group of groups) for (const item of group.items) assert.equal(questions[item.index], item.question);
});
test('九种题型均有独立分组，只显示本轮存在的题型，空列表可用', () => {
  assert.deepEqual(questionGroups(null, {}), []);
  const questions = [...types].reverse().map((type, i) => ({
    id: String(i),
    type
  }));
  assert.deepEqual(questionGroups(questions, {}).map(g => g.type), types);
  assert(questionGroups(questions, {}).every(g => g.total === 1 && g.answered === 0));
});
