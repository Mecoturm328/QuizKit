import test from 'node:test';
import assert from 'node:assert/strict';
import { extract } from '../server/import.mjs';
import { parseQuestionText } from '../server/text-import.mjs';
import { questionSchema, publicQuestion } from '../server/questions.mjs';
import { gradingContent } from '../server/grading-rubric.mjs';
import { promptParts, removePromptImage, movePromptImage } from '../src/prompt-images.mjs';
import { imageDocx } from './helpers/image-docx.mjs';
test('真实 Word 图文混排：保留插入位置、跨题归属，参考图不泄漏为题干图', async () => {
  const r = await extract({
    originalname: '数学.docx',
    buffer: await imageDocx()
  });
  assert.equal(r.method, 'rules');
  assert.equal(r.structured.questions.length, 3);
  const [a, b, c] = r.structured.questions;
  assert.match(a.prompt, /3、4。\s*【图1】求三角形/);
  assert.equal(a.promptImages.length, 1);
  assert.equal(a.referenceImages.length, 1);
  assert.equal(a.promptImages[0].alt, '直角三角形 1');
  assert.equal(a.referenceImages[0].alt, '直角三角形 2');
  assert.equal(b.promptImages[0].alt, '直角三角形 3');
  assert.deepEqual(b.answer, ['5']);
  assert.equal(c.prompt, '【图1】');
  assert.equal(c.promptImages[0].alt, '直角三角形 4');
  const visible = publicQuestion({
    id: 'q',
    bank_id: 'b',
    body: a
  });
  assert.deepEqual(visible.promptImages, a.promptImages);
  assert.equal(visible.referenceImages, undefined);
  const parts = promptParts(a);
  assert.equal(parts[1].image.alt, '直角三角形 1');
  assert.match(parts[2].text, /求三角形/);
  const reimported = await extract({
    originalname: 'roundtrip.json',
    buffer: Buffer.from(JSON.stringify(r.structured))
  });
  assert.deepEqual(reimported.structured, r.structured);
});
test('Word 格式出错仍保留所有图片，修正文本即可直接重新识别', async () => {
  const r = await extract({
    originalname: '数学.docx',
    buffer: await imageDocx({
      malformed: true
    })
  });
  assert.equal(r.structured, undefined);
  assert.equal(r.images.length, 4);
  assert.match(r.warning, /图片已保留/);
  const corrected = parseQuestionText(r.text.replace('答案缺少冒号 A', '答案:A'), {
    images: r.images
  });
  assert.equal(corrected.questions[0].promptImages[0].alt, '直角三角形 1');
});
test('图片编号编辑不会错配；未知标记、远程图片、过多图片被拒绝', () => {
  const images = [{
    src: 'data:image/png;base64,AA==',
    alt: '甲'
  }, {
    src: 'data:image/png;base64,AQ==',
    alt: '乙'
  }];
  const q = {
    type: 'short',
    prompt: '先【图1】再【图2】',
    promptImages: images,
    explanation: '答案'
  };
  const moved = movePromptImage(q, 0, 1);
  assert.deepEqual(promptParts(moved).filter(p => p.image).map(p => p.image.alt), ['乙', '甲']);
  const removed = removePromptImage(q, 0);
  assert.equal(removed.prompt, '先再【图1】');
  assert.equal(removed.promptImages[0].alt, '乙');
  for (const change of [{
    prompt: '【图3】'
  }, {
    promptImages: [{
      src: 'https://example.com/x.png'
    }]
  }, {
    promptImages: Array(9).fill(images[0])
  }]) assert.equal(questionSchema.safeParse({
    ...q,
    ...change
  }).success, false);
  assert.deepEqual(questionSchema.parse({
    type: 'short',
    prompt: '旧题目',
    explanation: '答案'
  }).promptImages, []);
});
test('AI 收到题干、参考答案、作答三类图片，文字消息不夹带 base64', () => {
  const image = {
    src: 'data:image/png;base64,AA==',
    alt: '图'
  };
  const content = gradingContent({
    prompt: '【图1】',
    promptImages: [image],
    referenceImages: [image]
  }, '回答', [image]);
  assert.equal(content.filter(c => c.type === 'image_url').length, 3);
  assert.match(content[1].text, /题干图片/);
  assert.match(content[3].text, /参考答案图片/);
  assert.match(content[5].text, /用户作答图片/);
  assert(!content[0].text.includes('base64'));
});
test('Word 原生公式不被静默丢弃，明确提示转成图片', async () => {
  await assert.rejects(extract({
    originalname: '公式.docx',
    buffer: await imageDocx({
      nativeMath: true
    })
  }), /原生公式/);
});
