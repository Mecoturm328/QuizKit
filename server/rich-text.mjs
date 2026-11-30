// Code in question text, explanations and AI replies: fenced blocks
// (```java … ```) and, in AI replies only, inline `code`.
//
// Shared by the browser and the server, like questions.mjs: the server checks
// 【图N】 markers against the same idea of "inside a code block" that the page
// renders with, so the Dockerfile copies this file into the front-end build.
//
// Two strictnesses, because the text comes from two very different places.
//
// Question banks (strict). They are imported from Word documents and pasted
// text written by people who never meant Markdown. Only a ``` line whose info
// string looks like a language name, and that is closed later, starts a block.
// A sentence that happens to begin with ``` ("``` 和 ~~~ 有什么区别？"), a
// decorative "~~~~ 以下为程序题 ~~~~" line, or a lone ``` stays text. Inline
// backticks are never interpreted: in a programming bank they are code
// (JS template literals, shell command substitution, MySQL identifiers), and
// removing them changes the question.
//
// AI replies (CommonMark). Models write Markdown deliberately. ~~~ counts, and
// an unclosed fence runs to the end, so a reply cut off mid-block still
// renders as code.

const OPEN = /^( {0,3})(`{3,}|~{3,})(.*)$/;
const CLOSE = /^ {0,3}(`{3,}|~{3,})[ \t]*$/;
// Empty, or a language name such as java, c++, c#, objective-c, py3,
// optionally followed by attributes.
const LANGUAGE_INFO = /^(?:[A-Za-z][\w+#.-]*)?(?:\s|$)/;
function dedent(line, width) {
  let n = 0;
  while (n < width && line[n] === ' ') n++;
  return line.slice(n);
}

// Lines with their offsets in the original string; text excludes the break.
function lines(source) {
  const out = [];
  const breaks = /\r\n|\n|\r/g;
  let start = 0;
  let m;
  while (m = breaks.exec(source)) {
    out.push({
      start,
      end: m.index,
      text: source.slice(start, m.index)
    });
    start = m.index + m[0].length;
  }
  out.push({
    start,
    end: source.length,
    text: source.slice(start)
  });
  return out;
}

/**
 * The fenced blocks in `input`, located in the original string:
 *   { start, end, code, lang }
 * start..end covers the fence lines too (end excludes the closing line's
 * break). code is the dedented body joined with \n; lang is the info string.
 */
export function fencedBlocks(input, {
  strict = false
} = {}) {
  const source = String(input ?? '');
  if (!source.includes('```') && (strict || !source.includes('~~~'))) return [];
  const all = lines(source);
  const blocks = [];
  for (let i = 0; i < all.length; i++) {
    const open = OPEN.exec(all[i].text);
    if (!open) continue;
    const [, indent, marker, info] = open;
    // A backtick fence's info string may not itself contain a backtick:
    // "``` a ` b ```" on one line is inline code, not a block.
    if (marker[0] === '`' && info.includes('`')) continue;
    if (strict && (marker[0] !== '`' || !LANGUAGE_INFO.test(info.trim()))) continue;
    let j = i + 1;
    for (; j < all.length; j++) {
      const close = CLOSE.exec(all[j].text);
      if (close && close[1][0] === marker[0] && close[1].length >= marker.length) break;
    }
    const closed = j < all.length;
    if (strict && !closed) continue;
    blocks.push({
      start: all[i].start,
      end: closed ? all[j].end : source.length,
      code: all.slice(i + 1, j).map(line => dedent(line.text, indent.length)).join('\n'),
      lang: info.trim()
    });
    i = j; // the loop's i++ steps past the closing fence, or past the end
  }
  return blocks;
}

// Blank lines either side of a fence are layout, not content: without the
// fence they produced the gap, with it the code block's own margin does.
function trimBlankLines(text) {
  return text.replace(/^(?:[ \t]*\n)+/, '').replace(/(?:\n[ \t]*)+$/, '');
}

/**
 * Split text into plain and code segments:
 *   { text }           ordinary text
 *   { code, lang }     a fenced block; lang is the info string, possibly ''
 * Text without any block comes back as a single segment holding the original
 * string unchanged, so callers that never see code behave exactly as before.
 */
export function splitFences(input, options) {
  const source = String(input ?? '');
  const blocks = fencedBlocks(source, options);
  if (!blocks.length) return [{
    text: source
  }];
  const segments = [];
  const pushText = raw => {
    const text = trimBlankLines(raw.replace(/\r\n?/g, '\n'));
    if (text) segments.push({
      text
    });
  };
  let last = 0;
  for (const block of blocks) {
    pushText(source.slice(last, block.start));
    segments.push({
      code: block.code,
      lang: block.lang
    });
    last = block.end;
  }
  pushText(source.slice(last));
  return segments;
}

/**
 * Rewrite only the text outside fenced blocks; the blocks, fences included,
 * are kept byte for byte. Used to renumber 【图N】 markers without touching
 * a marker that is part of the code.
 */
export function mapOutsideFences(input, rewrite, options) {
  const source = String(input ?? '');
  let out = '';
  let last = 0;
  for (const block of fencedBlocks(source, options)) {
    out += rewrite(source.slice(last, block.start)) + source.slice(block.start, block.end);
    last = block.end;
  }
  return out + rewrite(source.slice(last));
}

/**
 * Split one paragraph of an AI reply into text and inline code spans: `a`, or
 * ``a`b`` when the code contains a backtick. A span never crosses a line, and
 * a backtick with no partner on the same line stays a literal backtick.
 * Not for question banks — see the note at the top.
 */
export function inlineParts(input) {
  const text = String(input ?? '');
  if (!text.includes('`')) return [{
    text
  }];
  const parts = [];
  let plain = '';
  let i = 0;
  while (i < text.length) {
    if (text[i] !== '`') {
      plain += text[i++];
      continue;
    }
    let run = 0;
    while (text[i + run] === '`') run++;
    let close = -1;
    for (let j = i + run; j < text.length && text[j] !== '\n';) {
      if (text[j] !== '`') {
        j++;
        continue;
      }
      let other = 0;
      while (text[j + other] === '`') other++;
      if (other === run) {
        close = j;
        break;
      }
      j += other;
    }
    if (close === -1) {
      plain += text.slice(i, i + run);
      i += run;
      continue;
    }
    let code = text.slice(i + run, close);
    // CommonMark: one space either side is padding, so `` `a` `` shows `a`.
    if (code.length >= 2 && code[0] === ' ' && code[code.length - 1] === ' ' && code.trim()) code = code.slice(1, -1);
    if (!code) {
      plain += text.slice(i, close + run);
      i = close + run;
      continue;
    }
    if (plain) parts.push({
      text: plain
    });
    plain = '';
    parts.push({
      code
    });
    i = close + run;
  }
  if (plain) parts.push({
    text: plain
  });
  return parts;
}
