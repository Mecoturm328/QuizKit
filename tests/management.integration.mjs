import test from 'node:test';
import assert from 'node:assert/strict';
import { pool } from '../server/db.mjs';
import { seedBanks } from '../server/seed.mjs';
const origin = process.env.TEST_ORIGIN || 'http://127.0.0.1:3001';
const users = [];
async function client(name) {
  let cookie = '';
  const request = async (path, body, method) => {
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
  };
  const r = await request('/auth/register', {
    username: name,
    password: 'management-test-only',
    displayName: '管理测试'
  });
  assert.equal(r.status, 201);
  users.push(r.data.id);
  return request;
}
test('题目管理：六题型 CRUD、分页、权限、版本与学习记录', async t => {
  try {
    const a = await client('managea' + Date.now()),
      b = await client('manageb' + Date.now());
    const bank = (await a('/banks')).data[0],
      base = seedBanks[0].questions[0];
    assert.equal((await fetch(origin + '/api/banks/' + bank.id + '/questions')).status, 401);
    assert.equal((await b('/banks/' + bank.id + '/questions')).status, 404);
    assert.equal((await b('/banks/' + bank.id + '/questions', base)).status, 404);
    for (const source of seedBanks[0].questions.slice(0, 6)) await t.test(source.type, async () => {
      const created = await a('/banks/' + bank.id + '/questions', source);
      assert.equal(created.status, 201);
      const q = created.data;
      assert.deepEqual((await a('/questions/' + q.id)).data.answer, source.answer);
      assert.equal((await b('/questions/' + q.id)).status, 404);
      assert.equal((await b('/questions/' + q.id, {
        revision: q.revision,
        question: source
      }, 'PUT')).status, 404);
      assert.equal((await b('/questions/' + q.id, {
        revision: q.revision
      }, 'DELETE')).status, 404);
      const edited = {
        ...source,
        prompt: '管理更新 ' + source.type,
        explanation: '更新后的解析'
      };
      const updated = await a('/questions/' + q.id, {
        revision: q.revision,
        question: edited
      }, 'PUT');
      assert.equal(updated.status, 200);
      assert.equal(updated.data.revision, 2);
      assert.equal((await a('/questions/' + q.id)).data.prompt, edited.prompt);
      const practice = (await a('/questions?bank=' + bank.id)).data.find(x => x.id === q.id);
      assert.equal(practice.revision, 2);
      assert(!('answer' in practice));
      assert.equal((await a('/answers', {
        questionId: q.id,
        revision: 1,
        attemptId: crypto.randomUUID(),
        answer: source.answer
      })).status, 409);
      const result = await a('/answers', {
        questionId: q.id,
        revision: 2,
        attemptId: crypto.randomUUID(),
        answer: source.answer
      });
      assert.equal(result.data.correct, true);
      assert.equal((await a('/questions/' + q.id, {
        revision: 1,
        question: source
      }, 'PUT')).status, 409);
      assert.equal((await a('/questions/' + q.id, {
        revision: 1
      }, 'DELETE')).status, 409);
      assert.equal((await a('/questions/' + q.id, {
        revision: 2
      }, 'DELETE')).status, 200);
      assert.equal((await a('/questions/' + q.id)).status, 404);
      for (const table of ['attempts', 'progress']) assert.equal((await pool.query('SELECT count(*)::int n FROM ' + table + ' WHERE question_id=$1', [q.id])).rows[0].n, 0);
    });
    await t.test('校验错误不会写入；支持修改题型', async () => {
      for (const source of seedBanks[0].questions.slice(0, 6)) {
        const bad = {
          ...source,
          answer: source.type === 'blank' ? [''] : source.type === 'multiple' ? ['missing'] : source.type === 'match' ? {} : 'missing'
        };
        assert.equal((await a('/banks/' + bank.id + '/questions', bad)).status, 400);
      }
      const q = (await a('/banks/' + bank.id + '/questions', base)).data;
      assert.equal((await a('/questions/' + q.id, {
        revision: q.revision,
        question: {
          ...base,
          prompt: ' '
        }
      }, 'PUT')).status, 400);
      const changed = await a('/questions/' + q.id, {
        revision: q.revision,
        question: seedBanks[0].questions[3]
      }, 'PUT');
      assert.equal(changed.status, 200);
      assert.equal(changed.data.type, 'blank');
    });
    await t.test('更新后保留历史和收藏、错题，只重置新版掌握状态', async () => {
      const q = (await a('/banks/' + bank.id + '/questions', base)).data;
      await a('/questions/' + q.id + '/bookmark', {
        bookmarked: true
      }, 'PUT');
      await a('/answers', {
        questionId: q.id,
        revision: 1,
        attemptId: crypto.randomUUID(),
        answer: 'wrong'
      });
      const attemptId = crypto.randomUUID();
      await a('/answers', {
        questionId: q.id,
        revision: 1,
        attemptId,
        answer: base.answer
      });
      let r = await a('/questions/' + q.id, {
        revision: 1,
        question: {
          ...base,
          explanation: '仅修改解析'
        }
      }, 'PUT');
      assert.equal(r.status, 200);
      let p = (await pool.query('SELECT * FROM progress WHERE question_id=$1', [q.id])).rows[0];
      assert.equal(p.streak, 1);
      assert.equal(p.last_correct, true);
      r = await a('/questions/' + q.id, {
        revision: 2,
        question: {
          ...base,
          answer: 'B'
        }
      }, 'PUT');
      assert.equal(r.status, 200);
      p = (await pool.query('SELECT * FROM progress WHERE question_id=$1', [q.id])).rows[0];
      assert.equal(p.streak, 0);
      assert.equal(p.last_correct, null);
      assert(p.wrong && p.bookmarked);
      assert.equal((await pool.query('SELECT count(*)::int n FROM attempts WHERE question_id=$1', [q.id])).rows[0].n, 2);
      assert.equal((await a('/ai/analyze', {
        questionId: q.id,
        attemptId
      })).status, 409);
      const concurrent = await Promise.all([a('/questions/' + q.id, {
        revision: 3,
        question: {
          ...base,
          prompt: '并发一'
        }
      }, 'PUT'), a('/questions/' + q.id, {
        revision: 3,
        question: {
          ...base,
          prompt: '并发二'
        }
      }, 'PUT')]);
      assert.deepEqual(concurrent.map(r => r.status).sort(), [200, 409]);
    });
    await t.test('并发追加、搜索、题型筛选与分页覆盖全部题目', async () => {
      const created = await Promise.all(Array.from({
        length: 23
      }, (_, i) => a('/banks/' + bank.id + '/questions', {
        ...base,
        prompt: '分页测试 ' + i,
        tag: '分页标签'
      })));
      assert(created.every(r => r.status === 201));
      const first = (await a('/banks/' + bank.id + '/questions?search=分页标签&type=single&page=1')).data;
      const second = (await a('/banks/' + bank.id + '/questions?search=分页标签&type=single&page=2')).data;
      assert.equal(first.total, 23);
      assert.equal(first.items.length, 20);
      assert.equal(second.items.length, 3);
      assert.equal(new Set([...first.items, ...second.items].map(q => q.id)).size, 23);
      assert.equal((await a('/banks/' + bank.id + '/questions?search=分页标签&type=match')).data.total, 0);
      assert.equal((await a('/banks/' + bank.id + '/questions?search=%25')).data.total, 0);
      assert.equal((await a('/banks/' + bank.id + '/questions?page=0')).status, 400);
      const positions = (await pool.query('SELECT position FROM questions WHERE bank_id=$1', [bank.id])).rows.map(r => r.position);
      assert.equal(new Set(positions).size, positions.length);
    });
    await t.test('删除最后一题后仍可向空题库新增', async () => {
      const emptyBank = (await a('/import/save', {
        name: '清空测试',
        questions: [base]
      })).data;
      const q = (await a('/banks/' + emptyBank.id + '/questions')).data.items[0];
      await a('/questions/' + q.id, {
        revision: q.revision
      }, 'DELETE');
      assert.equal((await a('/banks/' + emptyBank.id + '/questions')).data.total, 0);
      assert.equal((await a('/banks/' + emptyBank.id + '/questions', base)).status, 201);
    });
  } finally {
    for (const id of users) await pool.query('DELETE FROM users WHERE id=$1', [id]);
    await pool.end();
  }
});
