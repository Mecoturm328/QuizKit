import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { pool } from '../server/db.mjs';
import { seedBanks } from '../server/seed.mjs';

// 错题集「包含收藏题目」：列表、错题复习（同一个接口）和题库上的错题数一起跟着设置走。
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
test('错题集可选包含收藏题目：默认不含；打开后列表、复习和错题数都算上收藏', async () => {
  const stamp = Date.now();
  const a = await client('wrongset' + stamp);
  const b = await client('wrongsetb' + stamp);
  const me = (await a('/me')).data;
  assert.equal(me.settings.wrongIncludesBookmarked, false, '老账号没有这个键，按不含处理');
  const bank = (await a('/banks')).data.find(x => x.name === '计算机基础');
  const questions = (await a('/questions?bank=' + bank.id)).data;
  const [wrong, both, saved] = questions;
  const seed = seedBanks[0].questions;
  // wrong：答错；both：答错又收藏；saved：只收藏、答对过。
  const wrongAnswer = index => seed[index].type === 'multiple' ? ['C'] : seed[index].options.find(o => o.id !== seed[index].answer).id;
  for (const index of [0, 1]) assert.equal((await a('/answers', {
    questionId: questions[index].id,
    attemptId: crypto.randomUUID(),
    answer: wrongAnswer(index)
  })).data.correct, false);
  for (const q of [both, saved]) await a('/questions/' + q.id + '/bookmark', {
    bookmarked: true
  }, 'PUT');
  const ids = async (query = '') => (await a('/questions?mode=wrong' + query)).data.map(q => q.id).sort();
  const count = async () => (await a('/banks')).data.find(x => x.id === bank.id).wrong;
  assert.deepEqual(await ids(), [wrong.id, both.id].sort());
  assert.equal(await count(), 2);

  // 其他偏好原样带上（和设置页、练习页的保存方式一样）。
  const saveWith = async value => (await a('/settings', {
    ...(await a('/me')).data.settings,
    wrongIncludesBookmarked: value
  }, 'PUT')).data;
  const on = await saveWith(true);
  assert.equal(on.wrongIncludesBookmarked, true);
  assert.equal(on.removeAfter, me.settings.removeAfter);
  assert.deepEqual(await ids(), [wrong.id, both.id, saved.id].sort());
  assert.deepEqual(await ids('&bank=' + bank.id), [wrong.id, both.id, saved.id].sort());
  assert.equal(await count(), 3, '题库上的错题数和错题集一致，同时错又收藏的只算一次');
  const listed = (await a('/questions?mode=wrong')).data.find(q => q.id === saved.id);
  assert.equal(listed.wrong, false, '前端靠它区分「移出错题集」和「取消收藏」');
  assert.equal(listed.bookmarked, true);

  // 别的地方保存偏好时没带这个键（旧页面）：保留原值，不被悄悄关掉。
  const {
    wrongIncludesBookmarked: _omit,
    ...rest
  } = (await a('/me')).data.settings;
  assert.equal((await a('/settings', rest, 'PUT')).data.wrongIncludesBookmarked, true);

  // 取消收藏后移出；收藏模式不受影响；别的账号看不到。
  await a('/questions/' + saved.id + '/bookmark', {
    bookmarked: false
  }, 'PUT');
  assert.deepEqual(await ids(), [wrong.id, both.id].sort());
  assert.deepEqual((await a('/questions?mode=bookmarked')).data.map(q => q.id), [both.id]);
  assert.deepEqual((await b('/questions?mode=wrong')).data, []);
  assert.equal((await a('/settings', {
    ...rest,
    wrongIncludesBookmarked: 'yes'
  }, 'PUT')).status, 400);
  await saveWith(false);
  assert.deepEqual(await ids(), [wrong.id, both.id].sort());
  assert.equal(await count(), 2);
});
