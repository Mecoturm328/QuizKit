// Safari 和 iPhone/iPad 上的多行输入框，光标由页面自己画（见 TextArea.jsx）。
//
// 为什么：WebKit（Safari，以及 iOS 上的所有浏览器）画光标时，第一行只有文字高，第二行起
// 光标顶端从上一行文字的底部算起，把行间距也包进去。输入框行高 1.7–1.8，于是第一行光标
// 约 19px、后面每行约 29px。Chrome、Edge、Firefox（Windows、安卓、电脑）每行都只有文字高。
// 没有哪条 CSS 能在保留行距的同时改掉 WebKit 的画法，所以只在 WebKit 上把原生光标设为
// 透明、自己画一条文字高的光标；其他浏览器保持原生光标——它们本来就是这个样子，还能保留
// 系统的闪烁设置、拖放时的落点光标和行尾光标的位置。结果是每个平台、每一行都一样高。
//
// 光标画成输入框自己的一层背景（一条纯色渐变），不额外插元素：输入框在各处的 flex/grid
// 布局、选择器和 ref 全都不受影响。位置靠一个隐藏的「镜像」元素量出来：照抄输入框的字体、
// 内边距、内容宽度和换行规则，把文字放进去，量光标两侧的字符落在哪一行哪一列。
//
// 这里的纯函数不碰 DOM，tests/text-caret.test.mjs 直接测；measureCaret 需要浏览器。

/** 镜像要照抄的、会影响文字排版的属性（计算值）。 */
export const TEXT_PROPERTIES = ['direction', 'fontStyle', 'fontVariant', 'fontWeight', 'fontStretch', 'fontSize', 'fontSizeAdjust', 'fontFamily', 'fontFeatureSettings', 'fontVariationSettings', 'fontKerning', 'fontOpticalSizing', 'fontSynthesis', 'lineHeight', 'letterSpacing', 'wordSpacing', 'textAlign', 'textIndent', 'textTransform', 'textRendering', 'textSpacingTrim', 'textAutospace', 'tabSize', 'whiteSpace', 'wordBreak', 'overflowWrap', 'lineBreak', 'hyphens', 'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft'];
const px = value => Number.parseFloat(value) || 0;

/**
 * 只在 WebKit 上自己画：navigator.vendor 是「Apple Computer, Inc.」的就是 Safari 或 iOS 上
 * 的浏览器（iOS 版 Chrome、Edge 也是 WebKit）；电脑和安卓上的 Chrome、Edge 是「Google Inc.」，
 * Firefox 是空串。系统开了强制配色（Windows 高对比度）时不画：背景图会被去掉。
 */
export function needsCustomCaret({
  vendor,
  forcedColors,
  supportsCaretColor
}) {
  return Boolean(supportsCaretColor) && !forcedColors && /^Apple/.test(vendor || '');
}

/**
 * 输入框文字区的真实宽度（带小数）。clientWidth 是取整的，宽度带小数时镜像会多或少放下
 * 一个字，从那一行起换行和输入框对不上。计算值的 width 不受 transform 影响（弹层动画）。
 */
export function contentWidth(computed, {
  offsetWidth,
  clientWidth
}) {
  const borders = px(computed.borderLeftWidth) + px(computed.borderRightWidth);
  let width = px(computed.width);
  if (computed.boxSizing === 'border-box') width -= borders + px(computed.paddingLeft) + px(computed.paddingRight);
  const scrollbar = Math.round(offsetWidth - clientWidth - borders);
  if (scrollbar >= 1) width -= scrollbar;
  return Math.max(0, width);
}

/** 镜像元素的样式：排版与输入框一致。fixed + 高度 0：再长的文字也不会撑出页面滚动条。 */
export function mirrorStyle(computed, width) {
  const style = {
    position: 'fixed',
    top: '0',
    left: '-100000px',
    visibility: 'hidden',
    pointerEvents: 'none',
    overflow: 'hidden',
    contain: 'strict',
    boxSizing: 'content-box',
    margin: '0',
    border: '0',
    height: '0',
    minHeight: '0',
    maxHeight: 'none'
  };
  for (const name of TEXT_PROPERTIES) style[name] = computed[name] ?? '';
  style.width = Math.max(0, width) + 'px';
  return style;
}

/**
 * 镜像里的文字分三段：head（纯文本）、last（光标前的最后一个字符）、after（光标后的文字）。
 * 量 last 的右边缘得到「前一行行尾」的位置，量 after 的左边缘得到「后一行行首」的位置——
 * 光标正好在自动换行处时两者不在同一行，由 pickCaret 决定画哪个。
 * - 光标前是空的或者是换行：没有 last；光标在末尾时 after 用零宽空格占位，量出新的一行。
 * - 光标在末尾且前面有字：after 为空，只量 last。不能也用零宽空格：它会让行尾悬挂的空格
 *   不再悬挂，把光标挤到一行并不存在的新行上。
 */
export function mirrorParts(value, position) {
  const text = String(value ?? '');
  const at = Math.max(0, Math.min(text.length, Number(position) || 0));
  const before = text.slice(0, at);
  const after = text.slice(at);
  if (!before || before.endsWith('\n')) return {
    head: before,
    last: '',
    after: after || '​'
  };
  const last = Array.from(before.slice(-2)).pop();
  return {
    head: before.slice(0, before.length - last.length),
    last,
    after
  };
}

