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
  assert.match(chat, /!user && <span className="ai-chat-avatar"/, 'AI 一侧带头像');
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
  assert.match(chat, /typed && quoted \? quote\.prefix \+ text : text/, '只有手打的消息带上引用');
  assert.match(chat, /const quoted = Boolean\(quote\) && chat\.quotedFor != null && chat\.quotedFor === questionId;/, '引用只属于引用时那道题');
  assert.match(chat, /quotedFor != null && quotedFor !== questionId\) chats\.update\(bankId, \{\s*quotedFor: null/, '换题后引用失效');
  assert.match(chat, /clear: typed \? \{\s*draft: '',\s*quotedFor: null\s*\}/, '发完清空输入框、取消引用');
  assert.match(chat, /aria-label="取消引用"/);
});
test('发送后滚动区域顶部对齐刚发的提问，回复到达后也不跳到最底部', () => {
  const send = chat.slice(chat.indexOf('function send('), chat.indexOf('function startEdit'));
  assert.match(send, /anchor\.current = started\.index;/, '发出时锚定这条提问');
  assert.match(chat, /lastIndexOf\('user'\);\s*anchor\.current = last >= 0 \? last : null;/, '回复到达后仍锚定最后一条提问');
  assert.doesNotMatch(chat, /list\.scrollTop = list\.scrollHeight;\s*\}, \[messages, sending\]\)/, '不再每次都滚到最底部');
  assert.match(chat, /className="ai-chat-spacer"/, '下面内容不够时用占位把提问顶上去');
  assert.match(chat, /list\.scrollTop = top - padding;/);
});
test('发送按钮和输入框一样高', () => {
  assert.match(rule(styles, '.ai-chat-compose'), /align-items:stretch/);
  assert.match(rule(styles, '.ai-chat-compose .primary,.ai-chat-compose .ai-chat-stop'), /align-self:stretch/, '换成「停止」时也一样高');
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
  const settle = chat.slice(chat.indexOf('const settle = outcome'), chat.indexOf('if (run.outcome)'));
  assert.match(settle, /if \(outcome\.error\) \{\s*(\/\/.*\s*)*anchor\.current = run\.edit \? run\.index : 'end';\s*setMessages\(run\.previous\);/, '停止或失败：回到发出前的对话；修改时回到修改框那条');
  const effect = chat.slice(chat.indexOf('useLayoutEffect(() => {'), chat.indexOf('if (!bankId) return null;'));
  assert.match(effect, /if \(target === 'end'\) \{\s*if \(spacer\) \{\s*setSpacer\(0\);/, '回到末尾时先清掉占位');
});
test('引用加上后不超过服务端的 2000 字上限；引用按钮可以再点一次取消，× 取消后光标回到输入框', () => {
  assert.match(chat, /maxLength=\{quoted \? MAX_MESSAGE - quote\.prefix\.length : MAX_MESSAGE\}/);
  assert.match(chat, /if \(message\.length > MAX_MESSAGE\)/);
  assert.match(chat, /setQuoted\(!quoted\)/, 'aria-pressed 的按钮要真能切换');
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
test('等回复时发送按钮变成「停止」；自己的每条提问都能修改后重新生成', () => {
  assert.match(chat, /\{sending \? <button type="button" className="secondary ai-chat-stop" onClick=\{\(\) => chats\.stop\(bankId\)\}>/);
  assert.match(chat, /signal\n?\s*\}\);/, '请求带上 signal，停止才能真的断开');
  const edit = chat.slice(chat.indexOf('function sendEdit'), chat.indexOf('async function clear'));
  assert.match(edit, /editAt: editing\.at/, '按时间戳告诉服务端替换哪一条');
  assert.match(edit, /restore: \{\s*editing: \{/, '没得到回答时修改框带着改好的文字回来');
  assert.match(chat, /user && m\.at && !m\.pending && !sending && <button type="button" className="ai-chat-edit-button"/, '只有存下的提问能改，等回复时不能改');
  assert.match(chat, /e\.key === 'Escape'\) \{[^}]*e\.stopPropagation\(\);/, 'Esc 只关修改框，不关整个弹窗');
  assert.match(rule(styles, '.ai-chat-edit-button'), /order:-1/, '修改按钮在气泡左侧');
});
test('草稿、引用、修改中的提问和等待中的回复都放在组件外：关掉 AI 解析再打开还在', () => {
  assert.match(chat, /const chats = createChatStore\(\);/, '在模块里，不随组件卸载');
  assert.match(chat, /useSyncExternalStore\(chats\.subscribe, \(\) => chats\.get\(bankId\)\)/);
  assert.doesNotMatch(chat, /useState\(''\)/, '草稿不能放回组件的 state');
  assert.match(chat, /const waiting = chats\.get\(bankId\)\.run;\s*if \(waiting\) \{/, '重新打开时接着显示正在等的那条');
});
test('错题集「包含收藏题目」在哪里保存，错题数都跟着刷新', () => {
  const save = main.slice(main.indexOf('const saveSettings'), main.indexOf('};', main.indexOf('const saveSettings')));
  assert.match(save, /\(?data\.wrongIncludesBookmarked === true\)? !== before\) void refresh\(\)/, '设置页、错题集页保存都经过这里');
});
test('修改提问：按原来那道题提问，作答和字母只跟着屏幕上那道题；带上看到的最后一条；输入法确认的回车不发送', () => {
  assert.match(chat, /questionId: m\.questionId \?\? null,/, '记下这条提问当时在看的题');
  assert.match(chat, /\.\.\.\(attemptId && asked === questionId \? \{/, '别的题不带屏幕上这道题的作答');
  assert.match(chat, /\.\.\.\(optionLabels && asked === questionId \? \{/);
  assert.match(chat, /lastAt: messages\.at\(-1\)\?\.at \?\? null/, '别的页面加了新对话时服务端拒绝，而不是一起删掉');
  assert.match(chat, /const composing = e => e\.nativeEvent\.isComposing \|\| e\.keyCode === 229;/, 'Safari 确认候选词的回车 keyCode 是 229');
  assert.doesNotMatch(chat, /!e\.nativeEvent\.isComposing\)/, '两个输入框都用 composing()');
  assert.match(chat, /clientId: newAttemptId\(\)/, 'HTTP 部署上没有 crypto.randomUUID');
  assert.match(chat, /'\?settled'/, '停止后的重新读取等正在写的那一轮');
});
test('练习页按 autoNextApplies / canRetryQuestion 决定自动下一题和重答按钮，三处重答入口用同一个条件', () => {
  assert.match(practice, /const activeAuto = autoNextApplies\(\{/);
  assert.match(practice, /const retryable = !memorizing && canRetryQuestion\(\{/);
  assert.match(practice, /\{result && retryable && <button className="secondary"[^>]*onClick=\{retryQuestion\}>/, '电脑端「重新作答」');
  assert.match(practice, /: retryable && <button className="text-button"[^>]*onClick=\{retryQuestion\}>/, '手机端「重答」');
  assert.match(practice, /onRetry=\{isMobile && retryable \? retryQuestion : null\}/, '主观题');
  assert.doesNotMatch(practice, /resumeBank && <button/, '不再只限按题库练习');
  assert.match(practice, /config\.mode === 'bookmarked' \? '收藏复习时暂停自动跳题。'/);
});
