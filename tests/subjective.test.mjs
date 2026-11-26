import test from 'node:test';
import assert from 'node:assert/strict';
import { questionSchema, grade, gradeSubmission, publicQuestion, subjectiveTypes } from '../server/questions.mjs';
import { newQuestion, answerText } from '../src/question-editor.mjs';
import { initialAnswer, practiceSummary, shouldSubmitOnSelect } from '../src/practice-utils.mjs';
import { seedBanks } from '../server/seed.mjs';
import { parseQuestionText, docxHtmlText } from '../server/text-import.mjs';
import { extract, uploadName } from '../server/import.mjs';
const image = {
  src: 'data:image/png;base64,aGVsbG8=',
  alt: '参考图'
};
for (const type of subjectiveTypes) test(type + '：只接受解析参考答案，初始不泄漏，需要明确自评', () => {
  const q = questionSchema.parse({
    ...newQuestion(type),
    prompt: '示例题',
    explanation: '参考答案',
    referenceImages: [image]
  });
  assert.equal(q.answer, null);
  assert.deepEqual(q.options, []);
  assert.equal(initialAnswer(q), '');
  assert.equal(shouldSubmitOnSelect(type, false), false);
  assert.match(answerText(q), /自/);
  const visible = publicQuestion({
    id: 'q',
    bank_id: 'b',
    body: q
  });
  for (const key of ['answer', 'explanation', 'referenceImages']) assert.equal(key in visible, false);
  assert.throws(() => grade(q, ''), /自评/);
  assert.throws(() => gradeSubmission(q, ''), /选择已掌握或需复习/);
  assert.equal(gradeSubmission(q, '', false), false);
  assert.equal(gradeSubmission(q, '口述', true), true);
  assert.throws(() => gradeSubmission(q, [], true), /文字/);
  for (const override of [{
    answer: 'A'
  }, {
    explanation: ' '
  }, {
    options: [{
      id: 'A',
      text: '掌握'
    }]
  }, {
    referenceImages: [{
      src: 'https://example.com/x.png'
    }]
  }]) assert.equal(questionSchema.safeParse({
    ...q,
    ...override
  }).success, false);
});
test('客观题不能利用自评绕过判分；仅查看参考答案不计入统计', () => {
  assert.throws(() => gradeSubmission(seedBanks[0].questions[0], 'B', true), /不支持自评/);
  assert.equal(gradeSubmission(seedBanks[0].questions[0], 'B'), false);
  assert.equal(practiceSummary([{
    id: 'a'
  }], {
    a: {
      reference: {
        explanation: '答案'
      }
    }
  }).answered, 0);
});
test('固定格式解析混合六种考试题型，主观题答案移到解析，图片保留', () => {
  const text = `1.【单选题】软件包括（ ）。
A.程序、数据和文档
B.仅程序
答案:A
解析:组成。
2.【填空题】软件工程要素是____、____、____。
答案:方法；工具；过程
3.软件不会物理磨损。（ ）
答案:正确
4.解释软件工程。
答案:系统化的方法。
5.解释瀑布模型，并比较其优点。
答案:按阶段推进。
解析:需求稳定时适用。
6.画判定树。
答案:根节点是条件。
[参考图:0]`;
  const q = parseQuestionText(text, {
    images: [image]
  }).questions;
  assert.deepEqual(q.map(x => x.type), ['single', 'blank', 'boolean', 'definition', 'short', 'drawing']);
  assert.equal(q[4].answer, null);
  assert.match(q[4].explanation, /按阶段推进/);
  assert.match(q[4].explanation, /需求稳定/);
  assert.deepEqual(q[5].referenceImages, [image]);
});
test('规则导入拒绝缺答案、断号、重复答案和填空数量不符，不静默漏题', () => {
  for (const text of ['1.题目\n答案:回答\n3.下一题\n答案:回答', '1.题目\n答案:回答\n2.缺答案', '1.题目\n答案:回答\n答案:另一答案', '1.两个空____和____\n答案:只有一个', '1.选择\nA.第一 B.第二\nC.第三\n答案:A', '1.题目\n答案:参考\n[参考图:0]']) assert.throws(() => parseQuestionText(text));
});
test('显式题型与章节标记优先；多选、逆序判断选项和同义填空可确定解析', () => {
  const q = parseQuestionText('1.【多选题】请选择\nA.甲\nB.乙\nC.丙\n答案:A,C\n2.【判断题】断言\nA.错误\nB.正确\n答案:正确\n3.【填空题】____是数据库\n答案:Postgres|PostgreSQL\n画图与应用题\n4.列测试数据\n答案:0、1、2').questions;
  assert.deepEqual(q[0].answer, ['A', 'C']);
  assert.equal(q[1].answer, 'B');
  assert.deepEqual(q[2].answer, ['Postgres|PostgreSQL']);
  assert.equal(q[3].type, 'drawing');
});
test('标准 CSV 主观题可省略答案列内容，TXT 无需 AI', async () => {
  const csv = 'type,prompt,answer,explanation\nshort,解释瀑布模型。,null,按阶段推进。';
  const r = await extract({
    originalname: '题库.csv',
    buffer: Buffer.from(csv)
  });
  assert.equal(r.structured.questions[0].answer, null);
  const t = await extract({
    originalname: '题库.txt',
    buffer: Buffer.from('1.【名词解释】解释软件。\n答案:程序、数据、文档。')
  });
  assert.equal(t.method, 'rules');
  assert.equal(t.structured.questions[0].type, 'definition');
});
test('Word 文本保留比较符、换行和参考图定位', () => {
  assert.equal(docxHtmlText('<p>1.x&lt;2 &amp; y&gt;0</p><p>答案:&#20013;</p><p><img src="quizkit-reference-0" /></p>'), '1.x<2 & y>0\n答案:中\n\n[参考图:0]\n\n');
});
test('中文上传文件名兼容 multipart Latin-1，已正确解码的名字不变', () => {
  const name = '题库导入_全部310题.docx';
  assert.equal(uploadName(Buffer.from(name).toString('latin1')), name);
  assert.equal(uploadName(name), name);
  assert.equal(uploadName('café.txt'), 'café.txt');
});
