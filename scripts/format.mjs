#!/usr/bin/env node
// QuizKit source formatter.
//
// The project's sources were originally written as very long single lines,
// which made review and `git diff` almost unusable. This script re-prints
// them in a consistent, readable layout and verifies that the rewrite did not
// change the program:
//
//   * JavaScript / JSX is parsed with @babel/parser and re-printed with
//     @babel/generator, then re-parsed; the two ASTs must match.
//   * CSS is re-printed by the small tokenizer below, then both the original
//     and the result are reduced to a canonical token string, which must match.
//
// Babel is resolved through @vitejs/plugin-react's dependency tree instead of
// being added to package.json, because the Docker build installs with
// `--frozen-lockfile` and would fail on a dependency the lockfile does not
// know about.
//
//   node scripts/format.mjs           # format the default paths in place
//   node scripts/format.mjs --check   # report, change nothing, exit 1 if stale
//   node scripts/format.mjs src/main.jsx
import { readFile, writeFile, readdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
const DEFAULT_PATHS = ['src', 'server', 'tests', 'scripts', 'vite.config.js'];
const SCRIPT_EXTENSIONS = new Set(['.js', '.jsx', '.mjs']);
const INDENT = '  ';
const MAX_JSX_WIDTH = 100;
const PARSE_OPTIONS = {
  sourceType: 'module',
  plugins: ['jsx']
};
const PRINT_OPTIONS = {
  comments: true,
  jsescOption: {
    minimal: true
  }
};
const args = process.argv.slice(2);
const check = args.includes('--check');
const targets = args.filter(arg => !arg.startsWith('--'));
const {
  parse,
  generate,
  traverse
} = await loadBabel();
const files = (await collect(targets.length ? targets : DEFAULT_PATHS)).sort();
let changed = 0;
let failed = 0;
for (const file of files) {
  const original = await readFile(file, 'utf8');
  const extension = path.extname(file);
  let formatted;
  try {
    formatted = extension === '.css' ? formatCss(original) : formatScript(original);
  } catch (error) {
    report('FAILED', file, error.message);
    failed++;
    continue;
  }
  if (formatted === original) continue;
  changed++;
  if (check) {
    report('STALE', file, 'run `pnpm format`');
  } else {
    await writeFile(file, formatted);
    report('formatted', file);
  }
}
const summary = check ? `${files.length} file(s) checked, ${changed} need formatting, ${failed} failed` : `${files.length} file(s) checked, ${changed} formatted, ${failed} failed`;
console.log(summary);
if (failed || check && changed) process.exitCode = 1;
function report(status, file, detail) {
  console.log(`${status.padEnd(10)} ${path.relative(process.cwd(), file)}${detail ? `  (${detail})` : ''}`);
}

// --- JavaScript / JSX -------------------------------------------------------

function formatScript(source) {
  const expected = shape(source);
  const printed = generate(parse(source, PARSE_OPTIONS), PRINT_OPTIONS, source).code;
  const output = wrapJsx(printed);

  // @babel/generator emits `statement;else` for brace-less if/else chains. The
  // fix is textual, so it can also hit a string or regex literal that happens
  // to contain the same characters; keep it only when the AST still matches.
  for (const candidate of [output.replace(/;else\b/g, '; else'), output]) {
    const text = candidate.endsWith('\n') ? candidate : candidate + '\n';
    if (shape(text) === expected) return text;
  }
  throw new Error('re-printed source does not match the original AST');
}

// Compares two sources by AST, ignoring positions and comments, and reducing
// JSX text to what the JSX transform actually keeps. That last part is what
// lets wrapJsx be verified: indentation-only JSX text is discarded by the
// transform, so inserting it must leave this shape unchanged.
function shape(code) {
  const ignored = ['start', 'end', 'loc', 'range', 'extra', 'leadingComments', 'trailingComments', 'innerComments'];
  return JSON.stringify(parse(code, PARSE_OPTIONS).program, (key, value) => {
    if (ignored.includes(key)) return undefined;
    if (key === 'children' && Array.isArray(value)) {
      return value.map(child => child?.type === 'JSXText' ? {
        ...child,
        value: cleanJsxText(child.value)
      } : child).filter(child => !(child?.type === 'JSXText' && child.value === ''));
    }
    return value;
  });
}

// Mirrors Babel's cleanJSXElementLiteralChild: each line is trimmed, the lines
// are joined with a single space, and a chunk that is only whitespace vanishes.
function cleanJsxText(value) {
  const lines = value.split(/\r\n|\n|\r/);
  let last = -1;
  for (let i = 0; i < lines.length; i++) if (/[^ \t]/.test(lines[i])) last = i;
  let result = '';
  for (let i = 0; i < lines.length; i++) {
    let line = lines[i].replace(/\t/g, ' ');
    if (i !== 0) line = line.replace(/^ +/, '');
    if (i !== lines.length - 1) line = line.replace(/ +$/, '');
    if (!line) continue;
    result += i !== last ? line + ' ' : line;
  }
  return result;
}

// @babel/generator prints a JSX element and all of its children on a single
// line, which is how src/main.jsx ended up with a 6310-character line. Split
// the children of over-wide elements onto their own lines by inserting
// indentation-only JSX text, which the JSX transform discards. An element that
// holds real text is left alone, because there a line break would change the
// rendered output. One nesting level is handled per pass, so the layout settles
// before the next level is measured.
function wrapJsx(code) {
  for (let pass = 0; pass < 10; pass++) {
    const ast = parse(code, PARSE_OPTIONS);
    const lines = code.split('\n');
    const targets = [];
    traverse(ast, {
      JSXElement(path) {
        const {
          node
        } = path;
        if (path.findParent(parent => targets.includes(parent.node))) return;
        const children = node.children.filter(child => child.type !== 'JSXText' || cleanJsxText(child.value) !== '');
        if (!children.length || children.some(child => child.type === 'JSXText')) return;

        // Measure the line the children sit on, not the element as a whole: an
        // element whose opening tag already spans lines can still have every
        // child crammed onto one over-long line.
        const firstLine = children[0].loc.start.line;
        if (firstLine !== children[children.length - 1].loc.end.line) return;
        if (lines[firstLine - 1].length <= MAX_JSX_WIDTH) return;
        targets.push(node);
        const base = /^[ \t]*/.exec(lines[node.openingElement.loc.start.line - 1])[0];
        node.children = [...children.flatMap(child => [{
          type: 'JSXText',
          value: `\n${base}${INDENT}`
        }, child]), {
          type: 'JSXText',
          value: `\n${base}`
        }];
      }
    });
    if (!targets.length) break;
    code = generate(ast, PRINT_OPTIONS).code;
  }
  return code;
}
async function loadBabel() {
  const require = createRequire(path.join(process.cwd(), 'noop.cjs'));
  let babelRequire;
  try {
    babelRequire = createRequire(createRequire(require.resolve('@vitejs/plugin-react')).resolve('@babel/core'));
  } catch {
    throw new Error('@babel/core was not found. Run `pnpm install` before formatting.');
  }
  const generator = babelRequire('@babel/generator');
  const traverser = babelRequire('@babel/traverse');
  return {
    parse: babelRequire('@babel/parser').parse,
    generate: generator.default ?? generator,
    traverse: traverser.default ?? traverser
  };
}

// --- CSS --------------------------------------------------------------------

// Re-prints CSS one declaration per line. Strings, comments and parenthesised
// values (`calc(...)`, media queries, `:is(...)`) are passed through untouched.
function formatCss(source) {
  const lines = [];
  let buffer = '';
  let indent = 0;
  const flush = (suffix = '') => {
    const text = (buffer + suffix).trim();
    buffer = '';
    if (text) lines.push(INDENT.repeat(indent) + text);
  };
  for (const token of cssTokens(source)) {
    switch (token.kind) {
      case 'open':
        flush(' {');
        indent++;
        break;
      case 'close':
        flush();
        indent = Math.max(0, indent - 1);
        lines.push(INDENT.repeat(indent) + '}');
        if (indent === 0) lines.push('');
        break;
      case 'semicolon':
        flush(';');
        break;
      case 'comment':
        if (buffer.trim()) buffer += token.text;else lines.push(INDENT.repeat(indent) + token.text);
        break;
      case 'space':
        if (buffer && !buffer.endsWith(' ')) buffer += ' ';
        break;
      default:
        buffer += token.text;
    }
  }
  flush();
  const output = lines.join('\n').replace(/\n{3,}/g, '\n\n').replace(/\n*$/, '\n');
  if (canonicalCss(source) !== canonicalCss(output)) {
    throw new Error('re-printed stylesheet does not match the original tokens');
  }
  return output;
}
function* cssTokens(source) {
  let i = 0;
  let depth = 0;
  while (i < source.length) {
    const char = source[i];
    if (char === '"' || char === "'") {
      let text = char;
      i++;
      while (i < source.length) {
        text += source[i];
        if (source[i] === '\\') {
          text += source[i + 1] ?? '';
          i += 2;
          continue;
        }
        const done = source[i] === char;
        i++;
        if (done) break;
      }
      yield {
        kind: 'text',
        text
      };
      continue;
    }
    if (char === '/' && source[i + 1] === '*') {
      const end = source.indexOf('*/', i + 2);
      const stop = end === -1 ? source.length : end + 2;
      yield {
        kind: 'comment',
        text: source.slice(i, stop)
      };
      i = stop;
      continue;
    }
    if (/\s/.test(char)) {
      while (i < source.length && /\s/.test(source[i])) i++;
      yield {
        kind: 'space'
      };
      continue;
    }
    if (char === '(') depth++;
    if (char === ')') depth = Math.max(0, depth - 1);
    if (depth === 0 && char === '{') {
      yield {
        kind: 'open'
      };
      i++;
      continue;
    }
    if (depth === 0 && char === '}') {
      yield {
        kind: 'close'
      };
      i++;
      continue;
    }
    if (depth === 0 && char === ';') {
      yield {
        kind: 'semicolon'
      };
      i++;
      continue;
    }
    yield {
      kind: 'text',
      text: char
    };
    i++;
  }
}

// Reduce a stylesheet to a whitespace-insensitive string so the formatted
// output can be compared with the original. Whitespace is only collapsed where
// CSS treats it as insignificant; `:` and combinators keep their spacing
// because `a :hover` and `a:hover` are different selectors.
function canonicalCss(source) {
  let out = '';
  for (const token of cssTokens(source)) {
    if (token.kind === 'space') out += ' ';else if (token.kind === 'open') out += '{';else if (token.kind === 'close') out += '}';else if (token.kind === 'semicolon') out += ';';else out += token.text;
  }
  return out.replace(/\s*([{};,])\s*/g, '$1').trim();
}

// --- file discovery ---------------------------------------------------------

async function collect(paths) {
  const found = [];
  for (const entry of paths) {
    const full = path.resolve(entry);
    let items;
    try {
      items = await readdir(full, {
        withFileTypes: true
      });
    } catch (error) {
      if (error.code === 'ENOTDIR') {
        found.push(full);
        continue;
      }
      if (error.code === 'ENOENT') continue;
      throw error;
    }
    for (const item of items) {
      if (item.name.startsWith('.') || item.name === 'node_modules') continue;
      const child = path.join(full, item.name);
      if (item.isDirectory()) found.push(...(await collect([child])));else if (SCRIPT_EXTENSIONS.has(path.extname(item.name)) || path.extname(item.name) === '.css') found.push(child);
    }
  }
  return found;
}
