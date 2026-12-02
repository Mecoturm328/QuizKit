import test from 'node:test';
import assert from 'node:assert/strict';
import { attachPracticeSwipeHandlers, attachPracticeSwipeClickGuard } from '../src/practice-swipe.mjs';

// A minimal DOM event target: exercises the actual installed native listeners,
// their cancellation and cleanup without adding a DOM/browser dependency.
class Target {
  listeners = new Map();
  addEventListener(type, listener, options) {
    if (!this.listeners.has(type)) this.listeners.set(type, new Map());
    this.listeners.get(type).set(listener, options);
  }
  removeEventListener(type, listener) {
    this.listeners.get(type)?.delete(listener);
  }
  dispatch(type, props = {}) {
    const event = {
      target: this,
      touches: [],
      changedTouches: [],
      cancelable: true,
      defaultPrevented: false,
      immediateStopped: false,
      preventDefault() {
        if (this.cancelable) this.defaultPrevented = true;
      },
      stopImmediatePropagation() {
        this.immediateStopped = true;
      },
      ...props
    };
    for (const callback of [...(this.listeners.get(type)?.keys() || [])]) {
      callback(event);
      if (event.immediateStopped) break;
    }
    return event;
  }
  count() {
    return [...this.listeners.values()].reduce((n, ls) => n + ls.size, 0);
  }
}
class Element extends Target {
  constructor(tag = 'div', classes = [], parent = null, attributes = {}) {
    super();
    this.tag = tag;
    this.classes = new Set(classes);
    this.parentElement = parent;
    this.attributes = attributes;
    this.nodeType = 1;
  }
  matches(selector) {
    if (selector.startsWith('.')) return this.classes.has(selector.slice(1));
    if (selector === '[contenteditable]:not([contenteditable="false"])') return 'contenteditable' in this.attributes && this.attributes.contenteditable !== 'false';
    const attr = selector.match(/^\[([\w-]+)(?:="([^"]*)")?\]$/);
    if (attr) return attr[2] === undefined ? attr[1] in this.attributes : this.attributes[attr[1]] === attr[2];
    assert.match(selector, /^[a-z]+$/, 'fake DOM must not silently accept unknown selectors');
    return this.tag === selector;
  }
  closest(selector) {
    for (let item = this; item; item = item.parentElement) if (selector.split(',').some(s => item.matches(s))) return item;
    return null;
  }
  contains(target) {
    for (let item = target; item; item = item.parentElement) if (item === this) return true;
    return false;
  }
}
const point = (x, y = 180, id = 1) => ({
  clientX: x,
  clientY: y,
  identifier: id
});
function setup() {
  const doc = new Target();
  doc.activeElement = null;
  doc.modal = false;
  doc.querySelector = () => doc.modal ? {} : null;
  let currentSurface = new Element(),
    clock = 10000,
    deadline = 0;
  const options = {
      isMobile: true,
      enabled: true,
      canPrevious: true,
      canNext: true
    },
    actions = [];
  const removeClickGuard = attachPracticeSwipeClickGuard(doc, {
    getSurface: () => currentSurface,
    getDeadline: () => deadline,
    clearDeadline: () => {
      deadline = 0;
    },
    now: () => clock
  });
  const root = currentSurface;
  const detach = attachPracticeSwipeHandlers(root, {
    getOptions: () => options,
    onAction: action => actions.push(action),
    onRecognized: () => {
      deadline = clock + 450;
    },
    document: doc,
    window: {
      innerWidth: 390
    },
    now: () => clock
  });
  const fire = (type, touches, changedTouches = [], target = root) => {
    clock += 50;
    return root.dispatch(type, {
      touches,
      changedTouches,
      target
    });
  };
  return {
    doc,
    root,
    options,
    actions,
    detach,
    removeClickGuard,
    fire,
    advance: ms => {
      clock += ms;
    },
    replaceSurface: () => {
      currentSurface = new Element();
      return currentSurface;
    }
  };
}
test('原生触控监听左滑/右滑只在 touchend 各切一次，重复结束不重复切题', () => {
  for (const [from, to, expected] of [[260, 140, 'next'], [120, 240, 'previous']]) {
    const s = setup();
    s.fire('touchstart', [point(from)]);
    const move = s.fire('touchmove', [point(to)]);
    assert.equal(move.defaultPrevented, true);
    assert.deepEqual(s.actions, []);
    const end = s.fire('touchend', [], [point(to)]);
    assert.equal(end.defaultPrevented, true);
    assert.deepEqual(s.actions, [expected]);
    s.fire('touchend', [], [point(to)]);
    assert.deepEqual(s.actions, [expected]);
    s.detach();
    s.removeClickGuard();
  }
});
test('答案选项可开始横滑，切题替换元素后仍阻止兼容 click 误选新答案', () => {
  const s = setup(),
    option = new Element('button', ['answer-option'], s.root),
    label = new Element('span', [], option);
  s.fire('touchstart', [point(260)], [], label);
  s.fire('touchmove', [point(150)], [], label);
  const end = s.fire('touchend', [], [point(150)], label);
  assert.equal(end.defaultPrevented, true);
  assert.deepEqual(s.actions, ['next']);
  s.detach(); // React replaces the old question before compatibility click.
  const nextRoot = s.replaceSurface(),
    newOption = new Element('button', ['answer-option'], nextRoot);
  const click = s.doc.dispatch('click', {
    target: newOption,
    detail: 1
  });
  assert.equal(click.defaultPrevented, true);
  assert.equal(click.immediateStopped, true);
  const laterTap = s.doc.dispatch('click', {
    target: newOption,
    detail: 1
  });
  assert.equal(laterTap.defaultPrevented, false, '只消耗滑动后的点击，不永久禁用按钮');
  s.removeClickGuard();
});
test('纵向滚动和普通点击不被取消，不会后来转成横滑切题', () => {
  const s = setup();
  const start = s.fire('touchstart', [point(250)]);
  const vertical = s.fire('touchmove', [point(255, 225)]);
  const later = s.fire('touchmove', [point(140, 225)]);
  const end = s.fire('touchend', [], [point(140, 225)]);
  assert([start, vertical, later, end].every(e => !e.defaultPrevented));
  assert.deepEqual(s.actions, []);
  const option = new Element('button', ['answer-option'], s.root);
  s.fire('touchstart', [point(240)], [], option);
  s.fire('touchend', [], [point(240)], option);
  assert.equal(s.doc.dispatch('click', {
    target: option,
    detail: 1
  }).defaultPrevented, false);
  s.detach();
  s.removeClickGuard();
});
test('输入框、排序、连线、普通按钮和多触点不会触发切题', () => {
  for (const targetFactory of [root => new Element('input', [], root), root => new Element('span', [], new Element('div', ['order-item'], root)), root => new Element('button', [], new Element('div', ['matching'], root)), root => new Element('button', [], root), root => new Element('div', [], root, {
    contenteditable: 'true'
  })]) {
    const s = setup(),
      target = targetFactory(s.root);
    s.fire('touchstart', [point(260)], [], target);
    s.fire('touchmove', [point(140)], [], target);
    s.fire('touchend', [], [point(140)], target);
    assert.deepEqual(s.actions, []);
    s.detach();
    s.removeClickGuard();
  }
  for (const initialMulti of [true, false]) {
    const s = setup();
    s.fire('touchstart', initialMulti ? [point(260), point(300, 200, 2)] : [point(260)]);
    s.fire('touchmove', [point(200), point(230, 200, 2)]);
    s.fire('touchend', [], [point(140), point(180, 200, 2)]);
    assert.deepEqual(s.actions, []);
    s.detach();
    s.removeClickGuard();
  }
});
test('手势中失去可用状态、首尾边界、弹窗及 touchcancel 均不切题', () => {
  for (const scenario of ['disabled', 'last', 'modal', 'cancel']) {
    const s = setup();
    s.fire('touchstart', [point(260)]);
    if (scenario === 'disabled') s.options.enabled = false;
    if (scenario === 'last') s.options.canNext = false;
    if (scenario === 'modal') s.doc.modal = true;
    if (scenario === 'cancel') s.fire('touchcancel', []);
    s.fire('touchmove', [point(140)]);
    s.fire('touchend', [], [point(140)]);
    assert.deepEqual(s.actions, []);
    s.detach();
    s.removeClickGuard();
  }
});
test('监听卸载完整，点击保护会过期且不会阻挡键盘或区域外点击', () => {
  const s = setup();
  assert.equal(s.root.count(), 4);
  assert.equal(s.doc.count(), 1);
  assert.equal([...s.root.listeners.get('touchmove').values()][0].passive, false);
  s.fire('touchstart', [point(260)]);
  s.fire('touchmove', [point(140)]);
  s.fire('touchend', [], [point(140)]);
  assert.equal(s.doc.dispatch('click', {
    target: s.root,
    detail: 0
  }).defaultPrevented, false);
  assert.equal(s.doc.dispatch('click', {
    target: new Element(),
    detail: 1
  }).defaultPrevented, false);
  s.advance(500);
  assert.equal(s.doc.dispatch('click', {
    target: s.root,
    detail: 1
  }).defaultPrevented, false);
  s.detach();
  s.removeClickGuard();
  assert.equal(s.root.count(), 0);
  assert.equal(s.doc.count(), 0);
  s.fire('touchstart', [point(260)]);
  s.fire('touchend', [], [point(140)]);
  assert.deepEqual(s.actions, ['next']);
});

// ---- 跟手拖动（手机、允许动画时） ----
function dragSetup({
  width = 375
} = {}) {
  const doc = new Target();
  doc.activeElement = null;
  doc.modal = false;
  doc.querySelector = () => doc.modal ? {} : null;
  let clock = 10000;
  const root = new Element();
  root.clientWidth = width;
  const options = {
      isMobile: true,
      enabled: true,
      canPrevious: true,
      canNext: true
    },
    log = [];
  const detach = attachPracticeSwipeHandlers(root, {
    getOptions: () => options,
    onAction: action => log.push(['action', action]),
    onRecognized: () => {},
    drag: {
      start: () => log.push(['start']),
      move: dx => log.push(['move', dx]),
      end: action => log.push(['end', action]),
      cancel: () => log.push(['cancel'])
    },
    document: doc,
    window: {
      innerWidth: width
    },
    now: () => clock
  });
  const fire = (type, touches, changedTouches = [], ms = 16) => {
    clock += ms;
    return root.dispatch(type, {
      touches,
      changedTouches,
      target: root
    });
  };
  return {
    doc,
    root,
    options,
    log,
    detach,
    fire
  };
}
test('跟手拖动：横向一过阈值就开始跟手，每次移动都报告位移并阻止页面滚动；拖过四分之一宽松手切题', () => {
  const {
    log,
    fire
  } = dragSetup();
  fire('touchstart', [point(300)], [point(300)]);
  const first = fire('touchmove', [point(296)]);
  assert.deepEqual(log, [], '4px 还不算拖动');
  assert.equal(first.defaultPrevented, false);
  let event;
  for (let x = 285; x >= 180; x -= 15) event = fire('touchmove', [point(x)]);
  assert.deepEqual(log[0], ['start']);
  assert.ok(log.filter(([kind]) => kind === 'move').length >= 7);
  assert.equal(log.at(-1)[1], 180 - 300);
  assert.equal(event.defaultPrevented, true, '拖动时页面不能跟着滚');
  fire('touchend', [], [point(180)]);
  assert.deepEqual(log.at(-1), ['end', 'next']);
  assert.ok(!log.some(([kind]) => kind === 'action'), '拖动模式下由 drag.end 决定，不再走 onAction');
});
test('跟手拖动：距离不够又不快的松手弹回；快速一甩即使距离短也切题', () => {
  const slow = dragSetup();
  slow.fire('touchstart', [point(100)], [point(100)]);
  for (let x = 112; x <= 160; x += 12) slow.fire('touchmove', [point(x)], [], 60);
  slow.fire('touchend', [], [point(160)], 60);
  assert.deepEqual(slow.log.at(-1), ['end', null], '60px 慢慢拖，弹回');
  const flick = dragSetup();
  flick.fire('touchstart', [point(300)], [point(300)]);
  flick.fire('touchmove', [point(285)], [], 10);
  flick.fire('touchmove', [point(250)], [], 10);
  flick.fire('touchend', [], [point(240)], 10);
  assert.deepEqual(flick.log.at(-1), ['end', 'next'], '60px 但很快，切到下一题');
});
test('跟手拖动：先竖着滑就一直是滚动；首尾没有题时松手不切；第二根手指、弹窗和 touchcancel 都会取消', () => {
  const vertical = dragSetup();
  vertical.fire('touchstart', [point(200, 400)], [point(200, 400)]);
  vertical.fire('touchmove', [point(203, 370)]);
  const sideways = vertical.fire('touchmove', [point(100, 365)]);
  vertical.fire('touchend', [], [point(100, 365)]);
  assert.deepEqual(vertical.log, [], '已经判定为滚动，后面再横移也不拖');
  assert.equal(sideways.defaultPrevented, false);
  const edge = dragSetup();
  edge.options.canNext = false;
  edge.fire('touchstart', [point(300)], [point(300)]);
  for (let x = 280; x >= 60; x -= 20) edge.fire('touchmove', [point(x)]);
  edge.fire('touchend', [], [point(60)]);
  assert.deepEqual(edge.log.at(-1), ['end', null], '最后一题往左拖到底也不切');
  const second = dragSetup();
  second.fire('touchstart', [point(300)], [point(300)]);
  second.fire('touchmove', [point(260)]);
  second.fire('touchmove', [point(250), point(100, 180, 2)]);
  assert.deepEqual(second.log.at(-1), ['cancel']);
  const modal = dragSetup();
  modal.fire('touchstart', [point(300)], [point(300)]);
  modal.fire('touchmove', [point(260)]);
  modal.doc.modal = true;
  modal.fire('touchmove', [point(240)]);
  assert.deepEqual(modal.log.at(-1), ['cancel']);
  const cancelled = dragSetup();
  cancelled.fire('touchstart', [point(300)], [point(300)]);
  cancelled.fire('touchmove', [point(260)]);
  cancelled.fire('touchcancel', [], [point(260)]);
  assert.deepEqual(cancelled.log.at(-1), ['cancel']);
  const detached = dragSetup();
  detached.fire('touchstart', [point(300)], [point(300)]);
  detached.fire('touchmove', [point(260)]);
  detached.detach();
  assert.deepEqual(detached.log.at(-1), ['cancel'], '卸载时正在拖的卡片要弹回');
  assert.equal(detached.root.count(), 0);
});
test('跟手拖动：快拉一下、停住、再松手是「算了」，不算快甩', () => {
  const {
    log,
    fire
  } = dragSetup();
  fire('touchstart', [point(300)], [point(300)]);
  for (const x of [285, 265, 248, 230]) fire('touchmove', [point(x)], [], 16);
  // 停了 800ms 才抬手：没有新的 touchmove，速度归零
  fire('touchend', [], [point(230)], 800);
  assert.deepEqual(log.at(-1), ['end', null], '70px 不到四分之一宽，停顿后松手要弹回');
});
