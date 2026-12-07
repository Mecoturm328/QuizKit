import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { extract } from '../server/import.mjs';
import { types, grade } from '../server/questions.mjs';
import { fencedBlocks } from '../server/rich-text.mjs';
import { answerImageSchema } from '../server/grading-rubric.mjs';

// public/examples/template-full.json 是给用户照着写的「完整 JSON 模板」：题型、可选字段和
// 支持的写法（代码框、题干图片、参考图）都要有，而且必须能原样导入。改题目结构或导入规则
// 时这里会提醒同步模板。
const file = 'public/examples/template-full.json';
async function load() {
  const buffer = await readFile(file);
  const {
    structured
  } = await extract({
    originalname: 'template-full.json',
    buffer,
    size: buffer.length
  });
  return {
    raw: JSON.parse(buffer.toString('utf8')),
    bank: structured
  };
}
test('完整 JSON 模板能原样导入，覆盖全部题型', async () => {
  const {
    raw,
    bank
  } = await load();
  assert.equal(bank.questions.length, raw.questions.length);
  assert.deepEqual([...new Set(bank.questions.map(q => q.type))].sort(), [...types].sort());
});
test('完整 JSON 模板演示每个可选字段，也有只写必填字段的最简一题', async () => {
  const {
    raw
  } = await load();
  assert.ok(raw.description, 'description');
  const used = new Set(raw.questions.flatMap(q => Object.keys(q)));
  for (const key of ['promptImages', 'right', 'explanation', 'tag', 'referenceImages', 'difficulty']) assert.ok(used.has(key), key);
  assert.ok(raw.questions.some(q => q.type === 'single' && Object.keys(q).sort().join() === 'answer,options,prompt,type'), '最简单选题');
  assert.ok(raw.questions.some(q => q.type === 'definition' && !('answer' in q)), '主观题可以不写 answer');
  assert.deepEqual([...new Set(raw.questions.map(q => q.difficulty).filter(Boolean))].sort(), ['困难', '简单', '适中'].sort());
});
test('完整 JSON 模板的代码框都会被识别，并带着能着色的语言名', async () => {
  const {
    raw
  } = await load();
  const blocks = raw.questions.flatMap(q => [...fencedBlocks(q.prompt, {
    strict: true
  }), ...fencedBlocks(q.explanation, {
    strict: true
  })]);
  assert.deepEqual([...new Set(blocks.map(b => b.lang))].sort(), ['bash', 'cpp', 'java', 'python', 'sql']);
  for (const q of raw.questions) {
    const fences = (q.prompt + '\n' + (q.explanation || '')).split('\n').filter(line => line.startsWith('```')).length;
    assert.equal(fences, 2 * (fencedBlocks(q.prompt, {
      strict: true
    }).length + fencedBlocks(q.explanation, {
      strict: true
    }).length), `${q.prompt.slice(0, 20)}：每个 \`\`\` 都要成对`);
  }
});
test('完整 JSON 模板的图片是真的 PNG，题干标记都有对应图片', async () => {
  const {
    raw
  } = await load();
  const images = raw.questions.flatMap(q => [...(q.promptImages || []), ...(q.referenceImages || [])]);
  assert.ok(images.length >= 2);
  for (const image of images) assert.ok(answerImageSchema.safeParse(image).success, image.alt);
  const withImage = raw.questions.find(q => q.promptImages?.length);
  assert.match(withImage.prompt, /\n【图1】\n/, '标记单独占一行');
});
test('完整 JSON 模板的答案按模板里说的规则判分', async () => {
  const {
    bank
  } = await load();
  const blank = bank.questions.find(q => q.type === 'blank' && q.answer.length === 3);
  assert.equal(grade(blank, ['80', '443', 'dns']), true, '英文不区分大小写');
  assert.equal(grade(blank, ['８０', '443', '域名系统']), true, '全角数字和别名');
  assert.equal(grade(blank, ['80', '443', 'HTTP']), false);
  const match = bank.questions.find(q => q.type === 'match');
  assert.equal(grade(match, match.answer), true);
});
test('导入页提供完整 JSON 模板的下载', async () => {
  const page = await readFile('src/ImportPage.jsx', 'utf8');
  assert.match(page, /href="\/examples\/template-full\.json" download/);
});
