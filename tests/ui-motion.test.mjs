import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

// 用户提出的手机端动效和布局要求。行为在无界面 Chrome 里按 375px 实测过（动画逐帧采样、
// 中途截图）；这里守住它们赖以成立的代码，免得被改回去。
const read = name => readFile(new URL(`../src/${name}`, import.meta.url), 'utf8');
const [styles, main, sheet, practice, auth, navigation] = await Promise.all(['styles.css', 'main.jsx', 'PracticeSheet.jsx', 'Practice.jsx', 'Auth.jsx', 'usePracticeNavigation.js'].map(read));
const rule = (css, selector) => [...css.matchAll(new RegExp('(?:^|[}\\s])' + selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*\\{([^}]*)\\}', 'g'))].map(m => m[1]).join(';');
// 后写的规则覆盖先写的：只看最后一处出现的位置之后有没有被别的规则改掉。
const lastIndex = (css, needle) => css.lastIndexOf(needle);
test('首页导航抽屉：从左上角菜单按钮处拉伸展开、收回，遮罩淡入淡出', () => {
  const closed = rule(styles, '.app-shell>.sidebar');
  assert.match(closed, /transform-origin:22px 22px/);
  assert.match(closed, /transform:scale\(/);
  assert.match(closed, /transition:transform/, '收起也要有过渡');
  assert.match(rule(styles, '.app-shell>.sidebar.visible'), /transition:transform \.4\ds cubic-bezier\(\.2,1\.2\d?,/, '展开带一点回弹');
  // 旧的宽度过渡规则（.sidebar { transition: width … }）曾把手机上的 transform 过渡整个盖掉。
  assert.ok(lastIndex(styles, '.app-shell>.sidebar  {') > lastIndex(styles, 'transition:width .24s ease,background .24s ease'), '拉伸规则必须写在旧的 transition 之后');
  assert.match(main, /className=\{'nav-backdrop' \+ \(mobileNav \? ' visible' : ''\)\}/, '遮罩常驻，才能淡出');
  assert.match(rule(styles, '.nav-backdrop.visible'), /opacity:1/);
});
test('练习页底部弹层：打开时从底边向上拉伸，从弹层里关闭时先收回再关', () => {
  assert.match(rule(styles, '.practice-sheet:not(.practice-sheet-resizable)[open]'), /animation:sheet-stretch/);
  assert.match(rule(styles, '.practice-sheet:not(.practice-sheet-resizable).closing'), /animation:sheet-collapse \.2s/);
  assert.match(sheet, /export const SHEET_CLOSE_MS = 200;/, '和样式里收回动画的时长一致');
  for (const call of ['onCancel', 'aria-label="关闭面板"']) {
    const at = sheet.indexOf(call);
    assert.ok(at > 0 && sheet.slice(at, at + 200).includes('requestClose'), `${call} 要走 requestClose`);
  }
  assert.match(sheet, /if \(!animated\) \{\s*onClose\(\);/, '桌面面板和减少动态效果时直接关');
});
test('底部悬浮栏：进入时从中间展开；中间按钮换状态时重新展开', () => {
  assert.match(rule(styles, '.mobile-answer-bar'), /animation:bar-stretch/);
  assert.match(practice, /<div className="mobile-bar-action" key=\{barMode\}>/);
  assert.match(rule(styles, '.mobile-bar-action'), /animation:action-stretch/);
});
test('所有拉伸动画和跟手切题的过渡在减少动态效果时都关闭', () => {
  const reduced = [...styles.matchAll(/@media\(prefers-reduced-motion:reduce\)\s*\{([\s\S]*?)\n\}/g)].map(m => m[1]).join('\n');
  for (const selector of ['.app-shell>.sidebar', '.practice-sheet[open]', '.practice-sheet.closing', '.mobile-answer-bar', '.mobile-bar-action', '.swipe-settling>.practice-main']) {
    assert.ok(reduced.includes(selector), `${selector} 在减少动态效果时要关闭`);
  }
  assert.match(navigation, /drag: reducedMotion \? null : drag\.current/, '减少动态效果时不跟手，松手直接切题');
});
test('手机滑动切题：卡片跟手，上一题/下一题的卡片贴在旁边', () => {
  assert.match(practice, /\{peeking && <QuestionPeek side="previous"/);
  assert.match(practice, /\{peeking && <QuestionPeek side="next"/);
  assert.match(rule(styles, '.swipe-dragging>.practice-main,.swipe-settling>.practice-main'), /transform:translateX\(var\(--drag,0px\)\)/);
  assert.match(rule(styles, '.is-practicing .practice-main'), /touch-action:pan-y/, '横向手势交给页面脚本，竖向仍是原生滚动');
  assert.match(rule(styles, '.is-practicing .practice-content'), /overflow-x:clip/, '移出屏幕的卡片不能撑出横向滚动条');
});
test('导航栏底部的退出登录靠右（电脑和手机）', () => {
  assert.match(rule(styles, '.sidebar .profile>button'), /margin-left:auto/);
  assert.doesNotMatch(rule(styles, '.sidebar .profile>button'), /margin-left:0/);
  assert.match(rule(styles, '.sidebar .profile>div'), /flex:1/);
});
test('登录页默认显示登录，不是注册', () => {
  assert.match(auth, /const \[register, setRegister\] = useState\(false\)/);
});
test('跟手切题的几处防护：拖动即暂停自动下一题；松手前题目已变就不再切；预览卡片和真卡片对齐', () => {
  const start = navigation.slice(navigation.indexOf('start() {'), navigation.indexOf('move(dx) {'));
  assert.match(start, /latest\.current\.onNavigationStart\?\.\(\)/, '答对后的自动下一题不能在拖动中途触发');
  assert.match(start, /--peek-top/);
  assert.match(rule(styles, '.swipe-peek'), /top:var\(--peek-top,0px\)/, '布局上方有内边距时，预览卡片要和真卡片同高');
  assert.match(navigation, /const stillHere = options\.questionId === state\.questionId && options\.enabled && !options\.blocked && !modalOpen\(\);/);
});
test('悬浮栏展开动画只保留起始帧：播完后不再裁剪阴影和键盘焦点框', () => {
  assert.match(rule(styles, '.mobile-answer-bar'), /animation:bar-stretch [^;]*backwards/);
  assert.match(rule(styles, '.mobile-bar-action'), /animation:action-stretch [^;]*backwards/);
});
test('AI 对话底部的输入框有自己的底色，和白色卡片区分开；聚焦时变回卡片色', () => {
  const box = rule(styles, '.ai-chat-compose textarea');
  assert.match(box, /background:color-mix\(in srgb,var\(--accent\) 5%,var\(--bg\)\)/);
  assert.doesNotMatch(box, /background:var\(--input\)/, '半透明白底放在白色卡片上看不出来');
  assert.match(rule(styles, '.ai-chat-compose textarea:focus'), /background:var\(--panel-solid\)/);
});
