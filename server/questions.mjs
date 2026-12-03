import { mapOutsideFences } from './rich-text.mjs';
import { z } from 'zod';
export const subjectiveTypes = ['definition', 'short', 'drawing'];
export const isSubjective = type => subjectiveTypes.includes(type);
export const types = ['single', 'multiple', 'boolean', 'blank', 'order', 'match', ...subjectiveTypes];
export const labels = {
  single: '单选题',
  multiple: '多选题',
  boolean: '判断题',
  blank: '填空题',
  order: '拖拽排序',
  match: '连线题',
  definition: '名词解释',
  short: '简答题',
  drawing: '画图题'
};
const option = z.object({
  id: z.string().min(1).max(40),
  text: z.string().trim().min(1).max(2000)
});
export const questionImageSchema = z.object({
  src: z.string().max(2000000).regex(/^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/, '图片须为 PNG、JPEG 或 WebP 的 base64 数据'),
  alt: z.string().max(200).default('图片')
});
export const questionSchema = z.object({
  type: z.enum(types),
  prompt: z.string().trim().min(1).max(10000),
  promptImages: z.array(questionImageSchema).max(8).default([]),
  options: z.array(option).max(20).default([]),
  right: z.array(option).max(20).default([]),
  answer: z.union([z.string(), z.array(z.string()).max(20), z.record(z.string(), z.string())]).nullable().default(null),
  explanation: z.string().max(20000).default(''),
  tag: z.string().max(60).default('未分类'),
  referenceImages: z.array(questionImageSchema).max(4).default([]),
  difficulty: z.enum(['简单', '适中', '困难']).default('适中')
}).superRefine((q, c) => {
  const fail = message => c.addIssue({
    code: 'custom',
    message
  });
  // Only markers in the text count; one inside a code block is code, which is
  // also how the page renders it (rich-text.mjs, strict as for every bank).
  const markers = [];
  mapOutsideFences(q.prompt, text => (markers.push(...text.matchAll(/【图(\d+)】/g)), text), {
    strict: true
  });
  if (markers.some(m => !q.promptImages[Number(m[1]) - 1])) fail('题干中的图片编号没有对应图片，请添加图片或移除该标记');
  const ids = q.options.map(o => o.id);
  if (isSubjective(q.type)) {
    if (q.answer !== null || q.options.length || q.right.length) fail('主观题不设置选项和标准答案字段，请将参考答案填写在解析中');
    if (!q.explanation.trim()) fail('主观题必须在解析中填写参考答案与自评要点');
  }
  if (new Set(ids).size !== ids.length) fail('选项 ID 不可重复');
  if (['single', 'multiple', 'boolean', 'order', 'match'].includes(q.type) && ids.length < 2) fail('至少需要两个选项');
  if (['single', 'boolean'].includes(q.type) && (!ids.includes(q.answer) || typeof q.answer !== 'string')) fail('答案必须是一个有效的选项 ID');
  if (q.type === 'boolean' && ids.length !== 2) fail('判断题必须恰有两个选项');
  if (q.type === 'multiple' && (!Array.isArray(q.answer) || !q.answer.length || new Set(q.answer).size !== q.answer.length || q.answer.some(a => !ids.includes(a)))) fail('多选答案必须为不重复的选项 ID 数组');
  if (q.type === 'order' && (!Array.isArray(q.answer) || q.answer.length !== ids.length || new Set(q.answer).size !== ids.length || q.answer.some(a => !ids.includes(a)))) fail('排序答案必须包含全部选项且不重复');
  if (q.type === 'blank' && (!Array.isArray(q.answer) || !q.answer.length || q.answer.some(a => !a.trim()))) fail('填空答案必须为非空字符串数组，每项对应一个空，别名用 | 分隔');
  if (q.type === 'match') {
    const right = q.right.map(o => o.id);
    if (new Set(right).size !== right.length || right.length !== ids.length) fail('连线题两侧须有相同数量的不同 ID');
    if (!q.answer || typeof q.answer !== 'object' || Array.isArray(q.answer) || Object.keys(q.answer).length !== ids.length || ids.some(id => !right.includes(q.answer[id])) || new Set(Object.values(q.answer)).size !== ids.length) fail('连线答案必须是一一对应的左右 ID 映射');
  }
});
export const importSchema = z.object({
  name: z.string().trim().min(1).max(100),
  description: z.string().max(400).default(''),
  questions: z.array(questionSchema).min(1).max(500)
});
// The parts of a question that decide how an answer is graded. Changing any of
// them makes earlier answers refer to a different question: the attempts stay
// as history, but mastery starts over (in-place edits and re-imports alike).
export function assessment(q) {
  return {
    type: q.type,
    prompt: q.prompt,
    promptImages: q.promptImages || [],
    options: q.options,
    right: q.right,
    answer: q.answer,
    ...(isSubjective(q.type) ? {
      explanation: q.explanation,
      referenceImages: q.referenceImages || []
    } : {})
  };
}
// A bank exported as JSON may carry the exporting user's answer records on each
// question (`records`), so that editing the file and importing it as a new bank
// keeps them. Only the JSON file import and the save step read them; text and AI
// imports go through importSchema, which drops the field.
const isoTime = z.string().datetime({
  offset: true
}).refine(v => Date.parse(v) <= Date.now() + 86400000, '时间不能晚于现在');
export const MAX_IMPORTED_ATTEMPTS = 50000,
  MAX_ATTEMPTS_PER_QUESTION = 5000;
