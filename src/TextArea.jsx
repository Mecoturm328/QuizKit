import React, { useCallback, useLayoutEffect, useRef } from 'react';
import { caretBackground, caretBox, caretVisible, caretWidth, contentWidth, measureCaret, mirrorStyle, needsCustomCaret, pickCaret } from './text-caret.mjs';

// 所有多行输入框都用它，不要直接写 <textarea>（tests/text-caret.test.mjs 会拦）。
// 在 Safari 和 iPhone/iPad 上把原生光标设为透明，由这里画一条每行等高的光标；其他浏览器
// 什么都不做。原因见 text-caret.mjs 开头。属性原样传给 <textarea>，ref 也照常拿到元素本身。
//
// 原生光标只在「这里正在画光标」时才透明：
// - 选中一段文字时恢复原生颜色。iOS 用 caret-color 给选区底色和两端的拖动把手上色，
//   一直透明的话，选中了什么、把手在哪都看不见。
// - 拖着文字经过输入框时恢复原生光标：落点光标也用 caret-color，这里不画落点。
// 原生光标其实一直在：输入法候选框、读屏、放大镜仍然跟着它走。

const DOC_EVENTS = ['selectionchange', 'dragend', 'drop'];
const ELEMENT_EVENTS = ['focus', 'blur', 'input', 'select', 'selectionchange', 'scroll', 'compositionstart', 'compositionupdate', 'compositionend', 'cut', 'paste'];
const WINDOW_EVENTS = ['focus', 'blur', 'resize'];
const INLINE = ['caretColor', 'backgroundImage', 'backgroundRepeat', 'backgroundPosition', 'backgroundSize', 'backgroundOrigin', 'backgroundAttachment'];
const VERTICAL_KEYS = new Set(['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown']);
function enabled(win) {
  return Boolean(win?.requestAnimationFrame) && needsCustomCaret({
    vendor: win.navigator?.vendor,
    forcedColors: win.matchMedia?.('(forced-colors: active)').matches,
    supportsCaretColor: win.CSS?.supports?.('caret-color', 'transparent')
  });
}

