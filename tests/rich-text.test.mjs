import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { splitFences, inlineParts, mapOutsideFences, fencedBlocks } from '../server/rich-text.mjs';
import { questionSchema } from '../server/questions.mjs';
import { removePromptImage } from '../src/prompt-images.mjs';
import { promptParts } from '../src/prompt-images.mjs';

// The question that prompted this: a Java snippet fenced in the stem, shown
// with its backticks as literal text.
const REPORTED = '下列代码的运行结果是：\n\n```java\ninterface Com {\n    void on();\n}\nclass TV implements Com {\n    void on() {\n        System.out.println("打开电视");\n    }\n}\npublic class Test {\n    public static void main(String[] args) {\n        Com c = new TV();\n        c.on();\n    }\n}\n```';
test('报告里的题干：文字和 Java 代码块分开，代码逐字保留', () => {
  const segments = splitFences(REPORTED);
  assert.equal(segments.length, 2);
  assert.deepEqual(segments[0], {
    text: '下列代码的运行结果是：'
  });
  assert.equal(segments[1].lang, 'java');
  assert.equal(segments[1].code, REPORTED.split('```java\n')[1].replace(/\n```$/, ''));
  assert.ok(segments[1].code.includes('        System.out.println("打开电视");'), '缩进必须原样保留');
});
test('没有代码块的文字原样返回，连换行符都不动', () => {
  for (const text of ['', '普通题干', '第一行\r\n第二行', '只有一个 ` 反引号', '``两个``']) {
    assert.deepEqual(splitFences(text), [{
      text
    }]);
  }
  assert.deepEqual(splitFences(undefined), [{
    text: ''
  }]);
});
test('围栏遵循 CommonMark：~~~、更长的围栏、闭合要同种字符且不短于开头', () => {
  assert.deepEqual(splitFences('~~~py\nprint(1)\n~~~'), [{
    code: 'print(1)',
    lang: 'py'
  }]);
  // 四个反引号开头，里面的三个反引号是内容
  assert.deepEqual(splitFences('````md\n```\ninner\n```\n````'), [{
    code: '```\ninner\n```',
    lang: 'md'
  }]);
  // ~~~ 不能闭合 ``` 开头的块
  assert.deepEqual(splitFences('```\na\n~~~\nb\n```'), [{
    code: 'a\n~~~\nb',
    lang: ''
  }]);
  // 闭合行后面不能有别的字
  assert.deepEqual(splitFences('```\na\n``` x\nb\n```'), [{
    code: 'a\n``` x\nb',
    lang: ''
  }]);
});
test('信息串里带反引号的那一行不是围栏', () => {
  assert.deepEqual(splitFences('``` a ` b\ncode'), [{
    text: '``` a ` b\ncode'
  }]);
});
test('开头缩进不超过三格才算围栏，并按开头的缩进去掉内容的缩进', () => {
  assert.deepEqual(splitFences('  ```\n  a\n    b\n c\n  ```'), [{
    code: 'a\n  b\nc',
    lang: ''
  }]);
  assert.deepEqual(splitFences('    ```\n    a\n    ```'), [{
    text: '    ```\n    a\n    ```'
  }]);
});
test('没闭合的围栏一直到结尾——被截断的 AI 回复仍然显示成代码', () => {
  assert.deepEqual(splitFences('看这段：\n```js\nconst a = 1;\nconst b'), [{
    text: '看这段：'
  }, {
    code: 'const a = 1;\nconst b',
    lang: 'js'
  }]);
});
test('多个代码块之间的文字保留，围栏两侧的空行去掉', () => {
  const text = '第一段\n\n```c\nint a;\n```\n\n中间\n\n```\nb\n```\n\n结尾';
  assert.deepEqual(splitFences(text), [{
    text: '第一段'
  }, {
    code: 'int a;',
    lang: 'c'
  }, {
    text: '中间'
  }, {
    code: 'b',
    lang: ''
  }, {
    text: '结尾'
  }]);
});
test('Windows 换行在代码块里被统一成 \\n，空代码块也保留', () => {
  assert.deepEqual(splitFences('a\r\n```\r\nx\r\ny\r\n```'), [{
    text: 'a'
  }, {
    code: 'x\ny',
    lang: ''
  }]);
  assert.deepEqual(splitFences('```\n```'), [{
    code: '',
    lang: ''
  }]);
});
test('信息串整体保留，语言取第一个词由渲染端决定', () => {
  assert.equal(splitFences('```java title="Test.java"\nx\n```')[0].lang, 'java title="Test.java"');
});
test('行内代码：单反引号、包含反引号的双反引号、去掉一格内边距', () => {
  assert.deepEqual(inlineParts('调用 `c.on()` 输出'), [{
    text: '调用 '
  }, {
    code: 'c.on()'
  }, {
    text: ' 输出'
  }]);
  assert.deepEqual(inlineParts('``a`b``'), [{
    code: 'a`b'
  }]);
  assert.deepEqual(inlineParts('`` `x` ``'), [{
    code: '`x`'
  }]);
});
test('行内代码不跨行，落单的反引号原样保留', () => {
  assert.deepEqual(inlineParts('一个 ` 落单'), [{
    text: '一个 ` 落单'
  }]);
  assert.deepEqual(inlineParts('`第一行\n第二行`'), [{
    text: '`第一行\n第二行`'
  }]);
  assert.deepEqual(inlineParts('``'), [{
    text: '``'
  }]);
  assert.deepEqual(inlineParts('` `'), [{
    code: ' '
  }]);
});
test('题干图片标记只在代码块外生效，代码里的【图1】是代码本身', () => {
  const image = {
    src: 'data:image/png;base64,AA',
    alt: '甲'
  };
  const parts = promptParts({
    prompt: '看图：【图1】\n```\nString s = "【图1】";\n```',
    promptImages: [image]
  });
  assert.deepEqual(parts, [{
    text: '看图：'
  }, {
    image,
    index: 0
  }, {
    code: 'String s = "【图1】";',
    lang: ''
  }]);

  // 标记只出现在代码里：图片没有被引用，照旧追加到末尾
  const onlyInCode = promptParts({
    prompt: '```\n// 见【图1】\n```',
    promptImages: [image]
  });
  assert.deepEqual(onlyInCode, [{
    code: '// 见【图1】',
    lang: ''
  }, {
    image,
    index: 0
  }]);
});
test('不含代码的题干，图片拆分和以前完全一样', () => {
  const a = {
    src: 'a',
    alt: '甲'
  };
  const b = {
    src: 'b',
    alt: '乙'
  };
  assert.deepEqual(promptParts({
    prompt: '前【图2】中\n\n后【图1】',
    promptImages: [a, b]
  }), [{
    text: '前'
  }, {
    image: b,
    index: 1
  }, {
    text: '中\n\n后'
  }, {
    image: a,
    index: 0
  }]);
});

// 下面三条守的是浏览器里才看得见的行为，单元测试只能守住它们赖以成立的那一处代码。
test('代码框与题库、AI 回复的内容只以文本节点进入页面', async () => {
  for (const file of ['RichText.jsx', 'QuestionPrompt.jsx', 'ReferenceContent.jsx', 'AIChat.jsx']) {
    const source = await readFile(new URL(`../src/${file}`, import.meta.url), 'utf8');
    assert.doesNotMatch(source, /dangerouslySetInnerHTML|\.innerHTML\s*=|\.outerHTML\s*=|insertAdjacentHTML/, `${file} 不得把文本当 HTML 插入`);
  }
});
test('只有能横向滚动的代码框才截住左右方向键、才可聚焦；回车照常提交；左右滑动不切题', async () => {
  const navigation = await readFile(new URL('../src/usePracticeNavigation.js', import.meta.url), 'utf8');
  assert.match(navigation, /closest\('\.code-block pre'\)/);
  assert.match(navigation, /\(event\.key === 'ArrowLeft' \|\| event\.key === 'ArrowRight'\) && code\.scrollWidth > code\.clientWidth \+ 1 \? 'widget' : 'plain'/);
  assert.doesNotMatch(navigation, /closest\('[^']*\.code-block[,']/, '代码框不能整个算作 widget，否则点一下就让回车失灵');
  const block = await readFile(new URL('../src/RichText.jsx', import.meta.url), 'utf8');
  assert.match(block, /className="code-block" data-no-swipe/);
  assert.match(block, /tabIndex=\{overflow\.scrollable \? 0 : undefined\}/);
});
test('AI 答疑的弹性布局只给「正在思考」那一条，否则行内代码会把一段话拆碎', async () => {
  const css = await readFile(new URL('../src/styles.css', import.meta.url), 'utf8');
  assert.doesNotMatch(css, /\.ai-chat-message\.assistant p\s*\{[^}]*display:\s*flex/);
  assert.match(css, /\.ai-chat-message\.pending p\s*\{[^}]*display:\s*flex/);
});

// —— 题库文本用严格规则。以下每条都来自对抗式审查：宽松规则下它们会改掉题意 ——

test('题库：以 ``` 或 ~~~ 开头的普通句子、装饰分隔线、落单的 ``` 都保持原样', () => {
  for (const text of ['``` 和 ~~~ 都可以作为代码块的围栏吗？\n请说明理由。', '```是 Markdown 的什么语法？\n请简述。', '第一部分\n~~~~~~~~ 以下为程序题 ~~~~~~~~\n下列程序输出什么？\nA. 1', '~~~\n这是装饰\n~~~', '只有开头 ```\n```java\nint a;\n没有结尾']) assert.deepEqual(splitFences(text, {
    strict: true
  }), [{
    text
  }], text);
});
test('题库：正常的代码块照样识别，语言名可以带 + # 和属性', () => {
  assert.equal(splitFences(REPORTED, {
    strict: true
  })[1].lang, 'java');
  assert.deepEqual(splitFences('```c++\nint a;\n```', {
    strict: true
  }), [{
    code: 'int a;',
    lang: 'c++'
  }]);
  assert.deepEqual(splitFences('```c#\nvar a;\n```', {
    strict: true
  }), [{
    code: 'var a;',
    lang: 'c#'
  }]);
  assert.deepEqual(splitFences('```java title="T.java"\nint a;\n```', {
    strict: true
  }), [{
    code: 'int a;',
    lang: 'java title="T.java"'
  }]);
  assert.deepEqual(splitFences('```\nint a;\n```', {
    strict: true
  }), [{
    code: 'int a;',
    lang: ''
  }]);
});
test('题库：成对的单反引号是代码本身——模板字符串、命令替换、MySQL 标识符——题干原样显示', async () => {
  for (const text of ['执行 const s = `hello ${name}`; 输出什么？', 'Shell 中 `date` 与 $(date) 相同吗？', 'SELECT `name` FROM `t_user`']) {
    assert.deepEqual(splitFences(text, {
      strict: true
    }), [{
      text
    }]);
  }
  // 行内解析只给 AI 内容用：题干和参考解析的渲染路径上不能出现它
  const prompt = await readFile(new URL('../src/QuestionPrompt.jsx', import.meta.url), 'utf8');
  assert.doesNotMatch(prompt, /InlineText|inlineParts/);
  const rich = await readFile(new URL('../src/RichText.jsx', import.meta.url), 'utf8');
  assert.match(rich, /source = 'bank'/, '默认按题库处理');
  assert.match(rich, /ai \? <InlineText/, '行内代码只在 source="ai" 时解析');
  for (const [file, needle] of [['Practice.jsx', 'RichText source="ai" text={analysis.text}'], ['AIChat.jsx', 'RichText source="ai" text={m.content}'], ['ReferenceContent.jsx', '<RichText text={reference.explanation} />']]) {
    assert.ok((await readFile(new URL(`../src/${file}`, import.meta.url), 'utf8')).includes(needle), `${file} 用错了来源`);
  }
});
test('AI 回复仍按 CommonMark：~~~ 和没闭合的围栏都算代码', () => {
  assert.deepEqual(splitFences('~~~py\nprint(1)\n~~~'), [{
    code: 'print(1)',
    lang: 'py'
  }]);
  assert.equal(splitFences('看：\n```js\nconst a').at(-1).code, 'const a');
});
test('代码块位置指向原文：切出来的范围以围栏开头、以围栏结尾，换行符原样保留', () => {
  const source = '前\r\n```java\r\nint a;\r\n```\r\n后';
  const [block] = fencedBlocks(source, {
    strict: true
  });
  assert.equal(source.slice(block.start, block.end), '```java\r\nint a;\r\n```');
  assert.equal(mapOutsideFences(source, text => text.toUpperCase()), source.toUpperCase().replace('INT A;', 'int a;').replace('```JAVA', '```java'));
  assert.equal(mapOutsideFences(source, text => text), source, '不改写时逐字节不变');
});
test('【图N】：服务端校验只看代码块之外，和页面的认定一致', () => {
  const image = {
    src: 'data:image/png;base64,AA',
    alt: '甲'
  };
  const base = {
    type: 'single',
    options: [{
      id: 'A',
      text: '甲'
    }, {
      id: 'B',
      text: '乙'
    }],
    answer: 'A'
  };
  const inCode = questionSchema.safeParse({
    ...base,
    prompt: '看图【图1】\n```\nprint("【图3】")\n```',
    promptImages: [image]
  });
  assert.ok(inCode.success, '代码里的【图3】是代码，不要求有第 3 张图');
  const inText = questionSchema.safeParse({
    ...base,
    prompt: '看图【图3】\n```\nprint(1)\n```',
    promptImages: [image]
  });
  assert.ok(!inText.success, '代码块之外的标记仍然必须有对应图片');
});
test('【图N】：删除图片时只给代码块之外的标记重新编号，代码不被改写', () => {
  const a = {
    src: 'a',
    alt: '甲'
  };
  const b = {
    src: 'b',
    alt: '乙'
  };
  const question = {
    prompt: '```\ns = "【图2】"\n```\n先看【图1】再看【图2】',
    promptImages: [a, b]
  };
  const after = removePromptImage(question, 0);
  assert.equal(after.prompt, '```\ns = "【图2】"\n```\n先看再看【图1】');
  assert.deepEqual(after.promptImages, [b]);
});
test('前端用到的每个 server/ 模块都会被 Dockerfile 拷进前端构建阶段', async () => {
  const {
    readdir
  } = await import('node:fs/promises');
  const docker = await readFile(new URL('../Dockerfile', import.meta.url), 'utf8');
  const buildStage = docker.split(/^FROM .* AS runtime/m)[0];
  const needed = new Set();
  const root = new URL('../', import.meta.url).pathname;
  const visit = async (file, from) => {
    const text = await readFile(new URL(file, from), 'utf8');
    for (const m of text.matchAll(/from '(\.\.?\/[^']+\.mjs)'/g)) {
      const url = new URL(m[1], new URL(file, from));
      const relative = url.pathname.slice(root.length);
      if (relative.startsWith('server/') && !needed.has(relative)) {
        needed.add(relative);
        await visit(url.href, url.href);
      }
    }
  };
  const src = new URL('../src/', import.meta.url);
  for (const name of await readdir(src)) if (/\.(m?js|jsx)$/.test(name)) await visit(name, src);
  assert.ok(needed.has('server/rich-text.mjs') && needed.has('server/questions.mjs'), [...needed].join(', '));
  for (const file of needed) assert.match(buildStage, new RegExp(`COPY ${file.replace('.', '\\.')} `), `Dockerfile 构建阶段缺少 COPY ${file}`);
});
