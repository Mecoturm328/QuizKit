import test from 'node:test';
import assert from 'node:assert/strict';
import { questionSchema, grade, nextProgress, publicQuestion, importSchema } from '../server/questions.mjs';
import { seedBanks } from '../server/seed.mjs';
for (const bank of seedBanks) test('校验题库：' + bank.name, () => {
  importSchema.parse(bank);
});
const qs = seedBanks[0].questions;
test('单选和判断严格匹配合法答案', () => {
  assert.equal(grade(qs[0], 'A'), true);
  assert.equal(grade(qs[0], ['A']), false);
  assert.equal(grade(qs[2], 'B'), false);
});
test('多选忽略顺序，但不允许漏选、多选或重复', () => {
  assert.equal(grade(qs[1], ['D', 'B', 'A']), true);
  for (const a of [['A', 'B'], ['A', 'B', 'C', 'D'], ['A', 'A', 'D']]) assert.equal(grade(qs[1], a), false);
});
test('填空按位置判分，归一化大小写、全角和首尾空格，支持别名', () => {
  assert.equal(grade(qs[3], [' select ', 'ＤＥＬＥＴＥ']), true);
  assert.equal(grade(qs[3], ['DELETE', 'SELECT']), false);
  assert.equal(grade({
    ...qs[3],
    answer: ['postgres|postgresql']
  }, ['PostgreSQL']), true);
});
test('排序必须包含所有项且顺序一致', () => {
  assert.equal(grade(qs[4], ['C', 'A', 'B']), true);
  assert.equal(grade(qs[4], ['C', 'B', 'A']), false);
});
test('连线完整映射且不允许多余字段', () => {
  assert.equal(grade(qs[5], {
    A: 'C',
    B: 'A',
    C: 'B'
  }), true);
  assert.equal(grade(qs[5], {
    A: 'C',
    B: 'A'
  }), false);
  assert.equal(grade(qs[5], {
    ...qs[5].answer,
    D: 'A'
  }), false);
});
test('连续答对阈值与错题重置', () => {
  let p = nextProgress(null, false, 3);
  assert.deepEqual(p, {
    wrong: true,
    streak: 0
  });
  p = nextProgress(p, true, 3);
  assert.equal(p.wrong, true);
  p = nextProgress(p, false, 3);
  assert.equal(p.streak, 0);
  for (let i = 0; i < 3; i++) p = nextProgress(p, true, 3);
  assert.equal(p.wrong, false);
  assert.equal(nextProgress({
    wrong: true,
    streak: 30
  }, true, 0).wrong, true);
});
test('未提交题目不会泄漏答案与解析', () => {
  const q = publicQuestion({
    id: 'q',
    bank_id: 'b',
    body: qs[0]
  });
  assert.equal('answer' in q, false);
  assert.equal('explanation' in q, false);
});
test('拒绝重复选项、无效答案和非法连线题', () => {
  assert.throws(() => questionSchema.parse({
    ...qs[0],
    answer: 'F'
  }));
  assert.throws(() => questionSchema.parse({
    ...qs[1],
    answer: ['A', 'A']
  }));
  assert.throws(() => questionSchema.parse({
    ...qs[5],
    answer: {
      A: 'A',
      B: 'A',
      C: 'B'
    }
  }));
});
