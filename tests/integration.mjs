import test from 'node:test';
import http from 'node:http';
import { once } from 'node:events';
import assert from 'node:assert/strict';
import { pool } from '../server/db.mjs';
import { seedBanks } from '../server/seed.mjs';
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
    const data = await res.json();
    return {
      status: res.status,
      data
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
test('真实 PostgreSQL 的隔离、导入、判分、重试与错题生命周期', async () => {
  try {
    const timestamp = Date.now();
    const a = await client('testa' + timestamp),
      b = await client('testb' + timestamp);
    let banks = (await a('/banks')).data;
    assert.equal(banks.length, 3);
    const bank = banks.find(b => b.name === '计算机基础');
    const questions = (await a('/questions?bank=' + bank.id)).data;
    assert.equal(questions.length, 8);
    assert.equal('answer' in questions[0], false);
    assert.equal((await b('/questions?bank=' + bank.id)).data.length, 0);
    assert.equal((await b('/banks/' + bank.id, {
      autoNext: true
    }, 'PATCH')).status, 404);
    // 重命名：只改名字，不动「答对自动下一题」；别人改不了；空名、超长、未知字段都拒绝
    assert.equal((await b('/banks/' + bank.id, {
      name: '别人的名字'
    }, 'PATCH')).status, 404);
    const renamed = await a('/banks/' + bank.id, {
      name: '  计算机基础（修订）  '
    }, 'PATCH');
    assert.equal(renamed.status, 200);
    assert.equal(renamed.data.name, '计算机基础（修订）');
    assert.equal(renamed.data.auto_next, bank.auto_next);
    for (const body of [{
      name: '   '
    }, {
      name: 'x'.repeat(101)
    }, {}, {
      name: '新名字',
      description: 'x'
    }]) assert.equal((await a('/banks/' + bank.id, body, 'PATCH')).status, 400, JSON.stringify(body));
    assert.equal((await a('/banks/' + bank.id, {
      autoNext: !bank.auto_next
    }, 'PATCH')).data.name, '计算机基础（修订）', '切换自动下一题不改名字');
    assert.equal((await a('/banks/' + bank.id, {
      autoNext: bank.auto_next,
      name: '计算机基础'
    }, 'PATCH')).data.name, '计算机基础');
    assert.equal((await a('/banks/' + bank.id + '/export')).data.name, '计算机基础');
    assert.equal((await b('/answers', {
      questionId: questions[0].id,
      attemptId: crypto.randomUUID(),
      answer: 'A'
    })).status, 404);
    assert.equal((await a('/me')).data.settings.confirmBeforeSubmit, true);
    assert.equal((await a('/me')).data.settings.showPracticeProgress, true);
    // Existing accounts created before this setting receive the same default.
    await pool.query("UPDATE users SET settings=settings-'showPracticeProgress' WHERE id=$1", [users[0]]);
    assert.equal((await a('/me')).data.settings.showPracticeProgress, true);
    let preferences = await a('/settings', {
      theme: 'dark',
      removeAfter: 2,
      dailyGoal: 30,
      showPracticeProgress: false
    }, 'PUT');
    assert.equal(preferences.status, 200);
    assert.equal(preferences.data.showPracticeProgress, false);
    assert.equal((await a('/me')).data.settings.showPracticeProgress, false);
    assert.equal((await b('/me')).data.settings.showPracticeProgress, true);
    await a('/settings', {
      theme: 'dark',
      removeAfter: 2,
      dailyGoal: 30
    }, 'PUT');
    assert.equal((await a('/me')).data.settings.confirmBeforeSubmit, true);
    assert.equal((await a('/me')).data.settings.showPracticeProgress, false, '修改其他偏好不应重置进度显示设置');
    // 字号：默认跟随系统（1），保存后随账号走，且不被其他偏好的保存重置
    assert.equal((await a('/me')).data.settings.fontScale, 1, '默认应为跟随系统');
    assert.equal((await a('/settings', {
      theme: 'dark',
      removeAfter: 2,
      dailyGoal: 30,
      fontScale: 1.25
    }, 'PUT')).data.fontScale, 1.25);
    assert.equal((await a('/me')).data.settings.fontScale, 1.25);
    assert.equal((await b('/me')).data.settings.fontScale, 1, '字号是每个账号各自的设置');
    await a('/settings', {
      theme: 'dark',
      removeAfter: 2,
      dailyGoal: 30
    }, 'PUT');
    assert.equal((await a('/me')).data.settings.fontScale, 1.25, '保存其他偏好不应重置字号');
    // 超出范围的倍数会被拒绝，避免把界面放到不可用的大小
    for (const value of [0.2, 3, 'large', null]) {
      assert.equal((await a('/settings', {
        theme: 'dark',
        removeAfter: 2,
        dailyGoal: 30,
        fontScale: value
      }, 'PUT')).status, 400, String(value));
    }
    assert.equal((await a('/me')).data.settings.fontScale, 1.25, '被拒绝的请求不应改动已保存的字号');
    for (const value of ['false', 0, null]) assert.equal((await a('/settings', {
      theme: 'dark',
      removeAfter: 2,
      dailyGoal: 30,
      showPracticeProgress: value
    }, 'PUT')).status, 400);
    assert.equal((await a('/me')).data.settings.showPracticeProgress, false);
    preferences = await a('/settings', {
      theme: 'dark',
      removeAfter: 2,
      dailyGoal: 30,
      showPracticeProgress: true
    }, 'PUT');
    assert.equal(preferences.data.showPracticeProgress, true);
    assert.equal((await a('/me')).data.settings.showPracticeProgress, true);
    const quiz = (await a('/quiz', {
      count: 8,
      bankId: bank.id
    })).data;
    assert.equal(quiz.length, 8);
    assert.equal(new Set(quiz.map(q => q.id)).size, 8);
    assert(quiz.every(q => q.bankId === bank.id && !('answer' in q)));
    assert.equal((await a('/quiz', {
      count: 16
    })).data.length, 16);
    for (const count of [0, 1.5, 501]) assert.equal((await a('/quiz', {
      count
    })).status, 400);
    assert.equal((await a('/quiz', {
      count: 17
    })).status, 422);
    assert.equal((await b('/quiz', {
      count: 1,
      bankId: bank.id
    })).status, 422);
    await a('/settings', {
      theme: 'dark',
      removeAfter: 2,
      dailyGoal: 30,
      shuffleOptions: true,
      quizCount: 5,
      confirmBeforeSubmit: false
    }, 'PUT');
    assert.equal((await a('/me')).data.settings.shuffleOptions, true);
    assert.equal((await a('/me')).data.settings.quizCount, 5);
    assert.equal((await a('/me')).data.settings.confirmBeforeSubmit, false);
    assert.equal((await b('/me')).data.settings.confirmBeforeSubmit, true);
    assert.equal((await a('/settings', {
      theme: 'dark',
      removeAfter: 2,
      dailyGoal: 30,
      confirmBeforeSubmit: 'false'
    }, 'PUT')).status, 400);
    assert.equal((await a('/me')).data.settings.confirmBeforeSubmit, false);
    const q = questions[0];
    const wrongId = crypto.randomUUID();
    let r = await a('/answers', {
      questionId: q.id,
      attemptId: wrongId,
      answer: 'B'
    });
    assert.equal(r.data.correct, false);
    assert.equal(r.data.wrong, true);
    r = await a('/answers', {
      questionId: q.id,
      attemptId: wrongId,
      answer: 'B'
    });
    assert.equal(r.data.streak, 0);
    const correctId = crypto.randomUUID();
    const body = {
      questionId: q.id,
      attemptId: correctId,
      answer: 'A'
    };
    const results = await Promise.all([a('/answers', body), a('/answers', body), a('/answers', body)]);
    assert(results.every(x => x.data.streak === 1));
    assert.equal((await a('/questions?mode=wrong')).data.length, 1);
    assert.deepEqual((await a('/questions?mode=wrong&bank=' + bank.id)).data.map(item => item.id), [q.id]);
    assert.equal((await a('/questions?mode=wrong&bank=' + banks.find(item => item.id !== bank.id).id)).data.length, 0);
    assert.equal((await b('/questions?mode=wrong&bank=' + bank.id)).data.length, 0);
    r = await a('/answers', {
      questionId: q.id,
      attemptId: crypto.randomUUID(),
      answer: 'A'
    });
    assert.equal(r.data.removed, true);
    assert.equal((await a('/questions?mode=wrong')).data.length, 0);
    for (let i = 1; i < 6; i++) {
      const answer = seedBanks[0].questions[i].answer;
      const r = await a('/answers', {
        questionId: questions[i].id,
        attemptId: crypto.randomUUID(),
        answer
      });
      assert.equal(r.data.correct, true, '题型 ' + questions[i].type);
    }
    const missingConfig = await a('/ai/analyze', {
      questionId: q.id,
      attemptId: correctId
    });
    assert.equal(missingConfig.status, 400);
    assert.match(missingConfig.data.error, /配置/);
    await a('/questions/' + q.id + '/bookmark', {
      bookmarked: true
    }, 'PUT');
    assert.equal((await a('/questions?mode=bookmarked')).data.length, 1);
    assert.equal((await b('/questions?mode=bookmarked')).data.length, 0);
    const imported = await a('/import/save', {
      name: '导入测试',
      description: '测试',
      questions: seedBanks[0].questions.slice(0, 6)
    });
    assert.equal(imported.status, 201);
    const exported = await a('/banks/' + imported.data.id + '/export');
    assert.equal(exported.data.questions.length, 6);
    const before = (await a('/banks')).data.length;
    const bad = await a('/import/save', {
      name: '无效题库',
      questions: [{
        ...seedBanks[0].questions[0],
        answer: 'Z'
      }]
    });
    assert.equal(bad.status, 400);
    assert.equal((await a('/banks')).data.length, before);
    assert.equal((await a('/banks/' + imported.data.id, undefined, 'DELETE')).status, 200);
    const stats = (await a('/stats')).data;
    assert.equal(stats.total, 8);
    assert.equal(stats.correct, 7);
    assert.equal(stats.days.length, 7);
    const csrf = await fetch(origin + '/api/settings', {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json'
      },
      body: '{}'
    });
    assert.equal(csrf.status, 403);
    const received = [];
    const modelServer = http.createServer(async (req, res) => {
      let body = '';
      for await (const chunk of req) body += chunk;
      received.push({
        path: req.url,
        key: req.headers.authorization,
        body: JSON.parse(body)
      });
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({
        choices: [{
          message: {
            content: '连接成功'
          },
          finish_reason: 'stop'
        }],
        usage: {
          total_tokens: 3
        }
      }));
    });
    modelServer.listen(0, '127.0.0.1');
    await once(modelServer, 'listening');
    try {
      const localConfig = {
        baseUrl: `http://127.0.0.1:${modelServer.address().port}/v1`,
        model: 'local-test',
        maxTokens: 2048,
        temperature: 0.3
      };
      assert.equal((await a('/ai/config', localConfig, 'PUT')).status, 200);
      let config = (await a('/ai/config')).data;
      assert.equal(config.configured, true);
      assert.equal(config.has_key, false);
      let response = await a('/ai/test', {});
      assert.equal(response.status, 200);
      assert.equal(response.data.text, '连接成功');
      assert.equal(received[0].key, undefined);
      assert.equal(received[0].path, '/v1/chat/completions');
      assert.equal((await a('/ai/config', {
        ...localConfig,
        apiKey: 'local-test-key'
      }, 'PUT')).status, 200);
      await a('/ai/config', localConfig, 'PUT');
      config = (await a('/ai/config')).data;
      assert.equal(config.has_key, true);
      assert(!JSON.stringify(config).includes('local-test-key'));
      const callsBeforePractice = received.length;
      await a('/banks/' + bank.id + '/practice');
      await a('/answers', {
        questionId: q.id,
        attemptId: correctId,
        answer: 'A'
      });
      assert.equal(received.length, callsBeforePractice, '恢复题库和提交答案不应调用模型');
      response = await a('/ai/analyze', {
        questionId: q.id,
        attemptId: correctId
      });
      assert.equal(response.status, 200);
      assert.equal(received[1].key, 'Bearer local-test-key');
      assert.equal(received.length, callsBeforePractice + 1);
      for (const title of ['题目分析', '解题思路', '易错点', '记忆提示']) assert(received[1].body.messages[0].content.includes(title));
    } finally {
      modelServer.closeAllConnections();
      await new Promise(resolve => modelServer.close(resolve));
    }
    assert.equal((await a('/ai/config', {
      baseUrl: 'file:///etc/passwd',
      model: 'test',
      maxTokens: 2048,
      temperature: 0.3
    }, 'PUT')).status, 400);
  } finally {
    for (const id of users) await pool.query('DELETE FROM users WHERE id=$1', [id]);
    await pool.end();
  }
});
