// Syntax highlighting for code blocks, coloured like a JetBrains IDE.
//
// Hand-written rather than highlight.js or Prism: the Docker build installs
// with --frozen-lockfile, and an IDE's colouring only needs a handful of token
// classes — keyword, string, number, comment, annotation, field, declaration.
// The colours themselves live in code.css (IntelliJ Light and Darcula).
//
// Invariant, enforced by tests: the tokens' text concatenated is exactly the
// input. Highlighting may misjudge a token's kind; it must never drop, add or
// reorder a character, because the student is reading the code to answer.

const words = text => new Set(text.split(/\s+/).filter(Boolean));
const C_KEYWORDS = 'auto break case char const continue default do double else enum extern float for goto if inline int long register restrict return short signed sizeof static struct switch typedef union unsigned void volatile while bool true false NULL _Bool';
const C_TYPES = 'char double float int long short signed unsigned void bool _Bool';
const JS_KEYWORDS = 'break case catch class const continue debugger default delete do else export extends finally for function if import in instanceof let new return super switch this throw try typeof var void while with yield async await of static get set true false null undefined NaN Infinity';
const BASE = {
  keywords: new Set(),
  types: new Set(),
  declare: new Set(),
  lineComment: ['//'],
  block: true,
  quotes: ['"'],
  charQuote: false,
  escapes: true,
  fields: false,
  annotations: false
};
const define = spec => ({
  ...BASE,
  ...spec,
  keywords: words(spec.keywords || ''),
  types: words(spec.types || ''),
  declare: words(spec.declare || ''),
  builtins: spec.builtins ? words(spec.builtins) : null,
  selfWords: spec.selfWords ? words(spec.selfWords) : null
});
const LANGS = {
  java: define({
    keywords: 'abstract assert break case catch class const continue default do else enum extends final finally for goto if implements import instanceof interface native new package private protected public return static strictfp super switch synchronized this throw throws transient try volatile while var record yield sealed permits true false null boolean byte char double float int long short void',
    types: 'boolean byte char double float int long short void var',
    charQuote: true,
    triple: '"""',
    doc: true,
    fields: true,
    annotations: true
  }),
  kotlin: define({
    keywords: 'as break class continue do else false for fun if in interface is null object package return super this throw true try typealias typeof val var when while by catch constructor finally get import init set where abstract annotation companion const data enum external final infix inline inner internal lateinit open operator out override private protected public sealed suspend vararg',
    declare: 'fun',
    charQuote: true,
    triple: '"""',
    rawTriple: true,
    doc: true,
    fields: true,
    annotations: true
  }),
  scala: define({
    keywords: 'abstract case catch class def do else extends false final finally for forSome if implicit import lazy match new null object override package private protected return sealed super this throw trait try true type val var while with yield given using enum then',
    declare: 'def',
    charQuote: true,
    triple: '"""',
    rawTriple: true,
    doc: true,
    fields: true,
    annotations: true
  }),
  groovy: define({
    keywords: 'abstract as assert boolean break byte case catch char class const continue def default do double else enum extends false final finally float for goto if implements import in instanceof int interface long native new null package private protected public return short static super switch synchronized this throw throws trait transient true try void volatile while',
    types: 'boolean byte char double float int long short void def',
    declare: 'def',
    quotes: ['"', "'"],
    triple: '"""',
    doc: true,
    fields: true,
    annotations: true
  }),
  c: define({
    keywords: C_KEYWORDS,
    types: C_TYPES,
    charQuote: true,
    preprocessor: true,
    fields: true
  }),
  cpp: define({
    keywords: C_KEYWORDS + ' alignas alignof and asm catch class constexpr const_cast decltype delete dynamic_cast explicit export friend mutable namespace new noexcept not nullptr operator or private protected public reinterpret_cast static_assert static_cast template this thread_local throw try typeid typename using virtual wchar_t xor override final',
    types: C_TYPES + ' wchar_t auto',
    charQuote: true,
    preprocessor: true,
    rawStrings: true,
    fields: true
  }),
  csharp: define({
    keywords: 'abstract as base bool break byte case catch char checked class const continue decimal default delegate do double else enum event explicit extern false finally fixed float for foreach goto if implicit in int interface internal is lock long namespace new null object operator out override params private protected public readonly ref return sbyte sealed short sizeof stackalloc static string struct switch this throw true try typeof uint ulong unchecked unsafe ushort using virtual void volatile while var async await get set value yield record init',
    types: 'bool byte char decimal double float int long object sbyte short string uint ulong ushort void var',
    charQuote: true,
    docLine: '///',
    preprocessor: true,
    verbatim: true,
    fields: true
  }),
  javascript: define({
    keywords: JS_KEYWORDS,
    declare: 'function',
    quotes: ['"', "'"],
    template: true,
    regex: true,
    doc: true,
    fields: true,
    annotations: true,
    dollarId: true
  }),
  typescript: define({
    keywords: JS_KEYWORDS + ' abstract as any boolean declare enum implements interface keyof module namespace never number private protected public readonly require string symbol type unknown is infer satisfies override',
    declare: 'function',
    quotes: ['"', "'"],
    template: true,
    regex: true,
    doc: true,
    fields: true,
    annotations: true,
    dollarId: true
  }),
  go: define({
    keywords: 'break case chan const continue default defer else fallthrough for func go goto if import interface map package range return select struct switch type var true false nil iota bool byte complex64 complex128 error float32 float64 int int8 int16 int32 int64 rune string uint uint8 uint16 uint32 uint64 uintptr',
    declare: 'func',
    charQuote: true,
    template: true,
    rawTemplate: true,
    fields: true
  }),
  rust: define({
    keywords: 'as async await break const continue crate dyn else enum extern false fn for if impl in let loop match mod move mut pub ref return self Self static struct super trait true type unsafe use where while i8 i16 i32 i64 i128 isize u8 u16 u32 u64 u128 usize f32 f64 bool char str',
    declare: 'fn',
    charQuote: true,
    docLine: '///',
    fields: true
  }),
  swift: define({
    keywords: 'associatedtype class deinit enum extension fileprivate func import init inout internal let open operator private protocol public rethrows static struct subscript typealias var break case continue default defer do else fallthrough for guard if in repeat return switch where while as catch false is nil super self Self throw throws true try async await',
    declare: 'func',
    triple: '"""',
    fields: true,
    annotations: true
  }),
  php: define({
    keywords: 'abstract and array as break callable case catch class clone const continue declare default do echo else elseif empty enddeclare endfor endforeach endif endswitch endwhile extends final finally fn for foreach function global goto if implements include include_once instanceof insteadof interface isset list match namespace new or print private protected public readonly require require_once return static switch throw trait try unset use var while xor yield true false null',
    declare: 'function fn',
    caseInsensitive: true,
    lineComment: ['//', '#'],
    quotes: ['"', "'"],
    doc: true,
    dollarVars: true,
    fields: true
  }),
  dart: define({
    keywords: 'abstract as assert async await break case catch class const continue covariant default deferred do dynamic else enum export extends extension external factory false final finally for get hide if implements import in interface is late library mixin new null on operator part required rethrow return set show static super switch sync this throw true try typedef var void while with yield',
    types: 'void var dynamic',
    quotes: ['"', "'"],
    triple: '"""',
    doc: true,
    fields: true,
    annotations: true
  }),
  python: define({
    // match and case are soft keywords: colouring them would paint re.match.
    keywords: 'False None True and as assert async await break class continue def del elif else except finally for from global if import in is lambda nonlocal not or pass raise return try while with yield',
    declare: 'def',
    builtins: 'print len range int str float list dict set tuple bool type input open abs max min sum sorted enumerate zip map filter isinstance issubclass super object repr round hasattr getattr setattr iter next any all format id hash chr ord divmod pow reversed vars dir help Exception ValueError TypeError KeyError IndexError AttributeError StopIteration RuntimeError ZeroDivisionError',
    selfWords: 'self cls',
    lineComment: ['#'],
    block: false,
    python: true,
    annotations: true
  }),
  sql: define({
    keywords: 'select from where and or not in is null like between exists insert into values update set delete create table view index drop alter add column primary key foreign references constraint unique default check join inner left right full outer cross on as distinct group by having order asc desc limit offset union all case when then else end if begin commit rollback transaction grant revoke database schema procedure function trigger return returns declare cursor fetch open close int integer varchar char text date datetime timestamp decimal numeric float double boolean bigint smallint auto_increment serial true false top with recursive natural using replace truncate exec execute call',
    declare: 'function procedure',
    caseInsensitive: true,
    lineComment: ['--'],
    quotes: ["'"],
    escapes: false,
    quotedIds: ['"', '`']
  }),
  shell: define({
    keywords: 'if then else elif fi case esac for select while until do done in function time return export local readonly declare unset shift break continue exit source alias',
    lineComment: ['#'],
    hashNeedsSpace: true,
    block: false,
    quotes: ['"', "'"],
    rawQuote: "'",
    dollarVars: true,
    shell: true
  }),
  json: define({
    keywords: 'true false null',
    jsonKeys: true
  })
};
const ALIASES = {
  java: 'java',
  kotlin: 'kotlin',
  kt: 'kotlin',
  kts: 'kotlin',
  scala: 'scala',
  groovy: 'groovy',
  gradle: 'groovy',
  c: 'c',
  h: 'c',
  cpp: 'cpp',
  'c++': 'cpp',
  cc: 'cpp',
  cxx: 'cpp',
  hpp: 'cpp',
  hh: 'cpp',
  cs: 'csharp',
  csharp: 'csharp',
  'c#': 'csharp',
  js: 'javascript',
  javascript: 'javascript',
  jsx: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  node: 'javascript',
  ts: 'typescript',
  typescript: 'typescript',
  tsx: 'typescript',
  go: 'go',
  golang: 'go',
  rs: 'rust',
  rust: 'rust',
  swift: 'swift',
  php: 'php',
  dart: 'dart',
  py: 'python',
  python: 'python',
  python3: 'python',
  py3: 'python',
  sql: 'sql',
  mysql: 'sql',
  postgres: 'sql',
  postgresql: 'sql',
  pgsql: 'sql',
  plsql: 'sql',
  tsql: 'sql',
  sqlite: 'sql',
  oracle: 'sql',
  sh: 'shell',
  bash: 'shell',
  shell: 'shell',
  zsh: 'shell',
  json: 'json',
  jsonc: 'json',
  json5: 'json',
  html: 'markup',
  htm: 'markup',
  xhtml: 'markup',
  xml: 'markup',
  svg: 'markup',
  vue: 'markup',
  jsp: 'markup'
};

