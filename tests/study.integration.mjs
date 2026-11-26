import test from 'node:test';
import assert from 'node:assert/strict';
import { pool } from '../server/db.mjs';
import { seedBanks } from '../server/seed.mjs';
import { questionSchema, subjectiveTypes } from '../server/questions.mjs';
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
    username: 'study' + Date.now() + suffix,
    password: 'study-test-only'
  });
  assert.equal(r.status, 201);
  users.push(r.data.id);
  return request;
}
test('九题型背题答案、权限与版本校验；浏览不写入作答、错题或掌握记录', async () => {
  try {
    const a = await client('a'),
      b = await client('b');
    const questions = [...seedBanks[0].questions.slice(0, 6), ...subjectiveTypes.map(type => ({
      type,
      prompt: '背题示例 ' + type,
      explanation: '参考要点 ' + type,
      referenceImages: [{
        src: 'data:image/png;base64,aGVsbG8=',
        alt: '图'
      }]
    }))].map(q => questionSchema.parse(q));
    const bank = (await a('/import/save', {
      name: '九题型背题',
      questions
    })).data;
    const qs = (await a('/questions?bank=' + bank.id)).data;
    assert.equal(qs.length, 9);
    for (const [i, q] of qs.entries()) {
      const p = '/questions/' + q.id + '/study';
      assert.equal((await b(p, {
        revision: q.revision
      })).status, 404);
      assert.equal((await a(p, {
        revision: q.revision + 1
      })).status, 409);
      const study = await a(p, {
        revision: q.revision
      });
      assert.equal(study.status, 200);
      assert.deepEqual(study.data, {
        answer: questions[i].answer,
        explanation: questions[i].explanation,
        referenceImages: questions[i].referenceImages
      });
    }
    assert.equal((await a('/stats')).data.total, 0);
    assert.deepEqual((await a('/banks/' + bank.id + '/practice')).data.records, {});
    const {
      rows: [counts]
    } = await pool.query('SELECT count(*)::int n FROM progress WHERE user_id=$1', [users[0]]);
    assert.equal(counts.n, 0);
    // Existing mistakes and mastered attempts stay untouched when switching to study.
    const q = qs[0];
    await a('/answers', {
      questionId: q.id,
      revision: q.revision,
      attemptId: crypto.randomUUID(),
      answer: 'B'
    });
    const before = (await a('/banks/' + bank.id + '/practice')).data;
    await a('/questions/' + q.id + '/study', {
      revision: q.revision
    });
    await a('/questions/' + qs[8].id + '/study', {
      revision: qs[8].revision
    });
    assert.deepEqual((await a('/banks/' + bank.id + '/practice')).data, before);
    assert.equal((await a('/stats')).data.total, 1);
    assert((await a('/questions?bank=' + bank.id)).data.every(q => !('answer' in q) && !('explanation' in q) && !('referenceImages' in q)));
    const unauth = await fetch(origin + '/api/questions/' + q.id + '/study', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'clarity'
      },
      body: JSON.stringify({
        revision: q.revision
      })
    });
    assert.equal(unauth.status, 401);
  } finally {
    if (users.length) await pool.query('DELETE FROM users WHERE id=ANY($1::uuid[])', [users]);
    await pool.end();
  }
});