/**
 * 在两个候选位置里选一个。不在换行处（同一行）时就是后一个字符的左边缘。
 * 在自动换行处，浏览器的原生光标可能停在上一行行尾（点击行尾后面的空白、按 End、上下
 * 方向键落在那里），也可能在下一行行首（Home、打字）。DOM 不告诉我们是哪一种，按最近的
 * 操作推断：hint.affinity 直接指定；hint.pointerY 选离点击位置近的那一行；hint.goalX（上下
 * 方向键前光标的横坐标）不贴着左边时选行尾。
 */
export function pickCaret({
  upstream,
  downstream
}, hint) {
  if (!downstream) return upstream ?? null;
  if (!upstream || Math.abs(upstream.top - downstream.top) < 1) return downstream;
  if (hint?.affinity === 'upstream') return upstream;
  if (hint?.affinity === 'downstream') return downstream;
  if (Number.isFinite(hint?.pointerY)) {
    const distance = rect => Math.abs(hint.pointerY - (rect.top + rect.height / 2));
    return distance(upstream) < distance(downstream) ? upstream : downstream;
  }
  if (Number.isFinite(hint?.goalX)) return hint.goalX > downstream.left + 1 ? upstream : downstream;
  return downstream;
}

/** 什么时候画光标：输入框有焦点、可编辑，而且没有选中一段文字（选中时浏览器也不画光标）。 */
export function caretVisible({
  focused,
  readOnly,
  disabled,
  selectionStart,
  selectionEnd
}) {
  return Boolean(focused) && !readOnly && !disabled && selectionStart != null && selectionStart === selectionEnd;
}

/** 光标宽度：手机、平板（粗指针）和原生一样画 2px，电脑 1px。 */
export function caretWidth(coarsePointer) {
  return coarsePointer ? 2 : 1;
}
const snap = (value, ratio) => Math.round(value * ratio) / ratio;

/**
 * 量出的位置（相对内边距盒左上角、未滚动时的坐标）换算成要画的那一段：
 * 减去滚动距离，横向夹在可见宽度内（行尾悬挂的空格可能超出），纵向只画落在可见区域里的
 * 部分（滚动时和原生光标一样被输入框边缘裁掉），完全看不见时返回 null。
 * 坐标和高度分别对齐到设备像素：高度不随所在行的小数位置变化，每行一样高。
 */
export function caretBox(rect, {
  scrollTop = 0,
  scrollLeft = 0,
  clientWidth,
  clientHeight,
  width = 1,
  pixelRatio = 1
}) {
  if (!rect || !(clientWidth > 0) || !(clientHeight > 0) || !(rect.height > 0)) return null;
  const ratio = pixelRatio > 0 ? pixelRatio : 1;
  const height = snap(rect.height, ratio);
  const x = Math.min(Math.max(snap(rect.left - scrollLeft, ratio), 0), Math.max(0, clientWidth - width));
  const y = snap(rect.top - scrollTop, ratio);
  const top = Math.max(y, 0);
  const bottom = Math.min(y + height, clientHeight);
  if (bottom - top <= 0) return null;
  return {
    x,
    y: top,
    width,
    height: bottom - top
  };
}

/** 画到输入框上的背景属性。 */
export function caretBackground(box) {
  return box ? {
    position: `${box.x}px ${box.y}px`,
    size: `${box.width}px ${box.height}px`
  } : {
    position: '0px 0px',
    size: '0px 0px'
  };
}
const mirrors = new WeakMap();

/**
 * 在浏览器里量光标两侧的位置，坐标相对输入框内边距盒左上角（未滚动）：
 * { upstream: 光标前一个字符的右边缘, downstream: 光标后一个字符的左边缘 }，各为
 * { left, top, height } 或 null。style 是 mirrorStyle 的结果（调用方已算好，用来判断要不要重量）。
 */
export function measureCaret(textarea, position, style) {
  const doc = textarea.ownerDocument;
  let mirror = mirrors.get(doc);
  if (!mirror || !mirror.isConnected) {
    mirror = doc.createElement('div');
    mirror.setAttribute('aria-hidden', 'true');
    mirror.dataset.textCaretMirror = '';
    doc.body.appendChild(mirror);
    mirrors.set(doc, mirror);
  }
  Object.assign(mirror.style, style);
  const {
    head,
    last,
    after
  } = mirrorParts(textarea.value, position);
  const span = text => {
    const node = doc.createElement('span');
    node.textContent = text;
    return node;
  };
  const relative = (rect, edge) => {
    const base = mirror.getBoundingClientRect();
    return rect ? {
      left: rect[edge] - base.left,
      top: rect.top - base.top,
      height: rect.height
    } : null;
  };
  // 第一遍不拆开前一个字符：WebKit 在元素边界处不做字距调整，拆开会让位置偏零点几像素。
  let downstream = null;
  if (after) {
    const marker = span(after);
    mirror.replaceChildren(doc.createTextNode(head + last), marker);
    downstream = relative(marker.getClientRects()[0], 'left');
  }
  // 只有可能是自动换行处（后一个字符落在行首）或光标在末尾时，才量前一个字符的右边缘。
  let upstream = null;
  if (last && (!downstream || downstream.left <= px(style.paddingLeft) + 0.5)) {
    const marker = span(last);
    mirror.replaceChildren(doc.createTextNode(head), marker);
    const rects = marker.getClientRects();
    upstream = relative(rects[rects.length - 1], 'right');
  }
  mirror.replaceChildren();
  return {
    upstream,
    downstream
  };
}
