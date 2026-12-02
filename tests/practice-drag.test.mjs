import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dragIntent, dragOffset, dragRelease, dragTarget, DRAG_GAP } from '../src/practice-drag.mjs';
test('dragIntent：明显横向才拖，明显竖向交给滚动，太小再等等', () => {
  assert.equal(dragIntent({
    dx: 4,
    dy: 3
  }), null);
  assert.equal(dragIntent({
    dx: -14,
    dy: 4
  }), 'drag');
  assert.equal(dragIntent({
    dx: 6,
    dy: -14
  }), 'scroll');
  assert.equal(dragIntent({
    dx: 12,
    dy: 11
  }), 'scroll', '斜着滑偏竖向时让给滚动');
});
test('dragOffset：有题可去时跟手；首尾越界时阻尼，拖得再远也只露出一小截', () => {
  assert.equal(dragOffset(-120, {
    canPrevious: true,
    canNext: true,
    width: 375
  }), -120);
  const edge = dragOffset(-600, {
    canPrevious: true,
    canNext: false,
    width: 375
  });
  assert.ok(edge < 0 && edge > -375 * 0.18 - 0.01, `越界位移 ${edge}`);
  assert.ok(Math.abs(dragOffset(-40, {
    canPrevious: true,
    canNext: false,
    width: 375
  })) < 40, '越界时总比手指走得少');
  assert.equal(dragOffset(NaN, {
    canPrevious: true,
    canNext: true
  }), 0);
});
test('dragRelease：过四分之一或同向快甩才切；反向甩、越界、非数值都不切', () => {
  const base = {
    width: 400,
    canPrevious: true,
    canNext: true
  };
  assert.equal(dragRelease({
    ...base,
    dx: -101
  }), 'next');
  assert.equal(dragRelease({
    ...base,
    dx: 101
  }), 'previous');
  assert.equal(dragRelease({
    ...base,
    dx: -99,
    velocity: -0.1
  }), null);
  assert.equal(dragRelease({
    ...base,
    dx: -50,
    velocity: -0.8
  }), 'next', '快甩');
  assert.equal(dragRelease({
    ...base,
    dx: -50,
    velocity: 0.8
  }), null, '往回甩不算');
  assert.equal(dragRelease({
    ...base,
    dx: -300,
    canNext: false
  }), null);
  assert.equal(dragRelease({
    ...base,
    dx: Infinity
  }), null);
});
test('dragTarget：切题时卡片整张移出去，和样式里的间距一致', async () => {
  assert.equal(dragTarget('next', 351), -(351 + DRAG_GAP));
  assert.equal(dragTarget('previous', 351), 351 + DRAG_GAP);
  assert.equal(dragTarget(null, 351), 0);
  const css = await readFile(new URL('../src/styles.css', import.meta.url), 'utf8');
  assert.match(css, new RegExp(`calc\\(var\\(--drag,0px\\) \\+ 100% \\+ ${DRAG_GAP}px\\)`), '预览卡片的位置和终点用同一个间距');
});
