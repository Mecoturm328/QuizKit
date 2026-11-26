import test from 'node:test';
import assert from 'node:assert/strict';
import { createPracticeSlideMotion } from '../src/practice-slide-motion.mjs';
function setup() {
  const state = {
    isMobile: true,
    enabled: true,
    blocked: false,
    canPrevious: true,
    canNext: true,
    questionId: 'q2',
    questionIndex: 1
  };
  const commits = [],
    busy = [],
    animations = [],
    timers = new Map();
  let timerId = 0,
    reduced = false;
  const surface = () => ({
    animate(frames, options) {
      let resolve;
      const finished = new Promise(r => {
        resolve = r;
      });
      const animation = {
        finished,
        frames,
        options,
        cancelled: false,
        cancel() {
          this.cancelled = true;
        },
        finish: async () => {
          resolve();
          await Promise.resolve();
        }
      };
      animations.push(animation);
      return animation;
    }
  });
  const motion = createPracticeSlideMotion({
    getState: () => state,
    onNavigate: a => commits.push(a),
    onBusy: b => busy.push(b),
    reducedMotion: () => reduced,
    setTimer: (fn, ms) => {
      const id = ++timerId;
      timers.set(id, {
        fn,
        ms
      });
      return id;
    },
    clearTimer: id => timers.delete(id)
  });
  const mount = () => motion.setSurface(surface());
  mount();
  const incoming = (offset = 1) => {
    motion.setSurface(null);
    state.questionIndex += offset;
    state.questionId = 'q' + (state.questionIndex + 1);
    mount();
  };
  return {
    state,
    commits,
    busy,
    animations,
    timers,
    motion,
    mount,
    incoming,
    reduce: () => {
      reduced = true;
    },
    expire: ms => {
      for (const [id, t] of [...timers]) if (t.ms === ms) {
        timers.delete(id);
        t.fn();
      }
    }
  };
}
test('手机前后切题沿相反方向退出与进入，中间只提交一次导航', async () => {
  for (const [action, offset, outgoing, incoming] of [['next', 1, '-100%', '100%'], ['previous', -1, '100%', '-100%']]) {
    const s = setup();
    assert.equal(s.motion.navigate(action), true);
    assert.equal(s.motion.isBusy(), true);
    const exit = s.animations[0];
    assert.equal(exit.frames[1].transform, `translateX(${outgoing})`);
    assert.deepEqual(s.commits, []);
    assert.equal(s.motion.navigate(action), false, '动画中不重复导航');
    await exit.finish();
    assert.deepEqual(s.commits, [action]);
    assert.equal(exit.cancelled, false, '旧题保持退出位置，避免居中闪帧');
    s.incoming(offset);
    assert.equal(exit.cancelled, true);
    const entry = s.animations[1];
    assert.equal(entry.frames[0].transform, `translateX(${incoming})`);
    assert.equal(entry.frames[1].transform, 'translateX(0)');
    assert.equal(s.motion.isBusy(), true);
    await entry.finish();
    assert.equal(s.motion.isBusy(), false);
    assert.equal(entry.cancelled, true);
    assert.equal(s.timers.size, 0);
    assert.deepEqual(s.busy, [true, false]);
    s.motion.destroy();
  }
});
test('减少动态效果或无动画API时直接切题；桌面和首尾边界不进入过渡', () => {
  const s = setup();
  s.reduce();
  assert.equal(s.motion.navigate('next'), true);
  assert.deepEqual(s.commits, ['next']);
  assert.equal(s.animations.length, 0);
  assert.equal(s.motion.isBusy(), false);
  const noApi = setup();
  noApi.motion.setSurface({});
  assert.equal(noApi.motion.navigate('previous'), true);
  assert.deepEqual(noApi.commits, ['previous']);
  for (const props of [{
    isMobile: false
  }, {
    canNext: false
  }, {
    enabled: false
  }, {
    blocked: true
  }]) {
    const blocked = setup();
    Object.assign(blocked.state, props);
    assert.equal(blocked.motion.navigate('next'), false);
    assert.equal(blocked.animations.length, 0);
    assert.deepEqual(blocked.commits, []);
    blocked.motion.destroy();
  }
  s.motion.destroy();
  noApi.motion.destroy();
});
test('退出途中禁用、打开面板或卸载会取消，迟到的动画完成不会再切题', async () => {
  for (const scenario of ['disabled', 'blocked', 'unmount', 'destroy', 'reduced']) {
    const s = setup();
    s.motion.navigate('next');
    const exit = s.animations[0];
    if (scenario === 'disabled') {
      s.state.enabled = false;
      s.motion.update();
    }
    if (scenario === 'blocked') {
      s.state.blocked = true;
      s.motion.update();
    }
    if (scenario === 'unmount') s.motion.setSurface(null);
    if (scenario === 'destroy') s.motion.destroy();
    if (scenario === 'reduced') {
      s.reduce();
      s.motion.update();
    }
    assert.equal(exit.cancelled, true);
    assert.equal(s.motion.isBusy(), false);
    await exit.finish();
    assert.deepEqual(s.commits, []);
    assert.equal(s.timers.size, 0);
    s.motion.destroy();
  }
});
test('等待新题时未就绪保留超时保护，就绪后入场并清掉旧超时', async () => {
  const s = setup();
  s.motion.navigate('next');
  await s.animations[0].finish();
  s.motion.setSurface(null);
  s.state.enabled = false;
  s.state.questionId = 'q3';
  s.state.questionIndex = 2;
  s.mount();
  s.motion.update();
  assert.equal(s.motion.isBusy(), true);
  assert.equal(s.animations.length, 1);
  assert([...s.timers.values()].some(t => t.ms === 500));
  s.state.enabled = true;
  s.motion.update();
  assert.equal(s.animations.length, 2);
  assert(![...s.timers.values()].some(t => t.ms === 500));
  await s.animations[1].finish();
  assert.equal(s.motion.isBusy(), false);
  s.motion.destroy();
  const timed = setup();
  timed.motion.navigate('next');
  await timed.animations[0].finish();
  timed.state.enabled = false;
  timed.mount();
  timed.expire(500);
  assert.equal(timed.motion.isBusy(), false);
  assert.equal(timed.timers.size, 0);
  timed.motion.destroy();
});
test('外部跳题、阻塞和取消清理不会给错误的题目播放入场动画', async () => {
  for (const kind of ['wrong-index', 'blocked', 'destroy']) {
    const s = setup();
    s.motion.navigate('next');
    await s.animations[0].finish();
    if (kind === 'wrong-index') s.incoming(2);
    if (kind === 'blocked') {
      s.state.blocked = true;
      s.motion.update();
    }
    if (kind === 'destroy') s.motion.destroy();
    assert.equal(s.animations.length, 1);
    assert.equal(s.motion.isBusy(), false);
    assert.equal(s.timers.size, 0);
    s.motion.destroy();
  }
});
