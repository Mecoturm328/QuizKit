// Keeps one navigation commit between the outgoing and incoming animations.
// The controller survives React replacing the question surface during restore.
export function createPracticeSlideMotion({
  getState,
  onNavigate,
  onBusy,
  reducedMotion = () => false,
  setTimer = setTimeout,
  clearTimer = clearTimeout
}) {
  let surface = null,
    phase = 'idle',
    action = null,
    sourceKey = null,
    targetIndex = null,
    animation = null,
    timer = null,
    version = 0;
  const clear = () => {
    if (timer !== null) clearTimer(timer);
    timer = null;
    animation?.cancel();
    animation = null;
  };
  function cancel() {
    version++;
    clear();
    phase = 'idle';
    action = null;
    sourceKey = null;
    targetIndex = null;
    onBusy(false);
  }
  function available(direction) {
    const state = getState();
    return state.enabled && !state.blocked && state.isMobile && (direction === 'next' ? state.canNext : state.canPrevious);
  }
  function run(node, frames, duration, done) {
    const current = version;
    let finished = false;
    const complete = () => {
      if (finished || current !== version) return;
      finished = true;
      if (timer !== null) clearTimer(timer);
      timer = null;
      done();
    };
    animation = node.animate(frames, {
      duration,
      easing: 'cubic-bezier(.22,.61,.36,1)',
      fill: 'forwards'
    });
    animation.finished.then(complete, () => {});
    timer = setTimer(complete, duration + 100);
  }
  function enter() {
    const state = getState();
    if (!surface || phase !== 'awaiting' || !state.enabled || state.blocked || !state.isMobile) return;
    if (state.questionId === sourceKey) return;
    if (state.questionIndex !== targetIndex) {
      cancel();
      return;
    }
    if (timer !== null) clearTimer(timer);
    timer = null;
    animation?.cancel();
    animation = null;
    phase = 'entering';
    const incoming = action === 'next' ? '100%' : '-100%';
    run(surface, [{
      transform: `translateX(${incoming})`,
      opacity: .45
    }, {
      transform: 'translateX(0)',
      opacity: 1
    }], 160, cancel);
  }
  return {
    navigate(direction) {
      if (phase !== 'idle' || !available(direction)) return false;
      if (reducedMotion() || !surface?.animate) {
        onNavigate(direction);
        return true;
      }
      phase = 'exiting';
      action = direction;
      sourceKey = getState().questionId;
      targetIndex = getState().questionIndex + (direction === 'next' ? 1 : -1);
      version++;
      onBusy(true);
      const outgoing = direction === 'next' ? '-100%' : '100%';
      run(surface, [{
        transform: 'translateX(0)',
        opacity: 1
      }, {
        transform: `translateX(${outgoing})`,
        opacity: .45
      }], 100, () => {
        if (!available(direction) || getState().questionId !== sourceKey) {
          cancel();
          return;
        }
        // Keep the outgoing fill until React mounts the incoming surface.
        phase = 'awaiting';
        timer = setTimer(cancel, 500);
        onNavigate(direction);
      });
      return true;
    },
    setSurface(node) {
      surface = node;
      if (!node && phase === 'exiting') {
        cancel();
        return;
      }
      if (node && phase === 'awaiting') enter();
    },
    update() {
      if (phase === 'idle') return;
      const state = getState();
      if (!state.isMobile || state.blocked || reducedMotion() || phase !== 'awaiting' && !state.enabled) {
        cancel();
        return;
      }
      if (phase === 'awaiting') enter();
    },
    isBusy: () => phase !== 'idle',
    cancel,
    destroy() {
      cancel();
      surface = null;
    }
  };
}
