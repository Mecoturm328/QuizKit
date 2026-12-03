import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
// README 开头的目录要和正文的二级标题一一对应，链接要能跳到标题。
const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8');
// GitHub 的标题锚点：去掉行内代码标记，小写，去掉标点（保留字母、数字、下划线、连字符和空格），空格换成连字符。
const slug = heading => heading.replace(/`([^`]*)`/g, '$1').trim().toLowerCase().replace(/[^\p{L}\p{M}\p{N}_\- ]/gu, '').replace(/ /g, '-');
function headings() {
  let fence = false;
  const all = [];
  for (const line of readme.split('\n')) {
    if (line.startsWith('```')) fence = !fence; else if (!fence && /^#{1,6} /.test(line)) all.push({
      level: line.match(/^#+/)[0].length,
      text: line.replace(/^#+ /, '').trim()
    });
  }
  return all;
}
test('README 目录列出全部二级标题，顺序一致，锚点正确', () => {
  const start = readme.indexOf('## 目录\n');
  assert.ok(start >= 0, 'README 缺少「目录」');
  const body = readme.slice(start + '## 目录\n'.length, readme.indexOf('\n## ', start + 1));
  const entries = [...body.matchAll(/^(\d+)\. \[([^\]]+)\]\(#([^)]+)\)$/gm)].map(m => ({
    n: Number(m[1]),
    text: m[2],
    anchor: m[3]
  }));
  const sections = headings().filter(h => h.level === 2 && h.text !== '目录');
  assert.deepEqual(entries.map(e => e.anchor), sections.map(h => slug(h.text)), '目录要和二级标题一一对应（新增、改名、调整顺序后同步更新目录）');
  assert.deepEqual(entries.map(e => e.n), entries.map((_, i) => i + 1), '编号连续');
  assert.deepEqual(entries.map(e => e.text), sections.map(h => h.text.replace(/`/g, '')));
});
test('README 里指向本文标题的链接都能跳到', () => {
  const anchors = new Set(headings().map(h => slug(h.text)));
  for (const [, target] of readme.matchAll(/\]\(#([^)]+)\)/g)) assert.ok(anchors.has(decodeURIComponent(target)), `找不到标题：#${target}`);
});
