import test from 'node:test';
import assert from 'node:assert/strict';
import { pool } from '../server/db.mjs';
import { seedBanks } from '../server/seed.mjs';
const origin = process.env.TEST_ORIGIN || 'http://127.0.0.1:3001';
const users = [];
async function client(name) {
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
    username: name,
    password: 'practice-test-only',
    displayName: '进度测试'
  });
  assert.equal(r.status, 201);
  users.push(r.data.id);
  return request;
}
test('题库恢复六题型最近作答、浏览位置和版本隔离，不重复计分', async () => {
  try {
    const a = await client('resumea' + Date.now()),
      b = await client('resumeb' + Date.now());
    const bank = (await a('/banks')).data.find(b => b.name === '计算机基础');
    const path = '/banks/' + bank.id + '/practice';
    let data = (await a(path)).data;
    const qs = data.questions;
    assert.deepEqual(data.records, {});
    assert.equal(data.questionId, null);
    assert(qs.every(q => !('answer' in q) && !('explanation' in q)));
    assert.equal((await fetch(origin + '/api' + path)).status, 401);
    assert.equal((await b(path)).status, 404);
    const ids = [];
    for (let i = 0; i < 6; i++) {
      const attemptId = crypto.randomUUID();
      ids.push(attemptId);
      const answer = seedBanks[0].questions[i].answer;
      assert.equal((await a('/answers', {
        questionId: qs[i].id,
        attemptId,
        revision: qs[i].revision,
        answer
      })).status, 200);
    }
    assert.equal((await a('/banks/' + bank.id + '/practice-position', {
      questionId: qs[5].id
    }, 'PUT')).status, 200);
    assert.equal((await b('/banks/' + bank.id + '/practice-position', {
      questionId: qs[5].id
    }, 'PUT')).status, 404);
    const otherBank = (await a('/banks')).data.find(x => x.id !== bank.id);
    const otherQ = (await a('/questions?bank=' + otherBank.id)).data[0];
    assert.equal((await a('/banks/' + bank.id + '/practice-position', {
      questionId: otherQ.id
    }, 'PUT')).status, 404);
    data = (await a(path)).data;
    assert.equal(data.questionId, qs[5].id);
    assert.equal(Object.keys(data.records).length, 6);
    for (let i = 0; i < 6; i++) {
      const saved = data.records[qs[i].id];
      assert.equal(saved.attemptId, ids[i]);
      assert.deepEqual(saved.answer, seedBanks[0].questions[i].answer);
      assert.equal(saved.result.correct, true);
    }
    await a(path);
    assert.equal((await a('/stats')).data.total, 6);
    // A new attempt replaces the displayed result without deleting historical attempts.
    await a('/answers', {
      questionId: qs[0].id,
      attemptId: crypto.randomUUID(),
      revision: qs[0].revision,
      answer: 'B'
    });
    data = (await a(path)).data;
    assert.equal(Object.keys(data.records).length, 6);
    assert.equal(data.records[qs[0].id].result.correct, false);
    assert.equal(data.records[qs[0].id].answer, 'B');
    assert.equal((await a('/stats')).data.total, 7);
    // Editing a question must not restore an answer for the old revision.
    const full = (await a('/questions/' + qs[0].id)).data;
    await a('/questions/' + qs[0].id, {
      revision: full.revision,
      question: {
        ...seedBanks[0].questions[0],
        prompt: '修改后的题干'
      }
    }, 'PUT');
    assert.equal((await a(path)).data.records[qs[0].id], undefined);
    // Deleting the current question clears the cursor and cascades its attempts.
    await a('/questions/' + qs[5].id, {
      revision: qs[5].revision
    }, 'DELETE');
    data = (await a(path)).data;
    assert.equal(data.questionId, null);
    assert(!data.questions.some(q => q.id === qs[5].id));
    assert.equal(data.records[qs[5].id], undefined);

    // Restart one type durably without deleting historical answers or changing
    // wrong-list membership, bookmarks, other types or another bank's cursor.
    const restartPath = '/banks/' + bank.id + '/practice-restart';
    const revised = (await a('/questions/' + qs[0].id)).data;
    await a('/answers', {
      questionId: revised.id,
      attemptId: crypto.randomUUID(),
      revision: revised.revision,
      answer: 'B'
    });
    await a('/answers', {
      questionId: qs[6].id,
      attemptId: crypto.randomUUID(),
      revision: qs[6].revision,
      answer: 'B'
    });
    await a('/questions/' + revised.id + '/bookmark', {
      bookmarked: true
    }, 'PUT');
    const otherFull = (await a('/questions/' + otherQ.id)).data;
    await a('/answers', {
      questionId: otherFull.id,
      attemptId: crypto.randomUUID(),
      revision: otherFull.revision,
      answer: otherFull.answer
    });
    await a('/banks/' + otherBank.id + '/practice-position', {
      questionId: otherFull.id
    }, 'PUT');
    const before = (await a(path)).data,
      otherBefore = (await a('/banks/' + otherBank.id + '/practice')).data;
    const statsBefore = (await a('/stats')).data.total;
    const historyBefore = (await pool.query('SELECT * FROM attempts WHERE user_id=$1 ORDER BY id', [users[0]])).rows;
    const progressBefore = (await pool.query("SELECT to_jsonb(p)-'practice_reset_at' AS data FROM progress p WHERE user_id=$1 ORDER BY question_id", [users[0]])).rows;
    const banksBefore = (await a('/banks')).data;
    assert.equal((await fetch(origin + '/api' + restartPath, {
      method: 'POST',
      headers: {
        'X-Requested-With': 'clarity',
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        type: 'single'
      })
    })).status, 401);
    assert.equal((await b(restartPath, {
      type: 'single'
    })).status, 404);
    assert.equal((await a(restartPath, {
      type: 'invalid-type'
    })).status, 400);
    assert.equal((await a(restartPath, {
      type: 'drawing'
    })).status, 400);
    assert.equal((await a('/banks/' + crypto.randomUUID() + '/practice-restart', {
      type: 'single'
    })).status, 404);
    const restarted = await a(restartPath, {
      type: 'single'
    });
    assert.equal(restarted.status, 200);
    assert.deepEqual(restarted.data, {
      questionIds: [revised.id, qs[6].id],
      questionId: revised.id
    });
    data = (await a(path)).data;
    assert.equal(data.questionId, revised.id);
    assert.equal(data.records[revised.id], undefined);
    assert.equal(data.records[qs[6].id], undefined);
    for (const q of qs.filter(q => q.type !== 'single' && q.id !== qs[5].id)) assert.deepEqual(data.records[q.id], before.records[q.id]);
    assert.deepEqual((await a('/banks/' + otherBank.id + '/practice')).data, otherBefore);
    assert.deepEqual((await a('/banks')).data, banksBefore);
    assert.deepEqual((await pool.query('SELECT * FROM attempts WHERE user_id=$1 ORDER BY id', [users[0]])).rows, historyBefore);
    assert.deepEqual((await pool.query("SELECT to_jsonb(p)-'practice_reset_at' AS data FROM progress p WHERE user_id=$1 ORDER BY question_id", [users[0]])).rows, progressBefore);
    assert.equal((await a('/stats')).data.total, statsBefore);
    // Refresh and retrying an old submission must not bring back pre-reset work.
    await a('/answers', {
      questionId: revised.id,
      attemptId: before.records[revised.id].attemptId,
      revision: revised.revision,
      answer: 'B'
    });
    assert.equal((await a(path)).data.records[revised.id], undefined);
    assert.equal((await a('/stats')).data.total, statsBefore);
    assert.equal((await a(restartPath, {
      type: 'single'
    })).status, 200);
    assert.equal((await a('/stats')).data.total, statsBefore);
    const newAttempt = crypto.randomUUID();
    assert.equal((await a('/answers', {
      questionId: revised.id,
      attemptId: newAttempt,
      revision: revised.revision,
      answer: 'A'
    })).status, 200);
    data = (await a(path)).data;
    assert.equal(data.records[revised.id].attemptId, newAttempt);
    assert.equal(data.records[revised.id].result.correct, true);
    assert.equal(data.records[qs[6].id], undefined);
    assert.equal((await a('/stats')).data.total, statsBefore + 1);
  } finally {
    if (users.length) await pool.query('DELETE FROM users WHERE id=ANY($1::uuid[])', [users]);
    await pool.end();
  }
});
