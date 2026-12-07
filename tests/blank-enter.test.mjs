import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { blankEnterAction, blankEnterHint } from '../src/practice-utils.mjs';
test('填空题回车：还有空没填就跳到下一个没填的空，都填好了就提交', () => {
  assert.deepEqual(blankEnterAction(['甲'], 0), {
    submit: true
  });
  assert.deepEqual(blankEnterAction([''], 0), {
    focus: 0
  });
  assert.deepEqual(blankEnterAction(['  '], 0), {
    focus: 0
  }, '只有空格不算填了');
  assert.deepEqual(blankEnterAction(['甲', '', ''], 0), {
    focus: 1
  });
  assert.deepEqual(blankEnterAction(['甲', '乙', ''], 0), {
    focus: 2
  }, '跳过已经填好的空');
  assert.deepEqual(blankEnterAction(['', '乙', '丙'], 2), {
    focus: 0
  }, '后面都填了就回到前面没填的空');
  assert.deepEqual(blankEnterAction(['', '乙'], 0), {
    focus: 0
  }, '只有当前这个空没填：留在原地');
  assert.deepEqual(blankEnterAction(['甲', '乙', '丙'], 1), {
    submit: true
  });
});
test('填空框的手机回车键文字：别的空还没填是「下一项」，否则是「完成」', () => {
  assert.equal(blankEnterHint(['', ''], 0), 'next');
  assert.equal(blankEnterHint(['甲', ''], 0), 'next');
  assert.equal(blankEnterHint(['', '乙'], 0), 'done');
  assert.equal(blankEnterHint(['甲'], 0), 'done');
});
test('填空框自己处理回车：先挡掉输入法选字和组合键，再阻止默认行为，避免页面快捷键再提交一次', () => {
  const source = readFileSync(new URL('../src/Practice.jsx', import.meta.url), 'utf8');
  const field = source.slice(source.indexOf("q.type === 'blank' && <div className=\"blank-fields\">"));
  const handler = field.slice(field.indexOf('onKeyDown'), field.indexOf('</label>'));
  assert.match(handler, /isComposing/);
  assert.match(handler, /keyCode === 229/);
  assert.match(handler, /e\.ctrlKey \|\| e\.metaKey/);
  assert.ok(handler.indexOf('preventDefault') > handler.indexOf('isComposing'));
  assert.match(handler, /blankEnterAction\(answer, i\)/);
  assert.match(field.slice(0, field.indexOf('</label>')), /enterKeyHint=\{blankEnterHint\(answer, i\)\}/);
});
