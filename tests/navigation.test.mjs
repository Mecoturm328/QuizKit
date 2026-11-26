import test from 'node:test';
import assert from 'node:assert/strict';
import { practiceKeyboardAction, practiceSwipeAction } from '../src/navigation-utils.mjs';
test('电脑回车提交和左右切题遵守可提交状态与首尾边界', () => {
  const base = {
    canSubmit: true,
    canPrevious: true,
    canNext: true
  };
  assert.equal(practiceKeyboardAction({
    ...base,
    key: 'Enter'
  }), 'submit');
  assert.equal(practiceKeyboardAction({
    ...base,
    key: 'ArrowLeft'
  }), 'previous');
  assert.equal(practiceKeyboardAction({
    ...base,
    key: 'ArrowRight'
  }), 'next');
  assert.equal(practiceKeyboardAction({
    key: 'ArrowLeft',
    canPrevious: false
  }), null);
  assert.equal(practiceKeyboardAction({
    key: 'ArrowRight',
    canNext: false
  }), null);
  assert.equal(practiceKeyboardAction({
    key: 'Enter',
    canSubmit: false
  }), null);
});
test('输入法、按键长按、弹窗和组合快捷键不会误提交或切题', () => {
  for (const guard of [{
    enabled: false
  }, {
    isMobile: true
  }, {
    modalOpen: true
  }, {
    repeat: true
  }, {
    isComposing: true
  }, {
    keyCode: 229
  }, {
    defaultPrevented: true
  }, {
    altKey: true
  }, {
    ctrlKey: true
  }, {
    metaKey: true
  }, {
    shiftKey: true
  }]) {
    for (const key of ['Enter', 'ArrowLeft', 'ArrowRight']) assert.equal(practiceKeyboardAction({
      key,
      canSubmit: true,
      canPrevious: true,
      canNext: true,
      ...guard
    }), null);
  }
});
test('编辑文本保留方向键，填空回车可提交，按钮不重复激活', () => {
  for (const targetKind of ['editable', 'widget', 'outside-control']) {
    for (const key of ['Enter', 'ArrowLeft', 'ArrowRight']) assert.equal(practiceKeyboardAction({
      key,
      targetKind,
      canSubmit: true,
      canPrevious: true,
      canNext: true
    }), null);
  }
  assert.equal(practiceKeyboardAction({
    key: 'Enter',
    targetKind: 'blank-input',
    canSubmit: true
  }), 'submit');
  assert.equal(practiceKeyboardAction({
    key: 'ArrowLeft',
    targetKind: 'blank-input',
    canPrevious: true
  }), null);
  assert.equal(practiceKeyboardAction({
    key: 'Enter',
    targetKind: 'control',
    canSubmit: true
  }), null);
  assert.equal(practiceKeyboardAction({
    key: 'Enter',
    targetKind: 'answer-option',
    canSubmit: true
  }), 'submit');
});
test('手机横向滑动区分方向、距离与首尾，不把纵向滚动当切题', () => {
  const base = {
    canPrevious: true,
    canNext: true
  };
  assert.equal(practiceSwipeAction({
    ...base,
    dx: -90,
    dy: 10,
    duration: 300
  }), 'next');
  assert.equal(practiceSwipeAction({
    ...base,
    dx: 90,
    dy: -10,
    duration: 300
  }), 'previous');
  for (const movement of [{
    dx: 40,
    dy: 0
  }, {
    dx: 90,
    dy: 80
  }, {
    dx: 0,
    dy: 120
  }, {
    dx: 90,
    dy: 0,
    duration: 1400
  }, {
    dx: 90,
    dy: 0,
    singleTouch: false
  }, {
    dx: 90,
    dy: 0,
    enabled: false
  }]) assert.equal(practiceSwipeAction({
    ...base,
    ...movement
  }), null);
  assert.equal(practiceSwipeAction({
    dx: 100,
    dy: 0,
    canPrevious: false
  }), null);
  assert.equal(practiceSwipeAction({
    dx: -100,
    dy: 0,
    canNext: false
  }), null);
});
