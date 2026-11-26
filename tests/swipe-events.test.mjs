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
