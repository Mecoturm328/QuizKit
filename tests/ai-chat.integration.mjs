import test from 'node:test';
import http from 'node:http';
import { once } from 'node:events';
import assert from 'node:assert/strict';
import { pool } from '../server/db.mjs';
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
test('AI 答疑：题库共享上下文、题目随请求发送、跨账号隔离', async () => {
  const seen = [];
  const model = http.createServer((req, res) => {
    let raw = '';
    req.on('data', chunk => raw += chunk);
    req.on('end', () => {
      const body = JSON.parse(raw || '{}');
      seen.push(body.messages || []);
      res.writeHead(200, {
        'Content-Type': 'application/json'
      });
      res.end(JSON.stringify({
        choices: [{
          message: {
            content: '模拟回答'
          },
          finish_reason: 'stop'
        }],
        usage: {
          total_tokens: 7
        }
      }));
    });
  });
  model.listen(0, '127.0.0.1');
  await once(model, 'listening');
  try {
    const stamp = Date.now();
    const a = await client('chata' + stamp),
      b = await client('chatb' + stamp);
    await a('/ai/config', {
      baseUrl: `http://127.0.0.1:${model.address().port}/v1`,
      model: 'local-test',
      maxTokens: 2048,
      temperature: 0.3
    }, 'PUT');
    const banks = (await a('/banks')).data;
    const bank = banks.find(x => x.name === '计算机基础');
    const other = banks.find(x => x.name !== '计算机基础');
    const questions = (await a('/questions?bank=' + bank.id)).data;
    assert.deepEqual((await a('/ai/chat/' + bank.id)).data.messages, [], '新题库应没有历史对话');
    const first = await a('/ai/chat', {
      bankId: bank.id,
      questionId: questions[0].id,
      message: '这道题怎么理解？'
    });
    assert.equal(first.status, 200);
    assert.equal(first.data.messages.length, 2);
    assert.equal(first.data.messages[0].content, '这道题怎么理解？');
    assert.equal(first.data.messages[1].content, '模拟回答');

    // 题库的题目和当前题的标准答案都随请求送达模型
    const system = seen[0].find(m => m.role === 'system').content;
    assert.ok(system.includes('当前题库：计算机基础'));
    assert.equal((system.match(/^\d+\. \[/gm) || []).length, questions.length, '应把题库里全部题目的索引发给模型');
    // 不能只断言出现「标准答案」四个字：提示词模板的「回答要求」里本来就有，
    // 那样即使 questionId 被完全忽略也会通过。
    assert.ok(system.includes('用户正在看的题目'), '当前题目应随请求发送');
    assert.ok(system.includes(questions[0].prompt), '当前题目的题干应出现在提示词里');
    assert.ok(!system.includes('用户当前没有停留在某一道题上'), '带了 questionId 就不该走“没有当前题目”分支');
    assert.ok(system.includes('标准答案：'), '当前题目的标准答案应随请求发送');

    // 换一道题继续提问，仍是同一段上下文
    const second = await a('/ai/chat', {
      bankId: bank.id,
      questionId: questions[1].id,
      message: '那下一题呢？'
    });
    assert.equal(second.data.messages.length, 4, '同题库换题后应接着原对话');
    const history = seen[1].filter(m => m.role !== 'system');
    assert.equal(history.length, 3, '第二轮应带上上一轮的问答');
    assert.equal(history[0].content, '这道题怎么理解？');

    // 另一个题库是另一段对话
    assert.deepEqual((await a('/ai/chat/' + other.id)).data.messages, [], '不同题库的对话应彼此独立');

    // 跨账号既读不到也写不进
    assert.equal((await b('/ai/chat/' + bank.id)).status, 404);
    assert.equal((await b('/ai/chat', {
      bankId: bank.id,
      message: '偷看'
    })).status, 404);
    assert.equal((await b('/ai/chat/' + bank.id, null, 'DELETE')).status, 404);
    assert.equal((await a('/ai/chat/' + bank.id)).data.messages.length, 4, '他人的失败请求不得改动对话');

    // 清空只影响这一个题库：先给另一个题库也留下对话，再删第一个
    const otherQuestions = (await a('/questions?bank=' + other.id)).data;
    await a('/ai/chat', {
      bankId: other.id,
      questionId: otherQuestions[0]?.id ?? null,
      message: '另一个题库的问题'
    });
    assert.equal((await a('/ai/chat/' + other.id)).data.messages.length, 2);
    assert.deepEqual((await a('/ai/chat/' + bank.id, null, 'DELETE')).data.messages, []);
    assert.deepEqual((await a('/ai/chat/' + bank.id)).data.messages, []);
    assert.equal((await a('/ai/chat/' + other.id)).data.messages.length, 2, '删除一个题库的对话不得影响其他题库');
  } finally {
    model.close();
    for (const id of users) await pool.query('DELETE FROM users WHERE id=$1', [id]);
    await pool.end();
  }
});