/** 按键后原生光标在自动换行处停在哪一侧（见 pickCaret）。返回 undefined 表示清掉提示。 */
function keyHint(event, previous, caretX) {
  const mac = /Mac|iP(hone|ad|od)/.test(event.view?.navigator?.platform || '');
  if (event.key === 'End' || mac && (event.metaKey && event.key === 'ArrowRight' || event.ctrlKey && event.key === 'e')) return {
    affinity: 'upstream'
  };
  if (event.key === 'Home' || mac && (event.metaKey && event.key === 'ArrowLeft' || event.ctrlKey && event.key === 'a')) return {
    affinity: 'downstream'
  };
  // 连续上下移动时原生光标记住最初的横坐标。
  if (VERTICAL_KEYS.has(event.key)) return {
    goalX: Number.isFinite(previous?.goalX) ? previous.goalX : caretX
  };
  return undefined;
}
export default function TextArea({
  ref,
  ...props
}) {
  const element = useRef(null);
  const schedule = useRef(null);
  const setRef = useCallback(node => {
    element.current = node;
    if (typeof ref === 'function') ref(node); else if (ref) ref.current = node;
  }, [ref]);
  useLayoutEffect(() => {
    const el = element.current;
    const doc = el?.ownerDocument;
    const win = doc?.defaultView;
    if (!el || !enabled(win)) return;
    const coarse = win.matchMedia?.('(pointer: coarse)');
    let frame = 0;
    let phase = 'a';
    let shown = '';
    let dragging = false;
    let hint = null;
    let caretX = 0;
    // 上次量的结果：内容、光标位置和排版都没变（比如只是滚动）就不再重量。
    let cache = null;
    const hide = caretColor => {
      el.style.caretColor = caretColor;
      if (!shown) return;
      shown = '';
      const background = caretBackground(null);
      el.style.backgroundPosition = background.position;
      el.style.backgroundSize = background.size;
      el.dataset.caret = 'off';
    };
    const paint = () => {
      frame = 0;
      if (dragging) return hide('');
      const focused = doc.activeElement === el && doc.hasFocus();
      if (!caretVisible({
        focused,
        readOnly: el.readOnly,
        disabled: el.matches(':disabled'),
        selectionStart: el.selectionStart,
        selectionEnd: el.selectionEnd
      }) || !el.clientWidth) return hide('');
      const computed = win.getComputedStyle(el);
      const style = mirrorStyle(computed, contentWidth(computed, el));
      const layout = JSON.stringify(style);
      const position = el.selectionEnd;
      if (!cache || cache.value !== el.value || cache.position !== position || cache.layout !== layout) {
        try {
          cache = {
            value: el.value,
            position,
            layout,
            sides: measureCaret(el, position, style)
          };
        } catch {
          // 量不出来时退回浏览器自己的光标，宁可高度不齐也不能没有光标。
          cache = null;
          return hide('');
        }
      }
      const rect = pickCaret(cache.sides, hint);
      if (!rect) return hide('');
      caretX = rect.left;
      const box = caretBox(rect, {
        scrollTop: el.scrollTop,
        scrollLeft: el.scrollLeft,
        clientWidth: el.clientWidth,
        clientHeight: el.clientHeight,
        width: caretWidth(coarse?.matches),
        pixelRatio: win.devicePixelRatio
      });
      if (!box) return hide('transparent');
      el.style.caretColor = 'transparent';
      const background = caretBackground(box);
      const key = background.position + ' ' + background.size;
      if (key === shown) return;
      shown = key;
      el.style.backgroundPosition = background.position;
      el.style.backgroundSize = background.size;
      // 换一个同样的动画名，闪烁从头开始：光标一动就先亮着，和原生光标一样。
      phase = phase === 'a' ? 'b' : 'a';
      el.dataset.caret = phase;
    };
    const request = () => {
      if (!frame) frame = win.requestAnimationFrame(paint);
    };
    const onInput = () => {
      hint = null;
      request();
    };
    const onKey = event => {
      hint = keyHint(event, hint, caretX) ?? null;
      request();
    };
    const onPointer = event => {
      const box = el.getBoundingClientRect();
      hint = {
        pointerY: event.clientY - box.top - el.clientTop + el.scrollTop
      };
      request();
    };
    const dragOver = () => {
      if (dragging) return;
      dragging = true;
      paint();
    };
    const dragDone = event => {
      if (event.type === 'dragleave' && el.contains(event.relatedTarget)) return;
      dragging = false;
      request();
    };
    schedule.current = request;
    el.style.backgroundImage = 'linear-gradient(currentColor,currentColor)';
    el.style.backgroundRepeat = 'no-repeat';
    el.style.backgroundOrigin = 'padding-box';
    el.style.backgroundAttachment = 'scroll';
    el.style.backgroundPosition = '0px 0px';
    el.style.backgroundSize = '0px 0px';
    el.dataset.caret = 'off';
    const listeners = [...DOC_EVENTS.map(name => [doc, name, name === 'selectionchange' ? request : dragDone]), ...ELEMENT_EVENTS.map(name => [el, name, name === 'input' ? onInput : request]), ...WINDOW_EVENTS.map(name => [win, name, request]), [el, 'keydown', onKey], [el, 'pointerdown', onPointer], [el, 'pointerup', onPointer], [el, 'dragenter', dragOver], [el, 'dragover', dragOver], [el, 'dragleave', dragDone], [el, 'drop', dragDone]];
    for (const [target, name, handler] of listeners) target.addEventListener(name, handler);
    coarse?.addEventListener?.('change', request);
    doc.fonts?.addEventListener?.('loadingdone', request);
    const resize = win.ResizeObserver ? new win.ResizeObserver(request) : null;
    resize?.observe(el);
    request();
    return () => {
      if (frame) win.cancelAnimationFrame(frame);
      schedule.current = null;
      for (const [target, name, handler] of listeners) target.removeEventListener(name, handler);
      coarse?.removeEventListener?.('change', request);
      doc.fonts?.removeEventListener?.('loadingdone', request);
      resize?.disconnect();
      for (const name of INLINE) el.style[name] = '';
      delete el.dataset.caret;
    };
  }, []);
  // 程序改了内容（发送后清空、引用题目、切换题目）不会触发 input 事件，按新值重新量一次。
  useLayoutEffect(() => {
    schedule.current?.();
  }, [props.value, props.className, props.disabled, props.readOnly]);
  return <textarea ref={setRef} {...props} />;
}
