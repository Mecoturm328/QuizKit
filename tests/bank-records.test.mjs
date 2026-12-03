import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { assessmentFingerprint, exportQuestions, ownRecordsOnly, recordsSeal, restorePlan } from '../server/bank-records.mjs';
import { bankFileSchema, importSchema, questionSchema, questionRecordsSchema, recordsSummary, MAX_IMPORTED_ATTEMPTS, MAX_ATTEMPTS_PER_QUESTION } from '../server/questions.mjs';
const key = randomBytes(32),
  me = '11111111-1111-4111-8111-111111111111',
  other = '22222222-2222-4222-8222-222222222222';
const single = questionSchema.parse({
  type: 'single',
  prompt: '1 + 1 = ?',
  options: [{
    id: 'a',
    text: '1'
  }, {
    id: 'b',
    text: '2'
  }],
  answer: 'b',
  explanation: '基础加法',
  referenceImages: [{
    src: 'data:image/png;base64,AAAA',
    alt: '参考图'
  }]
});
const short = questionSchema.parse({
  type: 'short',
  prompt: '简述',
  explanation: '要点一'
});
const reversed = value => Array.isArray(value) ? value.map(reversed) : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).reverse().map(([k, v]) => [k, reversed(v)])) : value;
const row = (id, body = single, revision = 3) => ({
  id,
  body,
  revision
});
// An attempt row as the export query returns it (timestamps are ISO text).
const attempt = (id, revision, extra = {}) => ({
  id,
  origin_id: null,
  answer: 'b',
  correct: true,
  result: {
    revision,
    correct: true,
    answer: 'b',
    explanation: '基础加法',
    referenceImages: single.referenceImages,
    wrong: false,
    streak: 1,
    removed: false
  },
  created_at: '2026-11-01T08:00:00.123456Z',
  ...extra
});
const progressRow = {
  wrong: true,
  streak: 0,
  bookmarked: true,
  last_correct: false,
  last_answered_at: '2026-11-02T00:00:00.654321Z',
  practice_reset_at: '2026-11-01T08:00:00.123400Z'
};
function exported(revisions = [3], body = single, userId = me) {
  return exportQuestions([row('q1', body)], {
    progress: new Map([['q1', progressRow]]),
    attempts: new Map([['q1', revisions.map((r, i) => attempt(`3333333${i}-3333-4333-8333-333333333333`, r))]]),
    userId,
    key
  }).questions[0];
}
const parsed = question => bankFileSchema.parse({
  name: 'x',
  questions: [question]
}).questions[0];
test('指纹只看判分相关内容，且与键顺序无关（jsonb 读回来的顺序不同）', () => {
  const fp = assessmentFingerprint(single);
  assert.match(fp, /^[0-9a-f]{64}$/);
  assert.equal(assessmentFingerprint(reversed(single)), fp, 'jsonb 会重排键');
  for (const change of [{
    explanation: '改了解析'
  }, {
    tag: '数学'
  }, {
    difficulty: '困难'
  }]) assert.equal(assessmentFingerprint({
    ...single,
    ...change
  }), fp, `${Object.keys(change)[0]} 不影响判分`);
  for (const change of [{
    prompt: '1 + 2 = ?'
  }, {
    answer: 'a'
  }, {
    options: [{
      id: 'a',
      text: '1'
    }, {
      id: 'b',
      text: '3'
    }]
  }]) assert.notEqual(assessmentFingerprint({
    ...single,
    ...change
  }), fp, `${Object.keys(change)[0]} 改了要识别出来`);
  assert.notEqual(assessmentFingerprint({
    ...short,
    explanation: '要点二'
  }), assessmentFingerprint(short), '主观题的参考答案在解析里，改了也算改题');
});
test('导出：只给有记录的题附上 records；作答按原顺序；时间保留微秒；结果里不带题目自己的内容', () => {
  const {
    questions: [withRecords, plain],
    omitted
  } = exportQuestions([row('q1'), row('q2')], {
    progress: new Map([['q1', progressRow]]),
    attempts: new Map([['q1', [attempt(me, 3), attempt(other, 3, {
      origin_id: '33333333-3333-4333-8333-333333333333'
    })]]]),
    userId: me,
    key
  });
  assert.equal(omitted, 0);
  assert.equal(plain.records, undefined);
  assert.deepEqual(Object.keys(plain), Object.keys(single));
  const r = withRecords.records;
  assert.equal(r.fingerprint, assessmentFingerprint(single));
  assert.equal(r.revision, 3);
  assert.match(r.seal, /^[0-9a-f]{64}$/);
  assert.deepEqual(r.progress, {
    wrong: true,
    streak: 0,
    bookmarked: true,
    lastCorrect: false,
    lastAnsweredAt: '2026-11-02T00:00:00.654321Z',
    practiceResetAt: '2026-11-01T08:00:00.123400Z'
  });
  assert.deepEqual(r.attempts.map(a => a.origin), [me, '33333333-3333-4333-8333-333333333333'], 'origin 指向最初那次作答');
  assert.equal(r.attempts[0].createdAt, '2026-11-01T08:00:00.123456Z', '微秒不丢：同一毫秒里的重做和作答仍分得清先后');
  assert.deepEqual(r.attempts[0].result, {
    revision: 3,
    correct: true
  }, '参考图、解析、答案、进度字段不进文件（每次作答都复制一份参考图会把文件撑爆）');
  const file = bankFileSchema.parse({
    name: '导出',
    questions: [withRecords, plain]
  });
  assert.equal(file.questions[0].records.attempts.length, 2, '导出的文件能原样导回');
  assert.deepEqual(recordsSummary(file.questions), {
    questions: 1,
    attempts: 2
  });
  assert.equal(importSchema.parse({
    name: '导出',
    questions: [withRecords]
  }).questions[0].records, undefined, 'AI 和文本导入走 importSchema，不收作答记录');
});
test('导出时不合规的旧记录只丢那一题的记录，不让整个导出失败', () => {
  const out = exportQuestions([row('q1'), row('q2')], {
    attempts: new Map([['q1', [attempt(me, 3, {
      answer: 'x'.repeat(20000)
    })]], ['q2', [attempt(other, 3)]]]),
    userId: me,
    key
  });
  assert.equal(out.omitted, 1);
  assert.equal(out.questions[0].records, undefined);
  assert.ok(out.questions[1].records);
});
test('记录带封印：只有本服务器为本账号导出、且没被改动过的记录才会恢复', () => {
  const mine = parsed(exported());
  const bank = {
    name: 'x',
    questions: [mine, single]
  };
  assert.deepEqual(ownRecordsOnly(bank, me, key), {
    bank,
    skipped: 0
  });
  const cases = [['别的账号导入', [bank, other, key]], ['换了服务器（主密钥不同）', [bank, me, randomBytes(32)]], ['把别人的封印抄过来', [{
    ...bank,
    questions: [parsed(exported([3], single, other))]
  }, me, key]], ['手改了连续答对次数', [{
    ...bank,
    questions: [{
      ...mine,
      records: {
        ...mine.records,
        progress: {
          ...mine.records.progress,
          streak: 99
        }
      }
    }]
  }, me, key]], ['手改了作答结果', [{
    ...bank,
    questions: [{
      ...mine,
      records: {
        ...mine.records,
        attempts: [{
          ...mine.records.attempts[0],
          correct: false
        }]
      }
    }]
  }, me, key]]];
  for (const [label, args] of cases) {
    const out = ownRecordsOnly(...args);
    assert.equal(out.skipped, 1, label);
    assert(out.bank.questions.every(q => !('records' in q)), label);
  }
  const editedQuestion = {
    ...mine,
    explanation: '改过的解析',
    answer: 'a'
  };
  assert.equal(ownRecordsOnly({
    ...bank,
    questions: [editedQuestion]
  }, me, key).skipped, 0, '改题目本身不影响封印，只影响指纹');
  assert.equal(recordsSeal(key, me, reversed(mine.records)), mine.records.seal, '封印和键顺序无关');
});
test('导入：没改判分内容的题，当时那一版的作答继续算数；解析和参考图用改过的新内容', () => {
  const records = parsed(exported([3, 2, undefined])).records;
  const body = {
    ...single,
    explanation: '修正后的解析',
    referenceImages: []
  };
  const plan = restorePlan(body, records);
  assert.equal(plan.changed, false);
  assert.deepEqual(plan.attempts.map(a => a.result.revision), [1, 0, 0], '新题从第 1 版开始；导出时就过期的作答仍然过期');
  assert.deepEqual(plan.attempts[0].result, {
    revision: 1,
    correct: true,
    answer: 'b',
    explanation: '修正后的解析',
    referenceImages: []
  }, '恢复练习时看到的是改过的解析');
  assert.deepEqual(plan.progress, {
    wrong: true,
    bookmarked: true,
    practiceResetAt: '2026-11-01T08:00:00.123400Z',
    streak: 0,
    lastCorrect: false,
    lastAnsweredAt: '2026-11-02T00:00:00.654321Z'
  });
  const firstVersion = restorePlan(single, {
    ...records,
    revision: 1
  });
  assert.equal(firstVersion.attempts[2].result.revision, 1, '老记录没有 revision 字段时按第 1 版');
});
test('导入：改过题干、选项或答案的题，作答都保留为历史，掌握进度从头算，错题和收藏保留', () => {
  const records = parsed(exported([3, 3])).records;
  const plan = restorePlan({
    ...single,
    answer: 'a'
  }, records);
  assert.equal(plan.changed, true);
  assert.deepEqual(plan.attempts.map(a => a.result.revision), [0, 0]);
  assert.deepEqual(plan.progress, {
    wrong: true,
    bookmarked: true,
    practiceResetAt: '2026-11-01T08:00:00.123400Z',
    streak: 0,
    lastCorrect: null,
    lastAnsweredAt: null
  });
  assert.equal(plan.attempts.length, 2, '作答次数不丢');
});
test('导入主观题：AI 评分和作答图片重新校验，坏数据退回自评、不会让页面崩掉', () => {
  const grading = {
    gradable: true,
    summary: '基本正确',
    criteria: [{
      criterion: '要点',
      maxScore: 100,
      score: 85,
      feedback: '好'
    }],
    missingPoints: [],
    suggestions: [],
    score: 85,
    maxScore: 100,
    threshold: 80
  };
  const image = {
    src: 'data:image/png;base64,iVBORw0KGgo=',
    alt: '作答图片'
  };
  const restore = result => restorePlan(short, {
    fingerprint: assessmentFingerprint(short),
    revision: 1,
    progress: null,
    attempts: [{
      answer: '答',
      correct: true,
      createdAt: '2026-11-01T08:00:00Z',
      result: {
        revision: 1,
        ...result
      }
    }]
  }).attempts[0].result;
  const good = restore({
    gradingMethod: 'ai',
    aiGrading: grading,
    submittedImages: [image]
  });
  assert.equal(good.gradingMethod, 'ai');
  assert.deepEqual(good.aiGrading, grading);
  assert.equal(good.answer, null);
  assert.equal(good.explanation, '要点一');
  for (const aiGrading of [{
    score: 'x'
  }, {
    ...grading,
    criteria: 'oops'
  }, null]) {
    const r = restore({
      gradingMethod: 'ai',
      aiGrading
    });
    assert.equal(r.gradingMethod, 'self');
    assert.equal(r.selfAssessed, true);
    assert.equal('aiGrading' in r, false);
  }
  assert.deepEqual(restore({
    submittedImages: 'not-an-array'
  }).submittedImages, []);
  assert.deepEqual(restore({
    submittedImages: [{
      src: 'javascript:alert(1)'
    }]
  }).submittedImages, [], '图片只收 data:image 的 PNG/JPEG/WebP');
  const odd = restore(JSON.parse('{"__proto__":{"polluted":1},"extra":"x","referenceImages":[{"src":"x"}]}'));
  assert.equal(odd.extra, undefined, '只留白名单字段');
  assert.equal({}.polluted, undefined);
  assert.deepEqual(odd.referenceImages, [], '参考图永远取自导入的题目，不信文件里的');
});
test('文件里的作答记录要校验：格式、时间、数量上限；坏的只丢那一题的记录', () => {
  const base = parsed(exported());
  const withAttempt = a => ({
    ...base.records,
    attempts: [{
      answer: 'b',
      correct: true,
      result: {},
      createdAt: '2026-11-01T08:00:00Z',
      ...a
    }]
  });
  assert.ok(questionRecordsSchema.safeParse(withAttempt({})).success);
  for (const bad of [{
    createdAt: 'yesterday'
  }, {
    createdAt: '2999-01-01T00:00:00Z'
  }, {
    correct: 'yes'
  }, {
    result: 'ok'
  }, {
    origin: 'not-a-uuid'
  }, {
    answer: {
      a: 1
    }
  }]) assert.equal(questionRecordsSchema.safeParse(withAttempt(bad)).success, false, JSON.stringify(bad));
  const many = n => Array.from({
    length: n
  }, () => ({
    answer: 'b',
    correct: true,
    result: {},
    createdAt: '2026-11-01T08:00:00Z'
  }));
  assert.equal(questionRecordsSchema.safeParse({
    ...base.records,
    attempts: many(MAX_ATTEMPTS_PER_QUESTION + 1)
  }).success, false, '单题上限');
  // 坏封印、坏格式、超单题上限：只丢那一题的记录，题目照常导入，文件本身能通过校验
  const broken = [{
    ...base.records,
    seal: 'abc'
  }, 'garbage', {
    ...base.records,
    attempts: many(MAX_ATTEMPTS_PER_QUESTION + 1)
  }].map(records => ({
    ...base,
    records
  }));
  const file = bankFileSchema.parse({
    name: 'x',
    questions: [base, ...broken]
  });
  const out = ownRecordsOnly(file, me, key);
  assert.equal(out.skipped, 3);
  assert.ok(out.bank.questions[0].records);
  assert(out.bank.questions.slice(1).every(q => !('records' in q)));
  // 整个文件的上限：超出的那几道题不带记录
  const sealed = n => {
    const records = {
      fingerprint: base.records.fingerprint,
      revision: 3,
      progress: null,
      attempts: many(n)
    };
    return {
      ...base,
      records: {
        ...records,
        seal: recordsSeal(key, me, records)
      }
    };
  };
  const count = MAX_IMPORTED_ATTEMPTS / MAX_ATTEMPTS_PER_QUESTION;
  const over = ownRecordsOnly(bankFileSchema.parse({
    name: 'x',
    questions: [...Array.from({
      length: count
    }, () => sealed(MAX_ATTEMPTS_PER_QUESTION)), sealed(1), sealed(0)]
  }), me, key);
  assert.equal(over.skipped, 1, '第 count+1 道题超出合计上限');
  assert.ok(over.bank.questions[count + 1].records, '没有作答的记录（只有进度）不占名额');
});
test('导出遵守导入上限：每题和合计都只留最新的作答，进度照留', () => {
  const rows = Array.from({
    length: 12
  }, (_, i) => row('q' + i));
  const attemptsOf = n => Array.from({
    length: n
  }, (_, i) => attempt(`44444444-4444-4444-8444-${String(i).padStart(12, '0')}`, 3, {
    created_at: new Date(Date.UTC(2026, 0, 1) + i * 1000).toISOString()
  }));
  const out = exportQuestions(rows, {
    progress: new Map(rows.map(r => [r.id, progressRow])),
    attempts: new Map(rows.map((r, i) => [r.id, attemptsOf(i === 0 ? MAX_ATTEMPTS_PER_QUESTION + 3 : MAX_ATTEMPTS_PER_QUESTION)])),
    userId: me,
    key
  });
  const counts = out.questions.map(q => q.records.attempts.length);
  assert.equal(counts.reduce((a, b) => a + b, 0), MAX_IMPORTED_ATTEMPTS);
  assert.equal(out.trimmed, 3 + (12 * MAX_ATTEMPTS_PER_QUESTION - MAX_IMPORTED_ATTEMPTS));
  assert.equal(out.questions[0].records.attempts[0].origin, '44444444-4444-4444-8444-000000000003', '丢的是最早的');
  assert.deepEqual(counts.slice(-2), [0, 0]);
  assert.equal(out.questions[11].records.progress.bookmarked, true, '超出上限的题仍带错题和收藏');
  const back = ownRecordsOnly(bankFileSchema.parse({
    name: 'x',
    questions: out.questions
  }), me, key);
  assert.equal(back.skipped, 0, '导出的文件能整份导回');
});
test('导出可以不带作答图片（文件过大时）；AI 评分的模型和用量原样带回', () => {
  const image = {
    src: 'data:image/png;base64,iVBORw0KGgo=',
    alt: '作答图片'
  };
  const grading = {
    gradable: true,
    summary: '基本正确',
    criteria: [{
      criterion: '要点',
      maxScore: 100,
      score: 85,
      feedback: '好'
    }],
    missingPoints: [],
    suggestions: [],
    score: 85,
    maxScore: 100,
    threshold: 80,
    model: 'some-model',
    usage: {
      input_tokens: 10
    },
    gradedAt: '2026-11-01T08:00:00.000Z'
  };
  const make = images => exportQuestions([row('q1', short, 1)], {
    attempts: new Map([['q1', [{
      id: '55555555-5555-4555-8555-555555555555',
      origin_id: null,
      answer: '答',
      correct: true,
      result: {
        revision: 1,
        correct: true,
        gradingMethod: 'ai',
        selfAssessed: false,
        aiGrading: grading,
        submittedImages: [image]
      },
      created_at: '2026-11-01T08:00:00.000001Z'
    }]]]),
    userId: me,
    key,
    images
  }).questions[0];
  assert.deepEqual(make(undefined).records.attempts[0].result.submittedImages, [image]);
  const lean = make(false);
  assert.equal('submittedImages' in lean.records.attempts[0].result, false);
  const records = ownRecordsOnly(bankFileSchema.parse({
    name: 'x',
    questions: [lean]
  }), me, key).bank.questions[0].records;
  const restored = restorePlan(short, records).attempts[0].result;
  assert.deepEqual(restored.aiGrading, grading);
  assert.deepEqual(restored.submittedImages, []);
});
