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
    shiftKey: true
  }]) {
    for (const key of ['Enter', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown']) assert.equal(practiceKeyboardAction({
      key,
      canSubmit: true,
      canPrevious: true,
      canNext: true,
      optionCount: 4,
      ...guard
    }), null);
  }
  // ⌘/Ctrl 只和 Enter 组成提交快捷键；和方向键组合仍交给浏览器（比如 ⌘← 后退）。
  for (const modifier of [{
    ctrlKey: true
  }, {
    metaKey: true
  }]) {
    for (const key of ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown']) assert.equal(practiceKeyboardAction({
      key,
      canPrevious: true,
      canNext: true,
      optionCount: 4,
      ...modifier
    }), null);
    for (const guard of [{
      isMobile: true
    }, {
      modalOpen: true
    }, {
      repeat: true
    }, {
      isComposing: true
    }, {
      altKey: true
    }, {
      shiftKey: true
    }]) assert.equal(practiceKeyboardAction({
      key: 'Enter',
      canSubmit: true,
      ...modifier,
      ...guard
    }), null, '弹窗、输入法、长按和多余的修饰键下不提交');
  }
});
test('编辑文本保留方向键，填空回车可提交，按钮不重复激活', () => {
  for (const targetKind of ['editable', 'widget', 'outside-control']) {
    for (const key of ['Enter', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown']) assert.equal(practiceKeyboardAction({
      key,
      targetKind,
      canSubmit: true,
      canPrevious: true,
      canNext: true,
      optionCount: 4,
      canEnterOptions: true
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
});
const opt = (optionIndex, extra = {}) => ({
  targetKind: 'answer-option',
  optionCount: 4,
  optionIndex,
  optionKeyboardFocused: true,
  ...extra
});
test('上下方向键在选项间逐个移动，到头不循环，交还给页面滚动', () => {
  assert.equal(practiceKeyboardAction({
    key: 'ArrowDown',
    ...opt(0)
  }), 'option-next');
  assert.equal(practiceKeyboardAction({
    key: 'ArrowDown',
    ...opt(2)
  }), 'option-next');
  assert.equal(practiceKeyboardAction({
    key: 'ArrowDown',
    ...opt(3)
  }), null, '最后一个选项再按 ↓：页面往下滚');
  assert.equal(practiceKeyboardAction({
    key: 'ArrowUp',
    ...opt(3)
  }), 'option-previous');
  assert.equal(practiceKeyboardAction({
    key: 'ArrowUp',
    ...opt(0)
  }), null, '第一个选项再按 ↑：页面往上滚回题干');
  assert.equal(practiceKeyboardAction({
    key: 'ArrowDown',
    ...opt(1, {
      optionKeyboardFocused: false
    })
  }), 'option-next', '鼠标点过的选项上也能用 ↑↓ 接着走');
  assert.equal(practiceKeyboardAction({
    key: 'ArrowDown',
    optionCount: 0,
    canEnterOptions: true
  }), null, '已作答（选项禁用）或不是选择题时，上下键照常滚动页面');
  for (const targetKind of ['editable', 'widget', 'outside-control', 'blank-input']) assert.equal(practiceKeyboardAction({
    key: 'ArrowDown',
    targetKind,
    optionCount: 4,
    canEnterOptions: true
  }), null, `${targetKind} 上的上下键不抢`);
});
test('从选项外面进入：只在落点选项已在视野里时接管，否则让页面滚动', () => {
  for (const targetKind of ['plain', 'control']) {
    for (const key of ['ArrowDown', 'ArrowUp']) {
      assert.equal(practiceKeyboardAction({
        key,
        targetKind,
        optionCount: 4,
        canEnterOptions: true
      }), key === 'ArrowDown' ? 'option-next' : 'option-previous', `${targetKind} ${key}：鼠标点过收藏、下一题后，↑↓ 也能回到选项`);
      assert.equal(practiceKeyboardAction({
        key,
        targetKind,
        optionCount: 4,
        canEnterOptions: false
      }), null, '题干很长、选项不在视野里：↑↓ 滚动页面');
    }
  }
});
test('按住 ↑↓ 连续移动；按住 ← → 和回车不重复切题、提交或反复勾选', () => {
  assert.equal(practiceKeyboardAction({
    key: 'ArrowDown',
    repeat: true,
    ...opt(1)
  }), 'option-next');
  assert.equal(practiceKeyboardAction({
    key: 'ArrowUp',
    repeat: true,
    ...opt(1)
  }), 'option-previous');
  assert.equal(practiceKeyboardAction({
    key: 'ArrowDown',
    repeat: true,
    ...opt(3)
  }), null);
  for (const key of ['ArrowLeft', 'ArrowRight']) assert.equal(practiceKeyboardAction({
    key,
    repeat: true,
    canPrevious: true,
    canNext: true
  }), null);
  assert.equal(practiceKeyboardAction({
    key: 'Enter',
    repeat: true,
    canSubmit: true
  }), null);
  assert.equal(practiceKeyboardAction({
    key: 'Enter',
    repeat: true,
    canSubmit: true,
    metaKey: true
  }), null);
  assert.equal(practiceKeyboardAction({
    key: 'Enter',
    repeat: true,
    canSubmit: true,
    targetKind: 'blank-input'
  }), null);
  for (const keyboard of [true, false]) assert.equal(practiceKeyboardAction({
    key: 'Enter',
    repeat: true,
    canSubmit: true,
    multiple: true,
    ...opt(1, {
      optionKeyboardFocused: keyboard
    })
  }), 'ignore', '长按回车不让浏览器反复点同一个选项');
});
test('回车：键盘移到的选项被选中；单选再按一次已选中的选项提交；多选回车只勾选', () => {
  assert.equal(practiceKeyboardAction({
    key: 'Enter',
    canSubmit: true,
    ...opt(1, {
      optionSelected: false
    })
  }), null, '还没选中：让浏览器点它');
  assert.equal(practiceKeyboardAction({
    key: 'Enter',
    canSubmit: true,
    ...opt(1, {
      optionSelected: true
    })
  }), 'submit', '单选：在已选中的选项上再按回车提交');
  assert.equal(practiceKeyboardAction({
    key: 'Enter',
    canSubmit: true,
    ...opt(1, {
      optionSelected: true,
      multiple: true
    })
  }), null, '多选：回车只切换勾选');
  assert.equal(practiceKeyboardAction({
    key: 'Enter',
    canSubmit: false,
    ...opt(1, {
      optionSelected: true
    })
  }), null);
});
test('焦点留在已滚出屏幕的选项上时，回车先把它滚回来，不在看不见的地方勾选', () => {
  for (const multiple of [true, false]) assert.equal(practiceKeyboardAction({
    key: 'Enter',
    canSubmit: true,
    ...opt(0, {
      optionInView: false,
      multiple
    })
  }), 'reveal-option');
  assert.equal(practiceKeyboardAction({
    key: 'Enter',
    metaKey: true,
    canSubmit: true,
    ...opt(0, {
      optionInView: false
    })
  }), 'submit', '⌘/Ctrl+Enter 不受影响');
  assert.equal(practiceKeyboardAction({
    key: 'Enter',
    canSubmit: true,
    ...opt(0, {
      optionInView: false,
      optionKeyboardFocused: false,
      optionSelected: true
    })
  }), 'submit', '鼠标点过的选项照旧提交');
});
test('鼠标点选后直接按回车照旧提交，不会把最后点的多选选项取消勾选', () => {
  for (const multiple of [true, false]) assert.equal(practiceKeyboardAction({
    key: 'Enter',
    canSubmit: true,
    ...opt(2, {
      optionKeyboardFocused: false,
      optionSelected: true,
      multiple
    })
  }), 'submit');
  assert.equal(practiceKeyboardAction({
    key: 'Enter',
    canSubmit: false,
    ...opt(2, {
      optionKeyboardFocused: false
    })
  }), null, '还不能提交时交给浏览器点它');
});
test('⌘/Ctrl + Enter 在题目里任何位置提交，多选题也一样', () => {
  for (const modifier of [{
    metaKey: true
  }, {
    ctrlKey: true
  }]) {
    for (const targetKind of ['plain', 'answer-option', 'control', 'blank-input', 'editable']) assert.equal(practiceKeyboardAction({
      key: 'Enter',
      targetKind,
      multiple: true,
      optionSelected: true,
      optionKeyboardFocused: true,
      canSubmit: true,
      ...modifier
    }), 'submit', targetKind);
    for (const targetKind of ['widget', 'outside-control']) assert.equal(practiceKeyboardAction({
      key: 'Enter',
      targetKind,
      canSubmit: true,
      ...modifier
    }), null);
    assert.equal(practiceKeyboardAction({
      key: 'Enter',
      canSubmit: false,
      ...modifier
    }), null, '不能提交时（已作答、没选）什么也不做');
  }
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
