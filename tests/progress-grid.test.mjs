import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

// 练习进度的格子和统计卡片在浏览器里按多种宽度、三档字号实测过尺寸；
// 这里守住那些尺寸赖以成立的规则，免得以后被改回去。
const css = await readFile(new URL('../src/styles.css', import.meta.url), 'utf8');
const sidebarCss = await readFile(new URL('../src/practice-sidebar.css', import.meta.url), 'utf8');
const practice = await readFile(new URL('../src/Practice.jsx', import.meta.url), 'utf8');
const escape = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// 某个 @media / @container 块的内容（可能有多个同名块）。
function blocks(atRule) {
  const out = [];
  const head = new RegExp(escape(atRule) + '\\s*\\{', 'g');
  for (const m of css.matchAll(head)) {
    let depth = 1;
    let i = m.index + m[0].length;
    const start = i;
    while (depth && i < css.length) {
      if (css[i] === '{') depth++; else if (css[i] === '}') depth--;
      i++;
    }
    out.push(css.slice(start, i - 1));
  }
  return out;
}
// 顶层（不在任何 @ 块里）的规则。
function topLevel(text = css) {
  let out = '';
  let depth = 0;
  let inAt = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '@' && depth === 0) inAt = true;
    if (c === '{') depth++;
    if (!inAt) out += c;
    if (c === '}') {
      depth--;
      if (depth === 0 && inAt) inAt = false;
    }
  }
  return out;
}
function declarations(text, selector) {
  const m = text.match(new RegExp('(?:^|[}\\s])' + escape(selector) + '\\s*\\{([^}]*)\\}'));
  return m?.[1] ?? null;
}
test('桌面侧栏一行 5 个', () => {
  assert.match(declarations(topLevel(), '.question-type-group .question-dots'), /grid-template-columns:\s*repeat\(5,/);
  assert.match(declarations(topLevel(), '.question-dots'), /grid-template-columns:\s*repeat\(5,/);
});
test('一行 5 个时题号给右下角图标让位，图标随字号缩放，且只作用于桌面', () => {
  const [desktop] = blocks('@media(min-width:761px)').filter(b => b.includes('.practice-navigation .question-type-group .question-dots button'));
  assert.ok(desktop, '缺少桌面端的题号让位规则');
  assert.match(declarations(desktop, '.practice-navigation .question-type-group .question-dots button'), /padding-bottom:\s*[0-9.]+em/);
  assert.match(declarations(desktop, '.practice-navigation .question-type-group .question-dots button svg'), /width:\s*[0-9.]+em/);
});
test('窄侧栏配特大字号放不下 5 个时退回 4 列，阈值用 rem 以便跟着字号走', () => {
  assert.match(declarations(topLevel(), '.practice-viewport-sidebar>.practice-navigation'), /container-type:\s*inline-size/);
  const [fallback] = blocks('@container (max-width:9.5rem)');
  assert.ok(fallback, '缺少按容器宽度退回 4 列的规则');
  assert.match(declarations(fallback, '.practice-viewport-sidebar .question-type-group .question-dots'), /repeat\(4,/);
});
test('手机答题卡一行 5 个，格子区限宽靠右，不随屏宽无限变大', () => {
  const phone = blocks('@media(max-width:760px)').join('\n');
  assert.match(declarations(phone, '.question-type-group .question-dots'), /repeat\(5,/);
  assert.match(declarations(phone, '.practice-sheet .question-type-group .question-dots'), /repeat\(5,/);
  const groups = declarations(phone, '.practice-sheet .practice-progress-body>.question-type-groups');
  assert.match(groups, /max-width:\s*[0-9.]+rem/);
  assert.match(groups, /margin-left:\s*auto/);
});
test('答题卡够宽时左侧显示统计卡片、右侧是格子；太窄时卡片不显示', () => {
  assert.match(declarations(topLevel(), '.practice-stat-cards'), /display:\s*none/, '默认（含桌面侧栏）不显示');
  const phone = blocks('@media(max-width:760px)').join('\n');
  assert.match(declarations(phone, '.practice-sheet .practice-navigation'), /container-type:\s*inline-size/);
  const [wide] = blocks('@container (min-width:24rem)');
  assert.ok(wide, '缺少按答题卡宽度显示卡片的规则');
  assert.match(declarations(wide, '.practice-sheet .practice-progress-body'), /grid-template-columns:\s*minmax\([^)]*\)\s+minmax\(0,\s*[0-9.]+rem\)/, '左卡片、右格子');
  assert.match(declarations(wide, '.practice-sheet .practice-stat-cards'), /display:\s*grid/);
  for (const label of ['正确率', '错误率', '答对', '答错']) assert.ok(practice.includes(`<dt>${label}</dt>`), `缺少 ${label} 卡片`);
});
test('桌面侧栏里新加的外层不生成盒子，侧栏的弹性布局照旧', () => {
  assert.match(declarations(topLevel(), '.practice-progress-body'), /display:\s*contents/);
  // 侧栏让「除格子区外的直接子元素」不收缩；外层不生成盒子，这条规则对它无效，格子区仍能伸缩滚动。
  assert.match(sidebarCss, /\.practice-viewport-sidebar>\.practice-navigation>:not\(\.question-type-groups\)/);
});