/**
 * The language named by a fence's info string ("java", "Python3 {title}").
 * null when nothing was named, so the caller may guess; 'plain' when
 * something was named that this file does not know — the author said what
 * it is, and guessing over them would be wrong more often than not.
 */
export function normalizeLanguage(info) {
  const word = String(info ?? '').trim().split(/[\s{,;]/)[0].toLowerCase();
  if (!word) return null;
  return ALIASES[word] || 'plain';
}

/**
 * A conservative guess for blocks fenced without a language, which is how
 * most imported banks write them. Only the unmistakable cases; anything else
 * stays uncoloured rather than coloured wrongly.
 */
export function guessLanguage(code) {
  // The opening of a block says what it is; looking further only costs time.
  // Indentation is matched as [ \t]* rather than \s*, because \s also matches
  // newlines and ^\s* then rescans every blank line from every line start.
  const s = String(code ?? '').slice(0, 4000);
  if (/^\s*<(?:!DOCTYPE\b|[a-zA-Z][\w:-]*[\s>/])/i.test(s)) return 'markup';
  if (/^[ \t]*#[ \t]*include\b/m.test(s)) return /\b(?:std::|cout|cin|namespace|template)\b|#\s*include\s*<(?:iostream|string|vector|map|algorithm)>/.test(s) ? 'cpp' : 'c';
  if (/\bConsole\.Write|^[ \t]*using[ \t]+System\b|^[ \t]*namespace[ \t]+[\w.]+[ \t]*[{;]/m.test(s)) return 'csharp';
  if (/\bSystem\.(?:out|err|in)\b|\bpublic\s+static\s+void\s+main\b|\b(?:public|private|protected)\s+(?:static\s+)?(?:final\s+)?(?:abstract\s+)?(?:class|interface|enum)\s|\bclass\s+\w+(?:<[^>]*>)?\s+(?:extends|implements)\s|^[ \t]*interface[ \t]+\w+[ \t]*(?:<[^>\n]*>)?[ \t]*(?:extends[ \t]+[\w<>, ]+)?\{/m.test(s)) return 'java';
  if (/^[ \t]*fun[ \t]+\w+[ \t]*\(|^[ \t]*val[ \t]+\w+[ \t]*[:=]/m.test(s)) return 'kotlin';
  if (/^[ \t]*package[ \t]+main\b|\bfmt\.Print/m.test(s)) return 'go';
  // Module syntax is JavaScript before it is anything else: `export` also
  // starts shell lines, and guessing shell here turns an apostrophe in a //
  // comment into a string that swallows the rest of the block.
  if (/^[ \t]*export[ \t]+(?:default|const|let|var|function|class|async|interface|type|enum)\b|^[ \t]*import[ \t].*[ \t]from[ \t]+['"]/m.test(s)) return 'javascript';
  const pythonish = /^[ \t]*def[ \t]+\w+[ \t]*\(.*\)[ \t]*(?:->.*)?:[ \t]*$|^[ \t]*(?:from[ \t]+[\w.]+[ \t]+)?import[ \t]+[\w.]+(?:[ \t]+as[ \t]+\w+)?[ \t]*$|^[ \t]*print[ \t]*\(|^[ \t]*(?:if|elif|for|while)[ \t].*:[ \t]*$|^[ \t]*class[ \t]+\w+(?:\(.*\))?:[ \t]*$/m;
  if (pythonish.test(s) && !/[;{][ \t]*$/m.test(s)) return 'python';
  if (/^[ \t]*(?:SELECT|INSERT[ \t]+INTO|UPDATE|DELETE[ \t]+FROM|CREATE[ \t]+(?:TABLE|VIEW|INDEX|DATABASE|PROCEDURE|FUNCTION|TRIGGER)|ALTER[ \t]+TABLE|DROP[ \t]+(?:TABLE|VIEW|INDEX|DATABASE))\b/im.test(s)) return 'sql';
  if (/\bconsole\.log\b|^[ \t]*(?:const|let)[ \t]+\w+[ \t]*=|^[ \t]*function[ \t]*\w*[ \t]*\(|\bdocument\.\w|=>[ \t]*[{(]/m.test(s)) return 'javascript';
  if (/^#!.*\b(?:ba|z)?sh\b|^[ \t]*(?:echo|sudo|cd|ls|chmod|chown|apt(?:-get)?|yum|grep|mkdir)[ \t]|^[ \t]*export[ \t]+[A-Za-z_]\w*=/m.test(s)) return 'shell';
  if (/^\s*[[{]/.test(s)) {
    try {
      JSON.parse(s);
      return 'json';
    } catch {
      // not JSON
    }
  }
  return null;
}
const SPACE = /[^\S\r\n]+/y;
const NUMBER = /(?:0[xX][\da-fA-F_]+|0[bB][01_]+|0[oO][0-7_]+|(?:\d[\d_]*(?:\.\d[\d_]*)?|\.\d[\d_]*)(?:[eE][+-]?\d[\d_]*)?)[a-zA-Z]*/y;
const IDENT = /[\p{L}_$][\p{L}\p{N}_$]*/uy;
const IDENT_NO_DOLLAR = /[\p{L}_][\p{L}\p{N}_]*/uy;
const CALL_NEXT = /[^\S\r\n]*\(/y;
const ANNOTATION = /@[\p{L}_][\p{L}\p{N}_.]*/uy;
const DOLLAR_VAR = /\$(?:\{[^}\n]*\}?|[\p{L}_][\p{L}\p{N}_]*|[0-9#?@*$!-])/uy;
const CHAR_LITERAL = /'(?:\\(?:u[\da-fA-F]{4}|x[\da-fA-F]{1,4}|[0-7]{1,3}|[^\r\n])|[^\\'\r\n])'/y;
// Bounded so that a line full of unclosed [ cannot make every / rescan it.
const REGEX_LITERAL = /\/(?![*/])(?:\\[^\r\n]|\[(?:\\[^\r\n]|[^\]\\\r\n]){0,256}\]|[^/\\\r\n[]){1,512}\/[a-z]{0,8}/y;
const PY_STRING_START = /[rRbBuUfF]{0,2}(?:'''|"""|'|")/y;
// The last alternative takes a whole surrogate pair, so "\😀" is not split
// between an escape span and a string span.
const ESCAPE = /\\(?:u\{[\da-fA-F]+\}|u[\da-fA-F]{4}|x[\da-fA-F]{2}|[0-7]{1,3}|[\uD800-\uDBFF][\uDC00-\uDFFF]|[\s\S])/g;
const DOC_TAG = /(^|[\s*])(@[A-Za-z][\w-]*)/g;
const JSON_KEY_NEXT = /[^\S\r\n]*:/y;
const EOL = /[\r\n]/g;
const PUNCT_PAIRS = ['->', '?.', '::', '=>', '++', '--'];
const CPP_RAW_STRING = /(?:u8|[uUL])?R"([^()\\\s]{0,16})\(/y;
const VERBATIM_STRING = /(?:\$@|@\$?)"/y;
const HEREDOC = /<<(-?)[ \t]*(['"]?)([A-Za-z_][\w-]*)\2/y;
// After these an operand is complete, so a following / divides.
const ENDS_OPERAND = /^(?:[)\]}]|\+\+|--)$/;
const FIELD_ACCESS = new Set(['.', '->', '?.']);
// Lines whose dotted names are packages, not field reads: `import java.util.List`.
const QUALIFIED_NAME_LINES = new Set(['import', 'package', 'using', 'namespace', 'use', 'from']);
const isConstantName = name => /^[A-Z][A-Z0-9_]*$/.test(name) && name.length > 1;
const isTypeName = name => /^[A-Z]/.test(name) && !isConstantName(name);

// Nested interpolation (`${`…`}`, "$(…)") is coloured by lexing the inner code
// again; past this depth the inner code is shown plain instead, so a hostile
// reply cannot exhaust the call stack.
const MAX_DEPTH = 6;
function lex(src, spec, depth = 0) {
  const out = [];
  let i = 0;
  let heredoc = null; // a << terminator waiting for the end of this line
  let lineStart = true; // nothing but indentation so far on this line
  let lineHead = null; // first word on the line
  let afterSpace = false;
  let prev = null; // previous significant token on this line
  let prev2 = null;
  const emit = (type, text) => {
    if (text) out.push({
      type,
      text
    });
  };
  const at = re => {
    re.lastIndex = i;
    const m = re.exec(src);
    return m ? m[0] : null;
  };
  const lineEnd = from => {
    EOL.lastIndex = from;
    const m = EOL.exec(src);
    return m ? m.index : src.length;
  };
  const remember = (kind, text, word = text) => {
    prev2 = prev;
    prev = {
      kind,
      text,
      word,
      spaced: afterSpace
    };
    lineStart = false;
    afterSpace = false;
  };
  const emitString = (text, escapes) => {
    if (!escapes || !text.includes('\\')) return emit('string', text);
    let last = 0;
    for (const m of text.matchAll(ESCAPE)) {
      emit('string', text.slice(last, m.index));
      emit('escape', m[0]);
      last = m.index + m[0].length;
    }
    emit('string', text.slice(last));
  };
  const emitDoc = text => {
    let last = 0;
    for (const m of text.matchAll(DOC_TAG)) {
      const start = m.index + m[1].length;
      emit('doc', text.slice(last, start));
      emit('doc-tag', m[2]);
      last = start + m[2].length;
    }
    emit('doc', text.slice(last));
  };
  // Scan a quoted run from `from` (just past the opening quote). Returns the
  // index just past the closing quote, or where the string gives up.
  // SQL's doubled quote ('it''s') needs no special case: it splits into two
  // adjacent strings, which merge back into one. C#'s verbatim strings do:
  // there the second half would otherwise be read with escapes.
  const scanQuoted = (from, quote, {
    escapes = true,
    multiline = false,
    doubled = false
  } = {}) => {
    let j = from;
    while (j < src.length) {
      const c = src[j];
      if (escapes && c === '\\') {
        j += 2;
        continue;
      }
      if (doubled && c === quote && src[j + 1] === quote) {
        j += 2;
        continue;
      }
      if (src.startsWith(quote, j)) return j + quote.length;
      if (!multiline && (c === '\n' || c === '\r')) return j;
      j++;
    }
    return src.length;
  };
  // Index of the bracket closing one opened just before `from`, skipping quoted
  // strings and templates, which may themselves nest further ${…}. Iterative,
  // so deep nesting cannot overflow the stack.
  const findClose = (from, open, close) => {
    const stack = [{
      template: false,
      open,
      close,
      depth: 1
    }];
    let j = from;
    while (j < src.length) {
      const top = stack[stack.length - 1];
      const c = src[j];
      if (c === '\\') {
        j += 2;
        continue;
      }
      if (top.template) {
        if (c === '`') stack.pop(); else if (c === '$' && src[j + 1] === '{') {
          stack.push({
            template: false,
            open: '{',
            close: '}',
            depth: 1
          });
          j++;
        }
        j++;
        continue;
      }
      if (c === top.open) top.depth++; else if (c === top.close && --top.depth === 0) {
        stack.pop();
        if (!stack.length) return j;
      } else if (spec.template && !spec.rawTemplate && c === '`') stack.push({
        template: true
      }); else if (spec.quotes.includes(c)) {
        j = scanQuoted(j + 1, c, {
          escapes: spec.escapes && c !== spec.rawQuote
        });
        continue;
      }
      j++;
    }
    return src.length;
  };
  // Colour the code inside ${…} or $(…): the delimiters, then the inner code
  // lexed as code. Returns the index just past the closing bracket.
  const emitInterpolation = (at, opener, open, close) => {
    emit('keyword', opener);
    const end = findClose(at + opener.length, open, close);
    const inner = src.slice(at + opener.length, end);
    if (depth < MAX_DEPTH) out.push(...lex(inner, spec, depth + 1)); else emit(null, inner);
    if (end < src.length) emit('keyword', close);
    return Math.min(end + 1, src.length);
  };
  // A string whose text may be broken by interpolations; `stop` ends it.
  const emitInterpolated = (from, stop, opener, open, close, {
    multiline
  }) => {
    let j = from;
    let last = i;
    while (j < src.length) {
      const c = src[j];
      if (c === '\\') {
        j += 2;
        continue;
      }
      if (c === stop) {
        j++;
        break;
      }
      if (!multiline && (c === '\n' || c === '\r')) break;
      if (src.startsWith(opener, j)) {
        emitString(src.slice(last, j), true);
        j = last = emitInterpolation(j, opener, open, close);
        continue;
      }
      j++;
    }
    j = Math.min(j, src.length);
    emitString(src.slice(last, j), true);
    const text = src.slice(i, j);
    i = j;
    remember('string', text);
  };
  const declarationContext = () => {
    if (!prev) return false;
    if (spec.declare.has(prev.word)) return true;
    if (prev.kind === 'keyword') return spec.types.has(prev.word);
    if (prev.kind === 'ident') return true;
    // List<String> names(  — but not  a > b(c)
    if (prev.text === '>') return !prev.spaced;
    // int[] values(
    if (prev.text === ']') return prev2?.text === '[';
    return false;
  };
  while (i < src.length) {
    const ch = src[i];
    if (ch === '\n' || ch === '\r') {
      const newline = src.startsWith('\r\n', i) ? '\r\n' : ch;
      emit(null, newline);
      i += newline.length;
      lineStart = true;
      lineHead = null;
      prev = prev2 = null;
      afterSpace = false;
      if (heredoc) {
        // The body runs until a line that is exactly the terminator.
        const {
          word,
          strip
        } = heredoc;
        heredoc = null;
        let j = i;
        while (j < src.length) {
          const end = lineEnd(j);
          const line = src.slice(j, end);
          if ((strip ? line.replace(/^\t+/, '') : line) === word) break;
          j = src.startsWith('\r\n', end) ? end + 2 : end + 1;
        }
        j = Math.min(j, src.length);
        emit('string', src.slice(i, j));
        i = j;
      }
      continue;
    }
    let m = at(SPACE);
    if (m) {
      emit(null, m);
      i += m.length;
      afterSpace = true;
      continue;
    }
    if (spec.preprocessor && lineStart && ch === '#') {
      m = at(/#[^\S\r\n]*[A-Za-z_]\w*/y) || '#';
      emit('macro', m);
      i += m.length;
      lineHead = 'directive';
      remember('macro', m);
      if (/include|import/.test(m)) {
        const header = at(/[^\S\r\n]*<[^>\r\n]*>/y);
        if (header) {
          const pad = header.length - header.trimStart().length;
          emit(null, header.slice(0, pad));
          emit('string', header.slice(pad));
          i += header.length;
        }
      }
      continue;
    }
    if (spec.docLine && src.startsWith(spec.docLine, i) && src[i + spec.docLine.length] !== '/') {
      const end = lineEnd(i);
      emitDoc(src.slice(i, end));
      i = end;
      lineStart = false;
      continue;
    }
    if (spec.lineComment.some(c => src.startsWith(c, i)) && (!spec.hashNeedsSpace || i === 0 || /[\s;|&(]/.test(src[i - 1]))) {
      const end = lineEnd(i);
      emit('comment', src.slice(i, end));
      i = end;
      lineStart = false;
      continue;
    }
    if (spec.block && src.startsWith('/*', i)) {
      const close = src.indexOf('*/', i + 2);
      const end = close === -1 ? src.length : close + 2;
      const text = src.slice(i, end);
      if (spec.doc && text.startsWith('/**') && text !== '/**/') emitDoc(text); else emit('comment', text);
      i = end;
      lineStart = false;
      continue;
    }
    if (spec.python && (m = at(PY_STRING_START))) {
      const quote = m.replace(/^[rRbBuUfF]+/, '');
      const raw = /[rR]/.test(m.slice(0, m.length - quote.length));
      const end = scanQuoted(i + m.length, quote, {
        escapes: !raw,
        multiline: quote.length === 3
      });
      const text = src.slice(i, end);
      // A string standing alone at the start of a line is a docstring.
      if (quote.length === 3 && lineStart) emit('doc', text); else emitString(text, !raw);
      i = end;
      remember('string', text);
      continue;
    }
    // Raw strings: no escapes inside, whatever the backslashes look like.
    if (spec.rawStrings && (ch === 'R' || ch === 'u' || ch === 'U' || ch === 'L')) {
      CPP_RAW_STRING.lastIndex = i;
      const raw = CPP_RAW_STRING.exec(src);
      if (raw) {
        const terminator = ')' + raw[1] + '"';
        const close = src.indexOf(terminator, i + raw[0].length);
        const end = close === -1 ? src.length : close + terminator.length;
        const text = src.slice(i, end);
        emitString(text, false);
        i = end;
        remember('string', text);
        continue;
      }
    }
    if (spec.verbatim && (ch === '@' || ch === '$') && (m = at(VERBATIM_STRING))) {
      const end = scanQuoted(i + m.length, '"', {
        escapes: false,
        multiline: true,
        doubled: true
      });
      const text = src.slice(i, end);
      emitString(text, false);
      i = end;
      remember('string', text);
      continue;
    }
    if (spec.triple && src.startsWith(spec.triple, i)) {
      const end = scanQuoted(i + 3, spec.triple, {
        escapes: !spec.rawTriple,
        multiline: true
      });
      const text = src.slice(i, end);
      emitString(text, spec.escapes && !spec.rawTriple);
      i = end;
      remember('string', text);
      continue;
    }
    if (spec.template && ch === '`') {
      if (spec.rawTemplate) {
        const end = scanQuoted(i + 1, '`', {
          escapes: false,
          multiline: true
        });
        const text = src.slice(i, end);
        emitString(text, false);
        i = end;
        remember('string', text);
      } else emitInterpolated(i + 1, '`', '${', '{', '}', {
        multiline: true
      });
      continue;
    }
    if (spec.shell) {
      // $'…' is the one shell string that takes backslash escapes.
      if (ch === '$' && src[i + 1] === "'") {
        const end = scanQuoted(i + 2, "'");
        const text = src.slice(i, end);
        emitString(text, true);
        i = end;
        remember('string', text);
        continue;
      }
      // Outside quotes a backslash makes the next character literal: \' is
      // not the start of a string.
      if (ch === '\\') {
        emit(null, src.slice(i, i + 2));
        i = Math.min(i + 2, src.length);
        remember('punct', '\\');
        continue;
      }
      if (ch === '"') {
        emitInterpolated(i + 1, '"', '$(', '(', ')', {
          multiline: false
        });
        continue;
      }
      if (ch === '<' && (m = at(HEREDOC))) {
        HEREDOC.lastIndex = i;
        const [, strip,, word] = HEREDOC.exec(src);
        heredoc = {
          word,
          strip: !!strip
        };
        emit(null, m);
        i += m.length;
        remember('punct', m);
        continue;
      }
    }
    if (spec.quotes.includes(ch)) {
      const escapes = spec.escapes && ch !== spec.rawQuote;
      const end = scanQuoted(i + 1, ch, {
        escapes,
        multiline: !!spec.multilineQuotes
      });
      const text = src.slice(i, end);
      if (spec.jsonKeys) {
        JSON_KEY_NEXT.lastIndex = end;
        if (JSON_KEY_NEXT.test(src)) {
          emit('field', text);
          i = end;
          remember('string', text);
          continue;
        }
      }
      emitString(text, escapes);
      i = end;
      remember('string', text);
      continue;
    }
    if (spec.quotedIds?.includes(ch)) {
      const end = scanQuoted(i + 1, ch, {
        escapes: false
      });
      const text = src.slice(i, end);
      emit(null, text);
      i = end;
      remember('ident', text);
      continue;
    }
    if (spec.charQuote && ch === "'" && (m = at(CHAR_LITERAL))) {
      emitString(m, true);
      i += m.length;
      remember('string', m);
      continue;
    }
    // A slash starts a regex where an operand is expected, not after one.
    if (spec.regex && ch === '/' && (!prev || prev.kind === 'punct' && !ENDS_OPERAND.test(prev.text) || prev.kind === 'keyword' && /^(?:return|typeof|case|in|of|delete|void|yield|await|throw)$/.test(prev.word)) && (m = at(REGEX_LITERAL))) {
      emit('string', m);
      i += m.length;
      remember('string', m);
      continue;
    }
    if (spec.annotations && ch === '@' && (m = at(ANNOTATION))) {
      emit('annotation', m);
      i += m.length;
      remember('annotation', m);
      continue;
    }
    if (spec.dollarVars && ch === '$' && (m = at(DOLLAR_VAR))) {
      emit('field', m);
      i += m.length;
      remember('ident', m);
      continue;
    }
    if (/[\d.]/.test(ch) && (m = at(NUMBER))) {
      emit('number', m);
      i += m.length;
      remember('number', m);
      continue;
    }
    if (m = at(spec.dollarId ? IDENT : IDENT_NO_DOLLAR)) {
      const word = spec.caseInsensitive ? m.toLowerCase() : m;
      CALL_NEXT.lastIndex = i + m.length;
      const calls = CALL_NEXT.test(src);
      const afterDot = !!prev && FIELD_ACCESS.has(prev.text);
      if (lineHead === null) lineHead = word;
      let type = null;
      let kind = 'ident';
      if (spec.keywords.has(word) && !(spec.python && afterDot)) {
        type = 'keyword';
        kind = 'keyword';
      } else if (spec.builtins?.has(word) && !afterDot) type = 'builtin'; else if (spec.selfWords?.has(word)) type = 'self'; else if (calls && declarationContext()) type = 'function'; else if (spec.fields && afterDot && !calls && !isTypeName(m) && !QUALIFIED_NAME_LINES.has(lineHead)) {
        // System.out, Color.RED: a field read through a type is static.
        type = prev2?.kind === 'ident' && /^[A-Z]/.test(prev2.text) ? 'static' : 'field';
      } else if (spec.fields && isConstantName(m) && m.includes('_') && !QUALIFIED_NAME_LINES.has(lineHead)) type = 'static';
      emit(type, m);
      i += m.length;
      remember(kind, m, word);
      continue;
    }
    const pair = PUNCT_PAIRS.find(p => src.startsWith(p, i));
    const text = pair || ch;
    emit(null, text);
    i += text.length;
    remember('punct', text);
  }
  return out;
}
function markup(src) {
  const out = [];
  let i = 0;
  const emit = (type, text) => {
    if (text) out.push({
      type,
      text
    });
  };
  const at = re => {
    re.lastIndex = i;
    const m = re.exec(src);
    return m ? m[0] : null;
  };
  while (i < src.length) {
    if (src.startsWith('<!--', i)) {
      const close = src.indexOf('-->', i + 4);
      const end = close === -1 ? src.length : close + 3;
      emit('comment', src.slice(i, end));
      i = end;
      continue;
    }
    if (src.startsWith('<![CDATA[', i)) {
      const close = src.indexOf(']]>', i + 9);
      const end = close === -1 ? src.length : close + 3;
      emit('string', src.slice(i, end));
      i = end;
      continue;
    }
    let m = at(/<[!?/]?[\p{L}_][\p{L}\p{N}_:.-]*/uy);
    if (m) {
      emit('tag', m);
      i += m.length;
      const name = m.replace(/^<[!?/]?/, '').toLowerCase();
      const closing = m.startsWith('</');
      let expectValue = false;
      let finished = false;
      while (i < src.length) {
        const c = src[i];
        if (c === '>') {
          emit('tag', c);
          i++;
          finished = true;
          break;
        }
        if ((c === '/' || c === '?') && src[i + 1] === '>') {
          emit('tag', c + '>');
          i += 2;
          break;
        }
        if (c === '<') break; // malformed: let the outer loop take it
        if (m = at(/\s+/y)) {
          emit(null, m);
          i += m.length;
          continue;
        }
        if (c === '=') {
          emit(null, c);
          i++;
          expectValue = true;
          continue;
        }
        if (c === '"' || c === "'") {
          const close = src.indexOf(c, i + 1);
          const end = close === -1 ? src.length : close + 1;
          emit('attr-value', src.slice(i, end));
          i = end;
          expectValue = false;
          continue;
        }
        m = at(/[^\s=>/<"']+/y) || c;
        emit(expectValue ? 'attr-value' : 'attr', m);
        i += m.length;
        expectValue = false;
      }
      // Script bodies are JavaScript; colour them as such.
      if (finished && !closing && name === 'script') {
        // Search the original text: lower-casing can change its length (İ).
        const closeTag = /<\/script/gi;
        closeTag.lastIndex = i;
        const found = closeTag.exec(src);
        const end = found ? found.index : src.length;
        out.push(...lex(src.slice(i, end), LANGS.javascript));
        i = end;
      }
      continue;
    }
    if (m = at(/&(?:#\d+|#x[\da-fA-F]+|[A-Za-z][A-Za-z\d]*);/y)) {
      emit('entity', m);
      i += m.length;
      continue;
    }
    m = at(/[^<&]+/y) || src[i];
    emit(null, m);
    i += m.length;
  }
  return out;
}
function merge(tokens) {
  const out = [];
  for (const token of tokens) {
    const last = out[out.length - 1];
    if (last && last.type === token.type) last.text += token.text; else out.push({
      type: token.type,
      text: token.text
    });
  }
  return out;
}

// Past this size, colouring is not worth the work; the text still shows.
const LIMIT = 200_000;

/**
 * Tokens for a code block: [{ type, text }], where type is null for plain
 * text or one of keyword, string, escape, number, comment, doc, doc-tag,
 * annotation, field, static, function, builtin, self, macro, tag, attr,
 * attr-value, entity.
 */
export function highlight(code, info) {
  const source = String(code ?? '');
  if (!source) return [];
  if (source.length > LIMIT) return [{
    type: null,
    text: source
  }];
  const language = normalizeLanguage(info) ?? guessLanguage(source) ?? 'plain';
  if (language === 'markup') return merge(markup(source));
  const spec = LANGS[language];
  if (!spec) return [{
    type: null,
    text: source
  }];
  return merge(lex(source, spec));
}
export const LANGUAGES = Object.freeze(Object.keys(LANGS).concat('markup'));
