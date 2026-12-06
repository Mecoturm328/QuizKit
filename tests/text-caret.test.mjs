import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { TEXT_PROPERTIES, caretBackground, caretBox, caretVisible, caretWidth, contentWidth, mirrorParts, mirrorStyle, needsCustomCaret, pickCaret } from '../src/text-caret.mjs';
const src = name => readFile(new URL(`../src/${name}`, import.meta.url), 'utf8');
test('镜像照抄排版属性，宽度用带小数的内容宽度，不会撑出页面滚动条', () => {
  const computed = Object.fromEntries(TEXT_PROPERTIES.map(name => [name, 'x-' + name]));
  const style = mirrorStyle(computed, 372.5);
  for (const name of TEXT_PROPERTIES) assert.equal(style[name], computed[name], name);
  assert.equal(style.width, '372.5px');
  assert.equal(style.boxSizing, 'content-box');
  assert.equal(style.border, '0');
  assert.equal(style.position, 'fixed', 'absolute 的长镜像会把页面撑高');
  assert.equal(style.height, '0');
  assert.equal(style.visibility, 'hidden');
  assert.equal(mirrorStyle({}, -3).width, '0px', '不会是负宽度');
  for (const name of ['fontFamily', 'fontSize', 'lineHeight', 'letterSpacing', 'whiteSpace', 'overflowWrap', 'wordBreak', 'tabSize', 'textSpacingTrim', 'paddingTop', 'paddingLeft']) {
    assert.ok(TEXT_PROPERTIES.includes(name), `${name} 影响折行或行高，必须照抄`);
  }
});
test('内容宽度带小数：clientWidth 取整会让镜像多放或少放一个字', () => {
  const computed = {
    width: '289.594px',
    boxSizing: 'border-box',
    borderLeftWidth: '1px',
    borderRightWidth: '1px',
    paddingLeft: '14px',
    paddingRight: '14px'
  };
  assert.equal(contentWidth(computed, {
    offsetWidth: 290,
    clientWidth: 288
  }).toFixed(3), '259.594');
  assert.equal(contentWidth({
    ...computed,
    boxSizing: 'content-box',
    width: '259.594px'
  }, {
    offsetWidth: 290,
    clientWidth: 288
  }).toFixed(3), '259.594');
  assert.equal(contentWidth(computed, {
    offsetWidth: 290,
    clientWidth: 273
  }).toFixed(3), '244.594', '有占位的滚动条（Windows）时扣掉它');
  assert.equal(contentWidth({
    width: '10px',
    boxSizing: 'border-box',
    paddingLeft: '20px'
  }, {
    offsetWidth: 10,
    clientWidth: 10
  }), 0);
});
test('只在 WebKit（Safari 和 iOS 上的浏览器）自己画；强制配色时不画', () => {
  assert.equal(needsCustomCaret({
    vendor: 'Apple Computer, Inc.',
    supportsCaretColor: true
  }), true, 'Safari、iOS 版 Chrome/Edge');
  assert.equal(needsCustomCaret({
    vendor: 'Google Inc.',
    supportsCaretColor: true
  }), false, '电脑和安卓上的 Chrome、Edge 本来每行等高');
  assert.equal(needsCustomCaret({
    vendor: '',
    supportsCaretColor: true
  }), false, 'Firefox');
  assert.equal(needsCustomCaret({
    vendor: undefined,
    supportsCaretColor: true
  }), false);
  assert.equal(needsCustomCaret({
    vendor: 'Apple Computer, Inc.',
    supportsCaretColor: true,
    forcedColors: true
  }), false, '高对比度模式会去掉背景图');
  assert.equal(needsCustomCaret({
    vendor: 'Apple Computer, Inc.',
    supportsCaretColor: false
  }), false);
});
test('镜像文字：分出光标前最后一个字符和光标后的文字', () => {
  assert.deepEqual(mirrorParts('result\nindex', 6), {
    head: 'resul',
    last: 't',
    after: '\nindex'
  });
  assert.deepEqual(mirrorParts('result\nindex', 7), {
    head: 'result\n',
    last: '',
    after: 'index'
  }, '换行后没有「前一个字符」');
  assert.deepEqual(mirrorParts('result\n', 7), {
    head: 'result\n',
    last: '',
    after: '\u200b'
  }, '以换行结尾时用零宽空格量出新的一行');
  assert.deepEqual(mirrorParts('', 0), {
    head: '',
    last: '',
    after: '\u200b'
  });
  assert.deepEqual(mirrorParts('aaa bbb ', 8), {
    head: 'aaa bbb',
    last: ' ',
    after: ''
  }, '末尾的空格可能悬挂在行尾：不加零宽空格，否则会被挤到不存在的新行');
  assert.deepEqual(mirrorParts('abc', 99), {
    head: 'ab',
    last: 'c',
    after: ''
  });
  assert.deepEqual(mirrorParts('a😀', 3), {
    head: 'a',
    last: '😀',
    after: ''
  }, '代理对不能拆开');
  assert.deepEqual(mirrorParts(null, 3), {
    head: '',
    last: '',
    after: '\u200b'
  });
});
test('自动换行处：按最近的操作选上一行行尾还是下一行行首', () => {
  const upstream = {
    left: 300,
    top: 17,
    height: 19
  };
  const downstream = {
    left: 14,
    top: 46,
    height: 19
  };
  const sameLine = {
    left: 120,
    top: 17,
    height: 19
  };
  assert.equal(pickCaret({
    upstream,
    downstream: sameLine
  }, {
    affinity: 'upstream'
  }), sameLine, '不在换行处就是后一个字符的左边缘');
  assert.equal(pickCaret({
    upstream,
    downstream
  }, null), downstream, '打字、Home：下一行行首');
  assert.equal(pickCaret({
    upstream,
    downstream
  }, {
    affinity: 'upstream'
  }), upstream, 'End / ⌘→：上一行行尾');
  assert.equal(pickCaret({
    upstream,
    downstream
  }, {
    pointerY: 25
  }), upstream, '点击上一行行尾后面的空白');
  assert.equal(pickCaret({
    upstream,
    downstream
  }, {
    pointerY: 52
  }), downstream, '点击下一行开头');
  assert.equal(pickCaret({
    upstream,
    downstream
  }, {
    goalX: 200
  }), upstream, '上下方向键从右边移过来，停在行尾');
  assert.equal(pickCaret({
    upstream,
    downstream
  }, {
    goalX: 14
  }), downstream, '从最左边移过来，停在行首');
  assert.equal(pickCaret({
    upstream,
    downstream: null
  }, null), upstream, '光标在末尾：只有前一个字符');
  assert.equal(pickCaret({
    upstream: null,
    downstream
  }, {
    affinity: 'upstream'
  }), downstream);
  assert.equal(pickCaret({
    upstream: null,
    downstream: null
  }, null), null);
});
test('只在有焦点、可编辑、没有选中文字时画光标', () => {
  const base = {
    focused: true,
    readOnly: false,
    disabled: false,
    selectionStart: 3,
    selectionEnd: 3
  };
  assert.equal(caretVisible(base), true);
  assert.equal(caretVisible({
    ...base,
    focused: false
  }), false);
  assert.equal(caretVisible({
    ...base,
    readOnly: true
  }), false);
  assert.equal(caretVisible({
    ...base,
    disabled: true
  }), false);
  assert.equal(caretVisible({
    ...base,
    selectionEnd: 5
  }), false, '选中一段时浏览器也不画光标');
  assert.equal(caretVisible({
    ...base,
    selectionStart: null,
    selectionEnd: null
  }), false);
  assert.equal(caretWidth(true), 2);
  assert.equal(caretWidth(false), 1);
});
test('每一行光标一样高：高度只取字体高度，不随行的位置变化', () => {
  // 16px 字号、行高 28.8px：每行文字区高约 19.1px，各行的纵坐标带不同的小数。
  const metrics = {
    clientWidth: 500,
    clientHeight: 400,
    pixelRatio: 2
  };
  const heights = [0, 1, 2, 3, 4, 5].map(line => caretBox({
    left: 60,
    top: 12 + 4.86 + line * 28.8,
    height: 19.08
  }, metrics).height);
  assert.equal(new Set(heights).size, 1, heights.join(','));
  assert.equal(heights[0], 19, '对齐到设备像素');
  const odd = caretBox({
    left: 60.3,
    top: 46.65,
    height: 19.08
  }, {
    ...metrics,
    pixelRatio: 1.25
  });
  assert.equal(odd.x * 1.25 % 1, 0, '横坐标落在设备像素上');
  assert.equal(odd.y * 1.25 % 1, 0);
});
test('滚动、裁切和行尾：只画输入框里看得见的那一段', () => {
  const metrics = {
    clientWidth: 300,
    clientHeight: 100,
    width: 2
  };
  assert.deepEqual(caretBox({
    left: 40,
    top: 130,
    height: 20
  }, {
    ...metrics,
    scrollTop: 100
  }), {
    x: 40,
    y: 30,
    width: 2,
    height: 20
  }, '减去滚动距离');
  assert.deepEqual(caretBox({
    left: 40,
    top: 90,
    height: 20
  }, metrics), {
    x: 40,
    y: 90,
    width: 2,
    height: 10
  }, '滚到下边缘时被裁掉一半');
  assert.deepEqual(caretBox({
    left: 40,
    top: 90,
    height: 20
  }, {
    ...metrics,
    scrollTop: 100
  }), {
    x: 40,
    y: 0,
    width: 2,
    height: 10
  }, '滚到上边缘时被裁掉一半');
  assert.equal(caretBox({
    left: 40,
    top: 10,
    height: 20
  }, {
    ...metrics,
    scrollTop: 50
  }), null, '整个滚出可见区域就不画');
  assert.equal(caretBox({
    left: 900,
    top: 10,
    height: 20
  }, metrics).x, 298, '行尾悬挂的空格超出宽度时贴着右边');
  assert.equal(caretBox({
    left: 40,
    top: 10,
    height: 20
  }, {
    ...metrics,
    scrollLeft: 100
  }).x, 0);
  assert.equal(caretBox(null, metrics), null);
  assert.equal(caretBox({
    left: 0,
    top: 0,
    height: 20
  }, {
    ...metrics,
    clientWidth: 0
  }), null, '输入框不可见（宽度 0）时不画');
  assert.deepEqual(caretBackground({
    x: 14,
    y: 17,
    width: 1,
    height: 19
  }), {
    position: '14px 17px',
    size: '1px 19px'
  });
  assert.deepEqual(caretBackground(null), {
    position: '0px 0px',
    size: '0px 0px'
  });
});
test('所有多行输入框都走 TextArea：不允许直接写 <textarea>（复制代码时临时建的隐藏输入框不算）', async () => {
  const files = (await readdir(new URL('../src/', import.meta.url))).filter(name => /\.(jsx|js|mjs)$/.test(name) && name !== 'TextArea.jsx');
  for (const name of files) {
    const code = await src(name);
    assert.doesNotMatch(code, /<textarea\b/, `${name} 里的多行输入框要换成 <TextArea>，否则 Safari 上光标每行高度不一`);
  }
  const component = await src('TextArea.jsx');
  assert.match(component, /caretColor = 'transparent'/, '原生光标透明');
  assert.match(component, /backgroundImage = 'linear-gradient\(currentColor,currentColor\)'/, '光标颜色跟随文字颜色');
  assert.match(component, /cache = null;\s*return hide\(''\);/, '量不出来时退回原生光标');
  assert.match(component, /needsCustomCaret\(\{/, '只在 WebKit 上启用');
  assert.match(component, /if \(dragging\) return hide\(''\);/, '拖放时恢复原生落点光标');
  assert.match(component, /disabled: el\.matches\(':disabled'\)/, '被外层 fieldset 禁用也算');
});
test('光标闪烁：a/b 两个同样的动画轮换；减少动态效果时不闪', async () => {
  const styles = await src('styles.css');
  for (const phase of ['a', 'b']) {
    assert.match(styles, new RegExp(`textarea\\[data-caret=${phase}\\]\\s*\\{\\s*animation:text-caret-blink-${phase} 1\\.06s steps\\(1,end\\) infinite`));
    assert.match(styles, new RegExp(`@keyframes text-caret-blink-${phase}\\s*\\{\\s*50%,100%\\s*\\{\\s*background-size:0 0`));
  }
  const reduced = [...styles.matchAll(/@media\(prefers-reduced-motion:reduce\)\s*\{([\s\S]*?)\n\}/g)].map(m => m[1]).join('\n');
  assert.match(reduced, /textarea\[data-caret=a\],textarea\[data-caret=b\]\s*\{\s*animation:none/);
});
