import test from 'node:test';
import assert from 'node:assert/strict';
import { pool } from '../server/db.mjs';
import { subjectiveTypes } from '../server/questions.mjs';
const origin = process.env.TEST_ORIGIN || 'http://127.0.0.1:3001';
const users = [];
async function client(suffix) {
  let cookie = '';
  const request = async (path, body, method) => {
    const r = await fetch(origin + '/api' + path, {
      method: method || (body ? 'POST' : 'GET'),
      headers: {
        'X-Requested-With': 'clarity',
        'Content-Type': 'application/json',
        Cookie: cookie
      },
      body: body ? JSON.stringify(body) : undefined
    });
    if (r.headers.get('set-cookie')) cookie = r.headers.get('set-cookie').split(';')[0];
    return {
      status: r.status,
      data: await r.json()
    };
  };
  const r = await request('/auth/register', {
    username: 'subjective' + Date.now() + suffix,
    password: 'subjective-test-only'
  });
  assert.equal(r.status, 201);
  users.push(r.data.id);
  return request;
}
test('主观题导入、参考答案、显式自评、重试幂等、错题、恢复、编辑与导出', async () => {
  try {
    const a = await client('a'),
      b = await client('b');
    const image = {
      src: 'data:image/png;base64,aGVsbG8=',
      alt: '图解'
    };
    const questions = subjectiveTypes.map(type => ({
      type,
      prompt: '解释或画图 ' + type,
      explanation: '完整参考答案 ' + type,
      referenceImages: [image]
    }));
    const saved = await a('/import/save', {
      name: '主观测试',
      questions
    });
    assert.equal(saved.status, 201);
    const bank = saved.data;
    let qs = (await a('/questions?bank=' + bank.id)).data;
    assert.equal(qs.length, 3);
    assert(qs.every(q => !('explanation' in q) && !('answer' in q) && !('referenceImages' in q)));
    const submit = (q, extra = {}) => a('/answers', {
      questionId: q.id,
      revision: q.revision,
      attemptId: crypto.randomUUID(),
      answer: '我的要点',
      ...extra
    });
    for (const q of qs) {
      assert.equal((await b('/questions/' + q.id + '/reference', {
        revision: q.revision
      })).status, 404);
      assert.equal((await a('/questions/' + q.id + '/reference', {
        revision: q.revision + 1
      })).status, 409);
      const ref = await a('/questions/' + q.id + '/reference', {
        revision: q.revision
      });
      assert.equal(ref.status, 200);
      assert.deepEqual(ref.data.referenceImages, [image]);
      assert.match(ref.data.explanation, /完整参考/);
      assert.equal((await submit(q)).status, 422);
    }
    assert.equal((await a('/stats')).data.total, 0);
    const q = qs[0],
      attemptId = crypto.randomUUID();
    const wrong = await submit(q, {
      attemptId,
      selfAssessment: false
    });
    assert.equal(wrong.status, 200);
    assert.equal(wrong.data.selfAssessed, true);
    assert.equal(wrong.data.correct, false);
    assert.equal(wrong.data.wrong, true);
    const replay = await submit(q, {
      attemptId,
      selfAssessment: true
    });
    assert.deepEqual(replay.data, wrong.data);
    assert.equal((await a('/stats')).data.total, 1);
    let resume = (await a('/banks/' + bank.id + '/practice')).data;
    assert.equal(resume.records[q.id].answer, '我的要点');
    assert.equal(resume.records[q.id].result.selfAssessed, true);
    for (let i = 0; i < 3; i++) assert.equal((await submit(q, {
      selfAssessment: true
    })).status, 200);
    assert.equal((await a('/questions?bank=' + bank.id + '&mode=wrong')).data.length, 0);
    for (const other of qs.slice(1)) assert.equal((await submit(other, {
      answer: '',
      selfAssessment: true
    })).status, 200);
    const full = (await a('/questions/' + q.id)).data;
    const edited = await a('/questions/' + q.id, {
      revision: full.revision,
      question: {
        ...full,
        explanation: '新版参考答案'
      }
    }, 'PUT');
    assert.equal(edited.status, 200);
    resume = (await a('/banks/' + bank.id + '/practice')).data;
    assert.equal(resume.records[q.id], undefined);
    assert.equal(resume.questions[0].streak, 0);
    assert.equal((await submit(q, {
      selfAssessment: true
    })).status, 409);
    const exported = (await a('/banks/' + bank.id + '/export')).data;
    assert.equal(exported.questions[0].explanation, '新版参考答案');
    assert.deepEqual(exported.questions[0].referenceImages, [image]);
    assert.equal(exported.questions[0].answer, null);
    assert.equal((await a('/banks/' + bank.id + '/questions?type=drawing')).data.total, 1);
    const objective = (await a('/questions')).data.find(q => q.type === 'single');
    assert.equal((await a('/questions/' + objective.id + '/reference', {
      revision: objective.revision
    })).status, 422);
    assert.equal((await submit(objective, {
      selfAssessment: true
    })).status, 422);
    const parsed = await a('/import/parse', {
      text: '1.【简答题】解释瀑布模型。\n答案:分阶段推进。'
    });
    assert.equal(parsed.status, 200);
    assert.equal(parsed.data.structured.questions[0].type, 'short');
  } finally {
    if (users.length) await pool.query('DELETE FROM users WHERE id=ANY($1::uuid[])', [users]);
    await pool.end();
  }
});
