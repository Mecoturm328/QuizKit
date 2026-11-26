import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { parseGrading, gradingContent, gradingRequestSchema } from '../server/grading-rubric.mjs';
const image = {
  src: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aD1sAAAAASUVORK5CYII=',
  alt: '作答'
};
const rubric = () => ({
  gradable: true,
  summary: '定义正确，比较不完整',
  criteria: [{
    criterion: '定义',
    maxScore: 40,
    score: 40,
    feedback: '定义正确'
  }, {
    criterion: '特征',
    maxScore: 30,
    score: 20,
    feedback: '缺少阶段评审'
  }, {
    criterion: '比较',
    maxScore: 30,
    score: 20,
    feedback: '缺少适用条件'
  }],
  missingPoints: ['阶段评审', '适用条件'],
  suggestions: ['补充与原型模型的比较']
});
test('评分由有效分项合计，80 分为掌握标准，接受代码围栏', () => {
  const r = parseGrading('```json\n' + JSON.stringify(rubric()) + '\n```');
  assert.equal(r.score, 80);
  assert.equal(r.threshold, 80);
  assert.equal(r.maxScore, 100);
  for (const full of [false, true]) {
    const v = rubric();
    v.criteria.forEach(c => c.score = full ? c.maxScore : 0);
    assert.equal(parseGrading(JSON.stringify(v)).score, full ? 100 : 0);
  }
});
test('无效模型输出与无法判读不得成为零分作答', () => {
  for (const mutate of [v => v.criteria = [], v => v.criteria[0].maxScore = 39, v => v.criteria[0].score = 41, v => v.criteria[0].score = -1, v => v.criteria[0].score = 0.5, v => delete v.summary, v => v.gradable = false]) {
    const v = rubric();
    mutate(v);
    assert.throws(() => parseGrading(JSON.stringify(v)), {
      status: 422
    });
  }
  assert.throws(() => parseGrading('不是 JSON'), {
    status: 422
  });
});
test('作答需文字或真实图片，拒绝伪造图片、额外评分字段与过多图片', () => {
  const base = {
    questionId: randomUUID(),
    attemptId: randomUUID(),
    revision: 1
  };
  assert.equal(gradingRequestSchema.safeParse({
    ...base,
    answer: '  '
  }).success, false);
  assert.equal(gradingRequestSchema.safeParse({
    ...base,
    answer: '定义'
  }).success, true);
  assert.equal(gradingRequestSchema.safeParse({
    ...base,
    answerImages: [image]
  }).success, true);
  for (const changes of [{
    answer: '定义',
    score: 100
  }, {
    answerImages: Array(5).fill(image)
  }, {
    answerImages: [{
      src: 'https://example.com/image.png'
    }]
  }, {
    answerImages: [{
      src: 'data:image/png;base64,aGVsbG8='
    }]
  }, {
    answerImages: [{
      src: image.src.replace('image/png', 'image/jpeg')
    }]
  }, {
    answer: 'x'.repeat(10001)
  }]) assert.equal(gradingRequestSchema.safeParse({
    ...base,
    ...changes
  }).success, false);
});
test('参考图和作答图按角色标记；无图片时保持文本调用兼容', () => {
  const q = {
    type: 'drawing',
    prompt: '画出流程图',
    explanation: '开始到结束',
    referenceImages: [{
      ...image,
      alt: '参考'
    }]
  };
  const c = gradingContent(q, '我的图', [image]);
  assert.equal(c.length, 5);
  assert.match(c[1].text, /参考答案图片 1/);
  assert.match(c[3].text, /用户作答图片 1/);
  assert.equal(c[2].type, 'image_url');
  assert.equal(c[4].image_url.url, image.src);
  assert.equal(JSON.parse(c[0].text).question.referenceImages, undefined);
  assert.equal(typeof gradingContent({
    type: 'short',
    explanation: '答案'
  }, '作答'), 'string');
});
