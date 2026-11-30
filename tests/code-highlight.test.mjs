import test from 'node:test';
import assert from 'node:assert/strict';
import { highlight, normalizeLanguage, guessLanguage, LANGUAGES } from '../src/code-highlight.mjs';
const TYPES = new Set(['keyword', 'string', 'escape', 'number', 'comment', 'doc', 'doc-tag', 'annotation', 'field', 'static', 'function', 'builtin', 'self', 'macro', 'tag', 'attr', 'attr-value', 'entity']);

// The colour of every character of `needle` (its n-th occurrence). Works per
// character so it does not care how adjacent tokens were merged.
function colourOf(code, lang, needle, n = 0) {
  const perChar = [];
  for (const token of highlight(code, lang)) for (let k = 0; k < token.text.length; k++) perChar.push(token.type);
  let at = -1;
  for (let k = 0; k <= n; k++) at = code.indexOf(needle, at + 1);
  assert.ok(at >= 0, `找不到第 ${n + 1} 个 ${needle}`);
  const kinds = new Set(perChar.slice(at, at + needle.length));
  return kinds.size === 1 ? [...kinds][0] : 'mixed:' + [...kinds].join('|');
}

// 报告里那道题的代码。期望值对照 IntelliJ 里同一段代码的实际着色。
const JAVA = `interface Com {
    void on();
}
class TV implements Com {
    void on() {
        System.out.println("打开电视");
    }
}
public class Test {
    public static void main(String[] args) {
        Com c = new TV();
        c.on();
    }
}`;
test('报告里的 Java：关键字、方法声明、静态字段、字符串，调用处保持默认色', () => {
  const expect = [['interface', 0, 'keyword'], ['Com', 0, null], ['void', 0, 'keyword'], ['on', 0, 'function'], ['class', 0, 'keyword'], ['TV', 0, null], ['implements', 0, 'keyword'], ['on', 1, 'function'], ['System', 0, null], ['out', 0, 'static'], ['println', 0, null], ['"打开电视"', 0, 'string'], ['public', 0, 'keyword'], ['static', 0, 'keyword'], ['main', 0, 'function'], ['String', 0, null], ['args', 0, null], ['new', 0, 'keyword'], ['TV', 1, null], ['on', 2, null]];
  for (const [needle, n, colour] of expect) assert.equal(colourOf(JAVA, 'java', needle, n), colour, `${needle}#${n}`);
});
test('Java：注解、文档注释与标签、普通注释、字符字面量、转义、数字、常量、this 字段', () => {
  const code = `/** 求和
 * @param a 第一个数
 */
@Override
public int sum(int a) { // 注释
    char c = '\\n';
    String s = "a\\tb";
    long big = 0xFFL + 3.14f;
    int max = Integer.MAX_VALUE + MAX_SIZE;
    return this.total + a; /* 块注释 */
}`;
  assert.equal(colourOf(code, 'java', '/** 求和'), 'doc');
  assert.equal(colourOf(code, 'java', '@param'), 'doc-tag');
  assert.equal(colourOf(code, 'java', '@Override'), 'annotation');
  assert.equal(colourOf(code, 'java', 'sum'), 'function');
  assert.equal(colourOf(code, 'java', '// 注释'), 'comment');
  assert.equal(colourOf(code, 'java', "'\\n'"), 'mixed:string|escape');
  assert.equal(colourOf(code, 'java', '\\t'), 'escape');
  assert.equal(colourOf(code, 'java', '0xFFL'), 'number');
  assert.equal(colourOf(code, 'java', '3.14f'), 'number');
  assert.equal(colourOf(code, 'java', 'MAX_VALUE'), 'static');
  assert.equal(colourOf(code, 'java', 'MAX_SIZE'), 'static');
  assert.equal(colourOf(code, 'java', 'total'), 'field');
  assert.equal(colourOf(code, 'java', '/* 块注释 */'), 'comment');
});
test('Java：import 里的包名不是字段，比较运算后面的调用不是声明', () => {
  const code = 'import java.util.List;\nif (a > b(c)) x = Map.Entry.comparingByKey();';
  assert.equal(colourOf(code, 'java', 'util'), null);
  assert.equal(colourOf(code, 'java', 'b'), null);
  assert.equal(colourOf(code, 'java', 'Entry'), null, '大写开头的是嵌套类型，不是字段');
  assert.equal(colourOf('List<String> names() {', 'java', 'names'), 'function');
  assert.equal(colourOf('int[] values() {', 'java', 'values'), 'function');
});
test('Python：def、self、内置函数、装饰器、文档字符串、f 字符串、注释，re.match 不当关键字', () => {
  const code = `@staticmethod
def greet(self, name):
    """打招呼"""
    print(f"你好 {name}")  # 注释
    return re.match(r"\\d+", name)`;
  assert.equal(colourOf(code, 'python', '@staticmethod'), 'annotation');
  assert.equal(colourOf(code, 'python', 'def'), 'keyword');
  assert.equal(colourOf(code, 'python', 'greet'), 'function');
  assert.equal(colourOf(code, 'python', 'self'), 'self');
  assert.equal(colourOf(code, 'python', '"""打招呼"""'), 'doc');
  assert.equal(colourOf(code, 'python', 'print'), 'builtin');
  assert.equal(colourOf(code, 'python', 'f"你好 {name}"'), 'string');
  assert.equal(colourOf(code, 'python', '# 注释'), 'comment');
  assert.equal(colourOf(code, 'python', 'match'), null);
  assert.equal(colourOf(code, 'python', 'r"\\d+"'), 'string', '原始字符串里的反斜杠不是转义');
});
test('SQL：关键字不分大小写，-- 注释，单引号里的两个单引号是转义，带引号的标识符不着色', () => {
  const code = `SELECT name, "order" FROM users where note = 'it''s' -- 注释\nselect 1;`;
  assert.equal(colourOf(code, 'sql', 'SELECT'), 'keyword');
  assert.equal(colourOf(code, 'sql', 'where'), 'keyword');
  assert.equal(colourOf(code, 'sql', 'select'), 'keyword');
  assert.equal(colourOf(code, 'sql', '"order"'), null);
  assert.equal(colourOf(code, 'sql', "'it''s'"), 'string');
  assert.equal(colourOf(code, 'sql', '-- 注释'), 'comment');
  assert.equal(colourOf(code, 'sql', 'name'), null);
});
test('C：预处理指令和头文件、main 声明、printf 调用、格式串里的转义', () => {
  const code = '#include <stdio.h>\nint main(void) {\n    printf("%d\\n", 42);\n}';
  assert.equal(colourOf(code, 'c', '#include'), 'macro');
  assert.equal(colourOf(code, 'c', '<stdio.h>'), 'string');
  assert.equal(colourOf(code, 'c', 'main'), 'function');
  assert.equal(colourOf(code, 'c', 'printf'), null);
  assert.equal(colourOf(code, 'c', '\\n'), 'escape');
  assert.equal(colourOf(code, 'c', '42'), 'number');
});
test('JavaScript：跨行模板字符串、正则字面量与除法、function 声明', () => {
  const code = 'function sum(a) {\n  const s = `第一行\n${a}`;\n  return a.replace(/"/g, "") / 2;\n}';
  assert.equal(colourOf(code, 'js', 'sum'), 'function');
  assert.equal(colourOf(code, 'js', '`第一行\n'), 'string');
  assert.equal(colourOf(code, 'js', '${'), 'keyword', '插值的定界符和 IDE 一样单独着色');
  assert.equal(colourOf(code, 'js', '/"/g'), 'string', '正则里的引号不能开启一个字符串');
  assert.equal(colourOf(code, 'js', '""'), 'string');
  assert.equal(colourOf(code, 'js', ' / '), null, '除号不是正则');
  assert.equal(colourOf(code, 'js', '2;'), 'mixed:number|', '除号后面的 2 仍是数字');
});
test('HTML：标签、属性、属性值、实体、注释，<script> 里按 JavaScript 着色', () => {
  const code = '<!-- 注释 -->\n<div class="box">a &amp; b</div>\n<script>const n = 1;</script>';
  assert.equal(colourOf(code, 'html', '<!-- 注释 -->'), 'comment');
  assert.equal(colourOf(code, 'html', '<div'), 'tag');
  assert.equal(colourOf(code, 'html', 'class'), 'attr');
  assert.equal(colourOf(code, 'html', '"box"'), 'attr-value');
  assert.equal(colourOf(code, 'html', '&amp;'), 'entity');
  assert.equal(colourOf(code, 'html', 'a '), null);
  assert.equal(colourOf(code, 'html', 'const'), 'keyword');
  assert.equal(colourOf(code, 'html', '1'), 'number');
});
test('Shell：变量、只在词首的 # 才是注释；JSON：键和值颜色不同', () => {
  const sh = 'echo "$HOME" a#b ${PATH} # 注释';
  assert.equal(colourOf(sh, 'bash', '${PATH}'), 'field');
  assert.equal(colourOf(sh, 'bash', 'a#b'), null);
  assert.equal(colourOf(sh, 'bash', '# 注释'), 'comment');
  const json = '{"name": "张三", "age": 3, "ok": true}';
  assert.equal(colourOf(json, 'json', '"name"'), 'field');
  assert.equal(colourOf(json, 'json', '"张三"'), 'string');
  assert.equal(colourOf(json, 'json', '3'), 'number');
  assert.equal(colourOf(json, 'json', 'true'), 'keyword');
});
test('语言名：别名归一，没写返回 null 以便猜测，写了但不认识就不着色', () => {
  assert.equal(normalizeLanguage('Java'), 'java');
  assert.equal(normalizeLanguage('py3'), 'python');
  assert.equal(normalizeLanguage('c++'), 'cpp');
  assert.equal(normalizeLanguage('java title="T.java"'), 'java');
  assert.equal(normalizeLanguage(''), null);
  assert.equal(normalizeLanguage(undefined), null);
  assert.equal(normalizeLanguage('text'), 'plain');
  assert.equal(normalizeLanguage('matlab'), 'plain');
  assert.deepEqual(highlight('if x then y', 'matlab'), [{
    type: null,
    text: 'if x then y'
  }], '作者说了是什么语言，就不能替他猜');
});
test('没写语言时只猜有把握的情形，猜不出来就不着色', () => {
  assert.equal(guessLanguage(JAVA), 'java');
  assert.equal(guessLanguage('def f(x):\n    return x'), 'python');
  assert.equal(guessLanguage('SELECT * FROM t;'), 'sql');
  assert.equal(guessLanguage('#include <iostream>\nint main() { std::cout << 1; }'), 'cpp');
  assert.equal(guessLanguage('#include <stdio.h>\nint main() {}'), 'c');
  assert.equal(guessLanguage('<div>\n</div>'), 'markup');
  assert.equal(guessLanguage('{"a": 1}'), 'json');
  assert.equal(guessLanguage('const a = 1;'), 'javascript');
  assert.equal(guessLanguage('打开电视'), null);
  assert.equal(guessLanguage('1 2 3\n4 5 6'), null);
  assert.deepEqual(highlight('打开电视'), [{
    type: null,
    text: '打开电视'
  }]);
});

