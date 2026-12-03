import test from 'node:test';
import assert from 'node:assert/strict';
import { pool } from '../server/db.mjs';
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
  request.cookie = async () => cookie;
  const r = await request('/auth/register', {
    username: name,
    password: 'records-test-only',
    displayName: '记录测试'
  });
  assert.equal(r.status, 201);
  users.push(r.data.id);
  return request;
}
const choice = (prompt, answer) => ({
  type: 'single',
  prompt,
  options: [{
    id: 'a',
    text: '甲'
  }, {
    id: 'b',
    text: '乙'
  }],
  answer,
  explanation: '原解析'
});
test('导出带答题记录、改题后导入为新题库：旧库不动，记录随题迁移，统计不翻倍', async t => {
  try {
    const a = await client('recordsa' + Date.now()),
      b = await client('recordsb' + Date.now());
    const saved = await a('/import/save', {
      name: '记录迁移',
      questions: [choice('第一题', 'a'), choice('第二题', 'b'), choice('第三题', 'a'), choice('第四题', 'a')]
    });
    assert.equal(saved.status, 201);
    assert.deepEqual(saved.data.restored, {
      questions: 0,
      attempts: 0,
      changed: 0,
      skipped: 0
    });
    const oldBank = saved.data.id;
    const ids = (await a('/banks/' + oldBank + '/questions')).data.items.map(q => q.id);
    const answer = (i, value, revision = 1) => a('/answers', {
      questionId: ids[i],
      attemptId: crypto.randomUUID(),
      revision,
      answer: value
    });
    // 第一题：答错一次再答对；第二题：答对；第三题：答对后在原库里改了答案（第 2 版），
    // 旧作答成了历史；第四题：没答过，只收藏。
    assert.equal((await answer(0, 'b')).data.correct, false);
    assert.equal((await answer(0, 'a')).data.correct, true);
    assert.equal((await answer(1, 'b')).data.correct, true);
    assert.equal((await answer(2, 'a')).data.correct, true);
    const third = (await a('/questions/' + ids[2])).data;
    assert.equal((await a('/questions/' + ids[2], {
      revision: third.revision,
      question: {
        ...choice('第三题', 'b')
      }
    }, 'PUT')).data.revision, 2);
    await a('/questions/' + ids[3] + '/bookmark', {
      bookmarked: true
    }, 'PUT');
    const statsBefore = (await a('/stats')).data;
    assert.equal(statsBefore.total, 4);
    await t.test('导出：带记录；?records=0 只有题目；别人导不出', async () => {
      const plain = (await a('/banks/' + oldBank + '/export?records=0')).data;
      assert(plain.questions.every(q => !('records' in q)));
      assert.equal((await b('/banks/' + oldBank + '/export')).status, 404);
    });
    const exported = (await a('/banks/' + oldBank + '/export')).data;
    assert.deepEqual(exported.questions.map(q => q.records?.attempts.length ?? null), [2, 1, 1, 0]);
    assert.equal(exported.questions[2].records.revision, 2);
    assert.equal(exported.questions[3].records.progress.bookmarked, true);
    // 在文件里批量修改：第一题只改解析（不算改题），第二题改了答案（算改题），
    // 再插入一道新题到最前面，题目顺序整体后移。
    const edited = {
      ...exported,
      name: '记录迁移（修订版）',
      questions: [choice('新增题', 'a'), {
        ...exported.questions[0],
        explanation: '补充后的解析'
      }, {
        ...exported.questions[1],
        answer: 'a'
      }, exported.questions[2], exported.questions[3]]
    };
    const imported = await a('/import/save', edited);
    assert.equal(imported.status, 201);
    assert.deepEqual(imported.data.restored, {
      questions: 4,
      attempts: 4,
      changed: 1,
      skipped: 0
    });
    const newBank = imported.data.id;
    assert.notEqual(newBank, oldBank);
    await t.test('旧题库原样保留', async () => {
      const again = (await a('/banks/' + oldBank + '/export')).data;
      assert.deepEqual(again, exported);
    });
    await t.test('新题库：没改的题续上作答，改过的题只留历史，错题和收藏跟着走', async () => {
      const practice = (await a('/banks/' + newBank + '/practice')).data;
      const byPrompt = Object.fromEntries(practice.questions.map(q => [q.prompt, q]));
      const record = prompt => practice.records[byPrompt[prompt].id];
      assert.equal(record('新增题'), undefined);
      assert.equal(record('第一题').answer, 'a', '最近一次作答续上');
      assert.equal(record('第一题').result.correct, true);
      assert.equal(record('第一题').result.explanation, '补充后的解析', '文件里改过的解析，恢复练习时就能看到');
      assert.equal(record('第二题'), undefined, '改了答案：旧作答不再算当前作答');
      assert.equal(record('第三题'), undefined, '导出前就过期的作答仍然过期');
      assert.equal(byPrompt['第四题'].bookmarked, true);
      const rows = (await pool.query(`SELECT q.body->>'prompt' prompt, p.streak, p.wrong, p.last_correct, p.bookmarked,
          (SELECT count(*)::int FROM attempts x WHERE x.question_id=q.id) attempts
          FROM questions q LEFT JOIN progress p ON p.question_id=q.id WHERE q.bank_id=$1`, [newBank])).rows;
      const by = Object.fromEntries(rows.map(r => [r.prompt, r]));
      assert.equal(by['第一题'].attempts, 2);
      assert.equal(by['第一题'].streak, 1);
      assert.equal(by['第二题'].attempts, 1, '改过的题作答历史还在');
      assert.equal(by['第二题'].streak, 0, '改过的题掌握进度从头算');
      assert.equal(by['第二题'].last_correct, null);
      assert.equal(by['第三题'].attempts, 1);
      const old = (await pool.query("SELECT count(*)::int n FROM attempts a JOIN questions q ON q.id=a.question_id WHERE q.bank_id=$1", [oldBank])).rows[0].n;
      assert.equal(old, 4, '旧题库的作答一条没少');
    });
    await t.test('统计：同一次作答只算一次，删掉旧题库后仍然只算一次', async () => {
      const stats = (await a('/stats')).data;
      assert.equal(stats.total, statsBefore.total);
      assert.equal(stats.correct, statsBefore.correct);
      assert.equal(stats.days.reduce((n, d) => n + d.total, 0), statsBefore.days.reduce((n, d) => n + d.total, 0));
      // 再导一次（导入的导入）也不翻倍
      const second = (await a('/banks/' + newBank + '/export')).data;
      assert.equal((await a('/import/save', second)).status, 201);
      assert.equal((await a('/stats')).data.total, statsBefore.total);
      assert.equal((await a('/banks/' + oldBank, undefined, 'DELETE')).status, 200);
      assert.equal((await a('/stats')).data.total, statsBefore.total);
      // 新题库里继续作答照常计入
      const q = (await a('/banks/' + newBank + '/questions')).data.items.find(x => x.prompt === '新增题');
      await a('/answers', {
        questionId: q.id,
        attemptId: crypto.randomUUID(),
        revision: 1,
        answer: 'a'
      });
      assert.equal((await a('/stats')).data.total, statsBefore.total + 1);
    });
    await t.test('别人的导出文件只导入题目，不会把作答记录带进自己的账号', async () => {
      const intoB = await b('/import/save', exported);
      assert.equal(intoB.status, 201);
      assert.equal(intoB.data.restored.questions, 0);
      assert.equal(intoB.data.restored.skipped, 4);
      assert.equal((await pool.query('SELECT count(*)::int n FROM attempts a JOIN questions q ON q.id=a.question_id WHERE q.bank_id=$1', [intoB.data.id])).rows[0].n, 0);
      assert.equal((await pool.query('SELECT count(*)::int n FROM progress p JOIN questions q ON q.id=p.question_id WHERE q.bank_id=$1', [intoB.data.id])).rows[0].n, 0);
      const tampered = structuredClone(exported);
      tampered.questions[0].records.progress.streak = 99;
      const handMade = await a('/import/save', tampered);
      assert.equal(handMade.data.restored.skipped, 1, '手改过的记录不导入');
      assert.equal(handMade.data.restored.questions, 3, '其余没动过的照常导入');
      const form = new FormData();
      form.append('file', new Blob([JSON.stringify(exported)], {
        type: 'application/json'
      }), '题库.json');
      const res = await fetch(origin + '/api/import/extract', {
        method: 'POST',
        headers: {
          'X-Requested-With': 'clarity',
          Cookie: await b.cookie()
        },
        body: form
      });
      const extracted = await res.json();
      assert.equal(res.status, 200);
      assert.equal(extracted.recordsSkipped, 4);
      assert(extracted.structured.questions.every(q => !('records' in q)));
    });
  } finally {
    for (const id of users) await pool.query('DELETE FROM users WHERE id=$1', [id]);
    await pool.end();
  }
});