export const attemptRecordSchema = z.object({
  origin: z.string().uuid().optional(),
  answer: z.union([z.string().max(10000), z.array(z.string().max(2000)).max(20), z.record(z.string(), z.string().max(100))]),
  correct: z.boolean(),
  result: z.record(z.string(), z.unknown()).refine(r => JSON.stringify(r).length <= 8000000, '单条作答记录过大'),
  createdAt: isoTime
});
// The records as sealed at export; questionRecordsSchema adds the seal.
export const recordsBodySchema = z.object({
  fingerprint: z.string().regex(/^[0-9a-f]{64}$/),
  revision: z.number().int().positive(),
  progress: z.object({
    wrong: z.boolean().default(false),
    streak: z.number().int().min(0).max(100000).default(0),
    bookmarked: z.boolean().default(false),
    lastCorrect: z.boolean().nullable().default(null),
    lastAnsweredAt: isoTime.nullable().default(null),
    practiceResetAt: isoTime.nullable().default(null)
  }).nullable().default(null),
  attempts: z.array(attemptRecordSchema).max(MAX_ATTEMPTS_PER_QUESTION).default([])
});
// seal: HMAC over the account and these records with a server key, so only
// records this server exported for this account are restored — a shared or
// hand-edited file brings its questions but none of the records.
export const questionRecordsSchema = recordsBodySchema.extend({
  seal: z.string().regex(/^[0-9a-f]{64}$/)
});
export const bankFileSchema = z.object({
  name: z.string().trim().min(1).max(100),
  description: z.string().max(400).default(''),
  // Records are checked one question at a time on the server (ownRecordsOnly):
  // a damaged record costs that question its records, not the whole import.
  questions: z.array(z.intersection(questionSchema, z.object({
    records: z.unknown().optional()
  }))).min(1).max(500)
});
// What a draft carries, for the import preview.
export function recordsSummary(questions) {
  const withRecords = questions.filter(q => Array.isArray(q.records?.attempts));
  return {
    questions: withRecords.length,
    attempts: withRecords.reduce((n, q) => n + q.records.attempts.length, 0)
  };
}
const normalize = v => String(v ?? '').normalize('NFKC').trim().toLocaleLowerCase().replace(/\s+/g, ' ');
export function grade(q, value) {
  if (isSubjective(q.type)) throw new Error('主观题需要自评，不能自动判分');
  if (['single', 'boolean'].includes(q.type)) return typeof value === 'string' && value === q.answer;
  if (q.type === 'multiple') return Array.isArray(value) && new Set(value).size === value.length && value.length === q.answer.length && q.answer.every(a => value.includes(a));
  if (q.type === 'order') return Array.isArray(value) && value.length === q.answer.length && q.answer.every((a, i) => a === value[i]);
  if (q.type === 'blank') return Array.isArray(value) && value.length === q.answer.length && q.answer.every((a, i) => a.split('|').some(x => normalize(x) === normalize(value[i])));
  if (q.type === 'match') return value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length === Object.keys(q.answer).length && Object.entries(q.answer).every(([k, v]) => value[k] === v);
  return false;
}
export function gradeSubmission(q, value, selfAssessment) {
  const fail = message => {
    throw Object.assign(new Error(message), {
      status: 422
    });
  };
  if (isSubjective(q.type)) {
    if (typeof value !== 'string' || typeof selfAssessment !== 'boolean') fail('主观题请提交文字记录（可留空）并选择已掌握或需复习');
    return selfAssessment;
  }
  if (selfAssessment !== undefined) fail('客观题不支持自评，请正常提交答案');
  return Boolean(grade(q, value));
}
export function nextProgress(old, correct, threshold) {
  if (!correct) return {
    wrong: true,
    streak: 0
  };
  const streak = (old?.streak ?? 0) + 1;
  return {
    wrong: Boolean(old?.wrong) && (threshold === 0 || streak < threshold),
    streak
  };
}
export function publicQuestion(row) {
  const {
    answer,
    explanation,
    referenceImages,
    ...body
  } = row.body;
  return {
    id: row.id,
    bankId: row.bank_id,
    revision: row.revision ?? 1,
    ...body,
    ...(row.body.type === 'blank' ? {
      blankCount: answer.length
    } : {}),
    ...(row.wrong !== undefined ? {
      wrong: row.wrong,
      streak: row.streak,
      bookmarked: row.bookmarked
    } : {})
  };
}
