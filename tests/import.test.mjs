import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import ExcelJS from 'exceljs';
import { extract } from '../server/import.mjs';
import { seedBanks } from '../server/seed.mjs';
test('JSON 模板保留九种题型', async () => {
  const r = await extract({
    originalname: 'template.json',
    buffer: await readFile('public/examples/template.json')
  });
  assert.equal(r.structured.questions.length, 9);
});
test('CSV 模板可直接导入而不依赖 AI', async () => {
  const r = await extract({
    originalname: 'template.csv',
    buffer: await readFile('public/examples/template.csv')
  });
  assert.equal(r.structured.questions.length, 9);
  assert.equal(r.structured.questions[4].type, 'order');
});
test('XLSX 标准表头转换为结构化题目', async () => {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet('题库');
  sheet.addRow(['type', 'prompt', 'options', 'answer']);
  const q = seedBanks[0].questions[0];
  sheet.addRow([q.type, q.prompt, JSON.stringify(q.options), JSON.stringify(q.answer)]);
  const r = await extract({
    originalname: '题库.xlsx',
    buffer: Buffer.from(await workbook.xlsx.writeBuffer())
  });
  assert.equal(r.structured.questions[0].answer, 'A');
});
test('TXT 和 Markdown 提取完整内容供 AI 整理', async () => {
  for (const ext of ['txt', 'md']) {
    const text = '1. PostgreSQL 是关系型数据库吗？答案：是。';
    const r = await extract({
      originalname: 'test.' + ext,
      buffer: Buffer.from(text)
    });
    assert.equal(r.text, text);
  }
});
test('拒绝不支持的格式和空白文档', async () => {
  await assert.rejects(extract({
    originalname: 'test.doc',
    buffer: Buffer.from('test')
  }), /支持 PDF/);
  await assert.rejects(extract({
    originalname: 'test.txt',
    buffer: Buffer.from(' ')
  }), /未提取/);
});
test('DOCX 提取正文且保留中文', async () => {
  const r = await extract({
    originalname: 'sample.docx',
    buffer: await readFile('tests/fixtures/sample.docx')
  });
  assert.match(r.text, /PostgreSQL 是关系型数据库/);
});
test('PDF 文本层提取', async () => {
  const r = await extract({
    originalname: 'sample.pdf',
    buffer: await readFile('tests/fixtures/sample.pdf')
  });
  assert.match(r.text, /PostgreSQL is a relational database/);
});