// 最重要的性质：高亮只给字符上色，绝不改变代码本身。学生靠读这段代码答题。
// 用确定性的伪随机输入去撞各种半截的字符串、注释、标签和转义。
function* cases(seed, count) {
  let state = seed;
  const random = () => {
    state = state + 0x6d2b79f5 | 0;
    let t = Math.imul(state ^ state >>> 15, 1 | state);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
  const pieces = ['"', "'", '`', '\\', '/', '*', '#', '@', '$', '{', '}', '(', ')', '[', ']', '<', '>', '&', ';', ':', '.', '-', '=', '!', '?', '\n', '\r', '\r\n', ' ', '\t', 'a', 'Z', '_', '0', '9', 'x', '中', '文', '😀', 'if', 'class', 'def', 'void', 'this', 'self', 'SELECT', '/*', '*/', '//', '///', '/**', '"""', "'''", '<!--', '-->', '<script>', '</script>', '<div a="b">', '&amp;', 'r"', 'f"', '${', '#include', '0x1F', '1e5', '.5', '@Override', '--', 'Foo.BAR', 'a.b(', '\\u0041', "'\\''", '\\😀', '`${', '$(', '<<EOF', 'EOF', '@"', 'R"(', ')"', '++', 'İ'];
  for (let n = 0; n < count; n++) {
    let text = '';
    const length = Math.floor(random() * 60);
    for (let k = 0; k < length; k++) text += pieces[Math.floor(random() * pieces.length)];
    yield text;
  }
}
test('任何输入、任何语言：拼回来逐字等于原文，没有空 token，相邻 token 类型不同', () => {
  const languages = [...LANGUAGES, 'plain', 'unknown-language', undefined];
  let checked = 0;
  for (const lang of languages) {
    for (const code of cases(lang ? lang.length * 7919 : 1, 1500)) {
      const tokens = highlight(code, lang);
      assert.equal(tokens.map(t => t.text).join(''), code, `${lang}: ${JSON.stringify(code)}`);
      tokens.forEach((token, k) => {
        assert.ok(token.text.length > 0, `${lang}: 空 token`);
        // 一个字符的两半分进两个 span，浏览器会显示成替换符。
        assert.doesNotMatch(token.text, /^[\uDC00-\uDFFF]/, `${lang}: token 以低位代理开头 ${JSON.stringify(code)}`);
        assert.doesNotMatch(token.text, /[\uD800-\uDBFF]$/, `${lang}: token 以高位代理结尾 ${JSON.stringify(code)}`);
        assert.ok(token.type === null || TYPES.has(token.type), `${lang}: 未知类型 ${token.type}`);
        if (k) assert.notEqual(token.type, tokens[k - 1].type, `${lang}: 相邻同类 token 没有合并`);
      });
      checked++;
    }
  }
  assert.ok(checked > 30000);
});
test('超长代码不着色但原样显示', () => {
  const code = 'int a;\n'.repeat(40000);
  assert.deepEqual(highlight(code, 'java'), [{
    type: null,
    text: code
  }]);
});

// —— 以下各条对应对抗式审查找到的问题，修之前每条都会让后面整段代码显示错 ——

test('嵌套模板字符串：插值里的代码按代码着色，结束标签里的 / 不会被当成正则', () => {
  const code = 'function render(items) {\n  return `<ul>${items.map(item => `<li>${item.name}</li>`).join("")}</ul>`;\n}\n// 问：输出什么？\nconsole.log(render([{ name: "a" }]));';
  assert.equal(colourOf(code, 'js', '// 问：输出什么？'), 'comment', '注释不能被染成字符串');
  assert.equal(colourOf(code, 'js', 'console'), null);
  assert.equal(colourOf(code, 'js', 'map'), null, '插值里的调用是代码');
  assert.equal(colourOf(code, 'js', '<li>'), 'string');
  assert.equal(colourOf(code, 'js', '</ul>'), 'string');
});
test('C# 逐字字符串和 Kotlin 原始字符串里没有转义；Java 文本块里有', () => {
  assert.equal(colourOf('Console.WriteLine(@"Line1\\nLine2");', 'csharp', '@"Line1\\nLine2"'), 'string');
  const path = 'string dir = @"C:\\Users\\"; Console.WriteLine(dir + "x"); // print';
  assert.equal(colourOf(path, 'csharp', 'Console'), null, '以 \\ 结尾的逐字字符串不能吞掉后面的代码');
  assert.equal(colourOf(path, 'csharp', '// print'), 'comment');
  assert.equal(colourOf('var s = @"a ""b\\n"" c";', 'csharp', '@"a ""b\\n"" c"'), 'string', '"" 之后仍是逐字字符串');
  assert.equal(colourOf('val s = """a\\tb"""', 'kotlin', '"""a\\tb"""'), 'string');
  assert.equal(colourOf('String s = """a\\tb""";', 'java', '\\t'), 'escape');
});
test('C++ 原始字符串整段是字符串，里面的引号和反斜杠不起作用', () => {
  const code = 'auto s = R"(a "quoted" \\ path)";\nint z = 1;';
  assert.equal(colourOf(code, 'cpp', 'R"(a "quoted" \\ path)"'), 'string');
  assert.equal(colourOf(code, 'cpp', 'int'), 'keyword');
  const delimited = 'auto s = R"x(a )" still)x";\nint k;';
  assert.equal(colourOf(delimited, 'cpp', 'R"x(a )" still)x"'), 'string');
});
test('没写语言、以 export 开头的代码按 JavaScript 猜，注释里的撇号不吞代码', () => {
  const code = "export const a = 1; // it's fine\nconst b = 2;";
  assert.equal(guessLanguage(code), 'javascript');
  assert.equal(colourOf(code, undefined, 'const', 1), 'keyword');
  assert.equal(guessLanguage("import { x } from './x.js';\nx();"), 'javascript');
  assert.equal(guessLanguage('export PATH=/usr/bin:$PATH\necho ok'), 'shell');
});
test("Shell：heredoc 正文、\\' 和 $'…' 里的撇号都不会开出吞掉后面各行的字符串", () => {
  const here = "cat <<EOF\nit's here\nEOF\necho done";
  assert.equal(colourOf(here, 'bash', "it's here\n"), 'string');
  assert.equal(colourOf(here, 'bash', 'echo'), null);
  const tabbed = "cat <<-'END'\n\tdon't\n\tEND\nls";
  assert.equal(colourOf(tabbed, 'bash', 'ls'), null);
  assert.equal(colourOf("echo it\\'s; ls -l", 'bash', 'ls'), null);
  assert.equal(colourOf("echo $'a\\tb' x", 'bash', '\\t'), 'escape');
  assert.equal(colourOf("echo $'a\\tb' x", 'bash', ' x'), null);
  assert.equal(colourOf("echo 'one\nls", 'bash', 'ls'), null, '没闭合的单引号只到行尾');
});
test('Shell："$(…)" 里的命令按代码着色，内层引号是字符串', () => {
  const code = 'out="$(echo "inner" | tr a-z A-Z)"\necho "$out"';
  assert.equal(colourOf(code, 'bash', '"inner"'), 'string');
  assert.equal(colourOf(code, 'bash', 'tr'), null);
  assert.equal(colourOf(code, 'bash', '$('), 'keyword');
});
test('JavaScript：i++ 之后的 / 是除号，同一行的 // 注释仍是注释', () => {
  const code = 'let a = i++ / 2; // half\nlet b = j-- / 3;';
  assert.equal(colourOf(code, 'js', '// half'), 'comment');
  assert.equal(colourOf(code, 'js', ' / '), null);
  assert.equal(colourOf(code, 'js', ' / ', 1), null);
});
test('HTML：<script> 里有小写后变长的字符时，结束标签位置不偏', () => {
  const code = '<script>var s = "İİİİİİİİİ";</script>\n<p class="a">hi</p>';
  assert.equal(colourOf(code, 'html', '</script'), 'tag');
  assert.equal(colourOf(code, 'html', 'class'), 'attr');
});
test('转义后面跟 emoji 时不拆开这个字符', () => {
  for (const [code, lang] of [['"\\😀"', 'java'], ['x = "\\𠀀"', 'python'], ['`\\😀`', 'js']]) {
    for (const token of highlight(code, lang)) {
      assert.doesNotMatch(token.text, /^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/, `${lang}: ${JSON.stringify(token)}`);
    }
  }
});
test('病态输入的耗时随长度线性增长：大量空行、满行未闭合的 [', () => {
  const time = fn => {
    const start = performance.now();
    fn();
    return performance.now() - start;
  };
  // 题干上限 1 万、解析上限 2 万字符；AI 回复可能更长
  const blank = time(() => highlight('\n'.repeat(40000) + 'x'));
  assert.ok(blank < 200, `4 万个空行猜语言用了 ${blank.toFixed(0)}ms`);
  const indented = time(() => highlight('    \n'.repeat(8000) + 'x'));
  assert.ok(indented < 200, `缩进空行用了 ${indented.toFixed(0)}ms`);
  const brackets = time(() => highlight('(/['.repeat(20000), 'js'));
  assert.ok(brackets < 500, `6 万字符的 (/[ 用了 ${brackets.toFixed(0)}ms`);
});
test('插值嵌套极深也不会爆栈', () => {
  const deep = '`${'.repeat(5000) + 'x' + '}`'.repeat(5000);
  assert.equal(highlight(deep, 'js').map(t => t.text).join(''), deep);
});
