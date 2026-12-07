import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { pool } from '../server/db.mjs';

// 错题复习保留每题上次的作答，直到在错题复习里重新作答；它的重置点和按题库练习的分开。
const origin = process.env.TEST_ORIGIN || 'http://127.0.0.1:3001';
const users = [];
async function client(username) {
  let cookie = '';
  async function request(path, body, method) {
    const res = await fetch(origin + '/api' + path, {
      method: method || (body ? 'POST' : 'GET'),
      headers: {
        'X-Requested-With': 'clarity',
        'Content-Type': 'application/json',
        Cookie: cookie
      },
      body: body ? JSON.stringify(body) : undefined
    });
    if (res.headers.get('set-cookie')) cookie = res.headers.get('set-cookie').split(';')[0];
    return {
      status: res.status,
      data: await res.json()
    };
  }
  const created = await request('/auth/register', {
    username,
    password: 'integration-test-password',
    displayName: '测试用户'
  });
  assert.equal(created.status, 201);
  users.push(created.data.id);
  return request;
}
after(async () => {
  for (const id of users) await pool.query('DELETE FROM users WHERE id=$1', [id]);
  await pool.end();
});
test('错题复习：恢复上次作答，手动重新作答才清掉；和按题库练习的重置互不影响', async () => {
  const stamp = Date.now();
  const a = await client('wrongreview' + stamp);
  const b = await client('wrongreviewb' + stamp);
  const bank = (await a('/banks')).data.find(x => x.name === '计算机基础');
  const [single, multiple, boolean] = (await a('/questions?bank=' + bank.id)).data;
  const answer = async (q, value) => {
    const attemptId = crypto.randomUUID();
    const res = await a('/answers', {
      questionId: q.id,
      attemptId,
      answer: value
    });
    assert.equal(res.status, 200);
    return attemptId;
  };
  await answer(single, 'B');
  const multipleAttempt = await answer(multiple, ['C']);
  const latest = await answer(single, 'C');
  const review = async (query = '') => (await a('/wrong/practice' + query)).data;
  const practice = async () => (await a('/banks/' + bank.id + '/practice')).data;
  let data = await review();
  assert.deepEqual(data.questions.map(q => q.id), [single.id, multiple.id], '和错题集列表同样的题、同样的顺序');
  assert.equal(data.questions[0].bankName, '计算机基础');
  assert.equal(data.records[single.id].attemptId, latest, '恢复的是最近一次作答');
  assert.equal(data.records[single.id].answer, 'C');
  assert.equal(data.records[single.id].result.correct, false);
  assert.equal(data.records[single.id].result.wrong, true);
  assert.equal(data.records[multiple.id].attemptId, multipleAttempt);
  assert.deepEqual(Object.keys((await review('?bank=' + bank.id)).records).sort(), [single.id, multiple.id].sort());

  // 在错题复习里重新作答单选题：错题复习里它空了，按题库练习照样显示上次作答。
  const restarted = await a('/wrong/restart', {
    questionIds: [single.id]
  });
  assert.equal(restarted.status, 200);
  assert.deepEqual(restarted.data.questionIds, [single.id]);
  data = await review();
  assert.deepEqual(data.questions.map(q => q.id), [single.id, multiple.id], '重置不把题移出错题集');
  assert.equal(data.records[single.id], undefined);
  assert.equal(data.records[multiple.id].attemptId, multipleAttempt);
  assert.equal((await practice()).records[single.id].attemptId, latest, '按题库练习不受错题复习的重置影响');

  // 反过来：按题库练习重新作答多选题，错题复习里它的作答还在。
  assert.equal((await a('/banks/' + bank.id + '/practice-restart', {
    type: 'multiple'
  })).status, 200);
  assert.equal((await practice()).records[multiple.id], undefined);
  assert.equal((await review()).records[multiple.id].attemptId, multipleAttempt, '错题复习不受按题库练习的重置影响');

  // 重置之后再答：又能恢复。
  const again = await answer(single, 'D');
  assert.equal((await review()).records[single.id].attemptId, again);

  // 「全部重新作答」：一次清掉所有题。
  assert.deepEqual((await a('/wrong/restart', {
    questionIds: [single.id, multiple.id, single.id]
  })).data.questionIds.sort(), [single.id, multiple.id].sort(), '重复的 id 只算一次');
  assert.deepEqual((await review()).records, {});

  // 包含收藏题目时，收藏题也带着上次作答。
  const right = await answer(boolean, 'A');
  await a('/questions/' + boolean.id + '/bookmark', {
    bookmarked: true
  }, 'PUT');
  assert.equal((await review()).records[boolean.id], undefined, '默认不含收藏题');
  await a('/settings', {
    ...(await a('/me')).data.settings,
    wrongIncludesBookmarked: true
  }, 'PUT');
  data = await review();
  assert.ok(data.questions.some(q => q.id === boolean.id));
  assert.equal(data.records[boolean.id].attemptId, right);
  assert.equal(data.records[boolean.id].result.correct, true);

  // 别人的题：看不到，也重置不了；坏参数是 400。
  assert.deepEqual((await b('/wrong/practice?bank=' + bank.id)).data, {
    questions: [],
    records: {}
  });
  assert.equal((await b('/wrong/restart', {
    questionIds: [single.id]
  })).status, 404);
  assert.equal((await review()).records[single.id], undefined);
  assert.equal((await a('/wrong/restart', {
    questionIds: []
  })).status, 400);
  assert.equal((await a('/wrong/restart', {
    questionIds: ['not-a-uuid']
  })).status, 400);
  assert.equal((await a('/wrong/practice?bank=not-a-uuid')).status, 400);
});
