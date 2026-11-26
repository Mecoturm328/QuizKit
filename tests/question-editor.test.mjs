import test from 'node:test';
import assert from 'node:assert/strict';
import { questionSchema } from '../server/questions.mjs';
import { newQuestion, addOption, removeOption, moveAnswer, connectAnswer } from '../src/question-editor.mjs';
test('连线编辑交换答案、添加及删除后仍是一一对应', () => {
  let q = addOption(newQuestion('match'));
  q = connectAnswer(q, 'A', 'R2');
  assert.deepEqual(q.answer, {
    A: 'R2',
    B: 'R1',
    C: 'R3'
  });
  q = removeOption(q, 'B');
  assert.deepEqual(q.answer, {
    A: 'R2',
    C: 'R3'
  });
  assert.deepEqual(q.right.map(o => o.id), ['R2', 'R3']);
  q = addOption(q);
  assert.equal(new Set(q.options.map(o => o.id)).size, 3);
  q.prompt = '连线';
  q.options.forEach(o => o.text = o.id);
  q.right.forEach(o => o.text = o.id);
  assert(questionSchema.safeParse(q).success);
});
test('排序编辑只调整答案顺序，删除选项同步移出答案', () => {
  let q = addOption(newQuestion('order'));
  q = moveAnswer(q, 0, 1);
  assert.deepEqual(q.answer, ['B', 'A', 'C']);
  assert.deepEqual(q.options.map(o => o.id), ['A', 'B', 'C']);
  q = removeOption(q, 'A');
  assert.deepEqual(q.answer, ['B', 'C']);
});
test('删除选择题选项不会留下无效答案', () => {
  let q = addOption(newQuestion());
  q = removeOption(q, 'A');
  assert.equal(q.answer, 'B');
  q = {
    ...addOption(newQuestion('multiple')),
    answer: ['A', 'C']
  };
  q = removeOption(q, 'C');
  assert.deepEqual(q.answer, ['A']);
});
