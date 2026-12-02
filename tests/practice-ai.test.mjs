import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

// 这一组守的是用户明确提出的界面要求。行为都在浏览器里实测过（亮/暗色、
// 1440/900/375px）；这里守住它们赖以成立的那几处代码，免得被改回去。
const read = name => readFile(new URL(`../src/${name}`, import.meta.url), 'utf8');
const [practice, chat, styles, sidebar, code, settings, main, home, ui] = await Promise.all(['Practice.jsx', 'AIChat.jsx', 'styles.css', 'practice-sidebar.css', 'code.css', 'SettingsPage.jsx', 'main.jsx', 'HomeDashboard.jsx', 'ui.jsx'].map(read));
// 同一个选择器可能分散在几处（定位一处、动画一处），合起来看。
const rule = (css, selector) => [...css.matchAll(new RegExp('(?:^|[}\\s])' + selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*\\{([^}]*)\\}', 'g'))].map(m => m[1]).join(';');
test('题库自带的解析作答后显示在题目卡片底部，不再只在弹窗里', () => {
  assert.match(practice, /\{!memorizing && result && <ReferenceContent reference=\{result\} \/>\}<\/section>/);
  const dialog = practice.slice(practice.indexOf('className="analysis-sheet ai-sheet"'), practice.indexOf('</PracticeSheet>', practice.indexOf('className="analysis-sheet ai-sheet"')));
  assert.doesNotMatch(dialog, /ReferenceContent/);
});
test('AI 解析是右侧练习进度下方一个只有图标和文字的绿色按钮', () => {
  assert.match(practice, /<PracticeSidebar>\s*\{progressPanel\}\s*\{aiAvailable && aiLaunch\}\s*<\/PracticeSidebar>/, '按钮排在练习进度之后');
  const launch = practice.slice(practice.indexOf('const aiLaunch'), practice.indexOf('</button>;', practice.indexOf('const aiLaunch')));
  assert.match(launch, /<Sparkles size=\{16\} \/>AI 解析/);
  assert.doesNotMatch(launch, /<small>|ChevronRight/, '按钮只要图标和文字');
  assert.match(rule(styles, '.ai-launch'), /background:var\(--accent\)/);
  assert.match(rule(sidebar, '.practice-side.practice-viewport-sidebar'), /flex-direction:column/, '侧栏纵向排列，按钮才能固定在进度下方');
  assert.match(rule(sidebar, '.practice-viewport-sidebar>.practice-navigation'), /flex:1/);
  assert.doesNotMatch(practice, /className="analysis-trigger/, '题目下方的旧入口已去掉');
});
test('弹窗背景毛玻璃虚化，里面只有 AI 对话；不再单独请求「生成解析」', () => {
  assert.match(rule(styles, '.practice-sheet::backdrop'), /backdrop-filter:blur\(1[0-9]px\)/);
  assert.match(practice, /title="AI 解析" onClose=\{closeAnalysis\}>\s*\{aiPanel\}/);
  assert.doesNotMatch(practice, /'\/ai\/analyze'/);
});
test('对话卡片：输入框固定在底部，右上方有「引用当前题目」「解析当前题目」，我在右、AI 在左', () => {
  assert.ok(chat.indexOf('ai-chat-list') < chat.indexOf('ai-chat-footer'), '消息区在上，输入区在下');
  assert.ok(chat.indexOf('ai-chat-quick') < chat.indexOf('ai-chat-compose'), '快捷按钮在输入框上方');
  assert.match(rule(styles, '.ai-chat-quick'), /justify-content:flex-end/, '靠右');
  assert.match(practice, /label: '解析当前题目'/);
  assert.match(practice, /quote=\{q \? quoteRequest\(q,/, '引用按钮拿到当前题目的出处');
  assert.match(chat, /引用当前题目/);
  assert.ok(chat.indexOf('引用当前题目\n') < chat.indexOf('{quickAction.label}'), '引用在左、解析在右');
  assert.match(rule(styles, '.ai-sheet .ai-chat-list'), /flex:1/, '消息区吃掉剩余高度，输入区才会贴底');
  assert.match(rule(styles, '.ai-chat-message.user'), /justify-content:flex-end/);
  assert.match(chat, /m\.role !== 'user' && <span className="ai-chat-avatar"/, 'AI 一侧带头像');
});
test('代码框亮色底不是纯白（放在白色卡片上会看不出边界），暗色另有一套', () => {
  const light = rule(code, '.code-block').match(/--code-bg:(#[0-9a-f]+)/i)?.[1];
  assert.ok(light && !/^#f{3}(f{3})?$/i.test(light), `亮色代码框底色 ${light}`);
  assert.match(rule(code, '[data-theme=dark] .code-block'), /--code-bg:#2b2b2b/i);
  assert.match(rule(code, '.code-block-head'), /background:var\(--code-head\)/);
});
test('HTTP 访问时设置页直接说明为什么不能安装', () => {
  assert.match(settings, /!window\.isSecureContext \?/);
  assert.match(settings, /当前通过 HTTP 访问/);
});
test('题库设置菜单弹出与收起都有动画；确认弹窗淡入', () => {
  assert.match(home, /usePresence\(menu,/);
  assert.match(home, /menuClosing \? ' closing' : ''/);
  assert.match(ui, /export function usePresence/);
  assert.match(rule(styles, '.bank-menu'), /animation:popup-in/);
  assert.match(rule(styles, '.bank-menu.closing'), /animation:popup-out/);
  assert.match(rule(styles, '.modal'), /animation:popup-in/);
});
test('所有页面切换都经过渐变；系统要求减少动态效果时不做', () => {
  const setPage = main.slice(main.indexOf('const setPage = useCallback'), main.indexOf('}, []);', main.indexOf('const setPage = useCallback')));
  assert.match(setPage, /document\.startViewTransition\(\(\) => flushSync/);
  assert.match(setPage, /prefers-reduced-motion: reduce/);
  assert.equal((main.match(/setPageState\(/g) || []).length, 2, '页面状态只能经由 setPage 改变，否则那次切换没有渐变');
  assert.match(styles, /::view-transition-old\(root\),::view-transition-new\(root\)/);
  assert.match(styles, /html:not\(\.view-transitions\) \.content\s*\{\s*animation:page-enter/);
  assert.match(styles, /@media\(prefers-reduced-motion:reduce\)\s*\{[^@]*\.bank-menu[^}]*animation:none/);
});
test('引用当前题目：输入框上方出现引用标签，发送时带上题号和题干开头，发完或换题就取消', () => {
  assert.ok(chat.indexOf('ai-chat-quote"') < chat.indexOf('ai-chat-compose'), '引用标签在输入框上方');
  assert.match(chat, /typed && quoted && quote \? quote\.prefix \+ text : text/, '只有手打的消息带上引用');
  assert.match(chat, /useEffect\(\(\) => setQuoted\(false\), \[questionId\]\)/, '换题后引用失效');
  assert.match(chat, /setDraft\(''\);\s*setQuoted\(false\);/, '发完取消引用');
  assert.match(chat, /aria-label="取消引用"/);
});
test('发送后滚动区域顶部对齐刚发的提问，回复到达后也不跳到最底部', () => {
  const send = chat.slice(chat.indexOf('async function send'), chat.indexOf('async function clear'));
  assert.match(send, /anchor\.current = index;/, '发出时锚定这条提问');
  assert.match(send, /lastIndexOf\('user'\);\s*anchor\.current = last >= 0 \? last : null;/, '回复到达后仍锚定最后一条提问');
  assert.doesNotMatch(chat, /list\.scrollTop = list\.scrollHeight;\s*\}, \[messages, sending\]\)/, '不再每次都滚到最底部');
  assert.match(chat, /className="ai-chat-spacer"/, '下面内容不够时用占位把提问顶上去');
  assert.match(chat, /list\.scrollTop = top - padding;/);
});
test('发送按钮和输入框一样高', () => {
  assert.match(rule(styles, '.ai-chat-compose'), /align-items:stretch/);
  assert.match(rule(styles, '.ai-chat-compose .primary'), /align-self:stretch/);
});
test('代码框一键复制：标签栏右侧的按钮，HTTP 访问时退回 execCommand', async () => {
  const rich = await read('RichText.jsx');
  assert.match(rich, /<CopyButton text=\{code\} \/>/, '复制的是原始代码，不是着色后的 HTML');
  assert.match(rich, /navigator\.clipboard && window\.isSecureContext/);
  assert.match(rich, /document\.execCommand\('copy'\)/, 'http://IP 访问时没有 navigator.clipboard');
  assert.match(rich, /area\.remove\(\)/, '用完的 textarea 要移除');
  assert.match(rule(code, '.code-block-head'), /justify-content:space-between/, '语言名在左，复制在右');
});
test('发送失败：回到对话末尾并去掉占位，不留下一大片空白', () => {
  const send = chat.slice(chat.indexOf('async function send'), chat.indexOf('async function clear'));
  const failure = send.slice(send.indexOf('catch (error)'));
  assert.match(failure, /anchor\.current = 'end';/);
  const effect = chat.slice(chat.indexOf('useLayoutEffect(() => {'), chat.indexOf('if (!bankId) return null;'));
  assert.match(effect, /if \(target === 'end'\) \{\s*if \(spacer\) \{\s*setSpacer\(0\);/, '回到末尾时先清掉占位');
});
test('引用加上后不超过服务端的 2000 字上限；引用按钮可以再点一次取消，× 取消后光标回到输入框', () => {
  assert.match(chat, /maxLength=\{quoted && quote \? MAX_MESSAGE - quote\.prefix\.length : MAX_MESSAGE\}/);
  assert.match(chat, /if \(message\.length > MAX_MESSAGE\)/);
  assert.match(chat, /setQuoted\(on => !on\)/, 'aria-pressed 的按钮要真能切换');
  const remove = chat.slice(chat.indexOf('className="ai-chat-quote-remove"'), chat.indexOf('</button>', chat.indexOf('className="ai-chat-quote-remove"')));
  assert.match(remove, /inputRef\.current\?\.focus\(\)/);
});
test('复制的兼容方式：textarea 放进打开的弹窗里（弹窗外是 inert，复制不到），以焦点判断成败，并还原焦点', async () => {
  const rich = await read('RichText.jsx');
  assert.match(rich, /origin\?\.closest\?\.\('dialog\[open\]'\) \?\? document\.body/);
  assert.match(rich, /document\.activeElement === area && document\.execCommand\('copy'\)/, '焦点没进 textarea 就算失败，不能谎报已复制');
  assert.match(rich, /active\.focus\(\{\s*preventScroll: true\s*\}\)/, '复制完把焦点还给原来的元素，下一次回车才不会变成提交');
  assert.match(rich, /const button = event\.currentTarget;\s*setState\(\(await copyText\(text, button\)\)/, 'await 之后 currentTarget 就没了');
  assert.match(rule(code, '.code-block-head'), /z-index:1/, '右侧渐隐不能盖住复制按钮');
});
